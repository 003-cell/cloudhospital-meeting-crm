const MEMBERS = ['윤제우', '문세영', '용은영', '김성열', '윤아름'];
const STAGES = ['리드', '미팅', '제안', '협상', '계약', '보류', '실주'];
const PLANS = ['Starter', 'PB', 'Scale-up', 'FlowSite(KR)', '기타'];
const KINDS = ['진전', '활동'];
const RESULTS = ['', '달성', '미달'];
const REASONS = ['', '의사결정자 부재', '성과 의심', '비용 부담', '시기 미룸', '환불·약정 불안', '연락 두절', '내부 준비 지연', '기타'];
const NOTE_TYPES = ['strategy', 'wclose', 'mclose'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const DEFAULT_MONTH_CONTRACTS = 10;

const SESSION_DAYS = 30;
const IP_MAX_FAILS = 5;
const IP_LOCK_MS = 15 * 60e3;
const GLOBAL_MAX_FAILS = 20;
const GLOBAL_WINDOW_MS = 60 * 60e3;
const GLOBAL_LOCK_MS = 60 * 60e3;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS deals (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner TEXT DEFAULT '',
    plan TEXT DEFAULT '', amount INTEGER NOT NULL DEFAULT 0, stage TEXT NOT NULL DEFAULT '리드',
    expected_month TEXT DEFAULT '', contract_date TEXT DEFAULT '', memo TEXT DEFAULT '',
    created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '', updated_by TEXT DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS commits (
    id INTEGER PRIMARY KEY AUTOINCREMENT, week TEXT NOT NULL, deal_id INTEGER NOT NULL,
    owner TEXT DEFAULT '', kind TEXT NOT NULL DEFAULT '진전', target TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '', reason TEXT DEFAULT '', note TEXT DEFAULT '',
    carried_from INTEGER DEFAULT 0, created_at TEXT DEFAULT '', closed_at TEXT DEFAULT '', closed_by TEXT DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS commits_week ON commits (week)`,
  `CREATE TABLE IF NOT EXISTS kpi (
    week TEXT NOT NULL, member TEXT NOT NULL,
    m_plan INTEGER NOT NULL DEFAULT 0, m_actual INTEGER NOT NULL DEFAULT 0,
    p_plan INTEGER NOT NULL DEFAULT 0, p_actual INTEGER NOT NULL DEFAULT 0,
    c_plan INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (week, member))`,
  `CREATE TABLE IF NOT EXISTS notes (
    type TEXT NOT NULL, period TEXT NOT NULL, decisions TEXT DEFAULT '', issues TEXT DEFAULT '',
    next TEXT DEFAULT '', updated_at TEXT DEFAULT '', updated_by TEXT DEFAULT '', PRIMARY KEY (type, period))`,
  `CREATE TABLE IF NOT EXISTS targets (month TEXT PRIMARY KEY, contracts INTEGER NOT NULL DEFAULT 10, revenue INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS members (name TEXT PRIMARY KEY, sort INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    ip TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0)`,
];

let ready;
function init(env) {
  return (ready ??= (async () => {
    await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'seeded'").first();
    if (!row) {
      const mem = env.DB.prepare('INSERT OR IGNORE INTO members (name, sort) VALUES (?, ?)');
      await env.DB.batch([
        ...MEMBERS.map((m, i) => mem.bind(m, i)),
        env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded', '1')"),
      ]);
    }
  })().catch((e) => {
    ready = undefined;
    throw e;
  }));
}

/* ---------- 공통 ---------- */
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
const fail = (status, message) => json({ error: message }, status);
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString();
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((b) => parseInt(b, 16)));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const clean = (v, max) => String(v ?? '').trim().slice(0, max);

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function pbkdf2(pin, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations: 100000 },
    key,
    256
  );
  return hex(bits);
}

/* ---------- 비밀번호·세션 ---------- */
// D1 settings에 저장된 해시가 우선. 없으면 Worker 시크릿 APP_PASSWORD. 둘 다 없으면 잠긴 상태.
async function checkPin(env, pin) {
  const rows = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('pin_salt','pin_hash')").all();
  const s = Object.fromEntries(rows.results.map((r) => [r.key, r.value]));
  if (s.pin_salt && s.pin_hash) return safeEqual(await pbkdf2(pin, s.pin_salt), s.pin_hash);
  if (env.APP_PASSWORD) return safeEqual(await sha256(pin), await sha256(String(env.APP_PASSWORD)));
  return null; // 미설정
}

async function setPin(env, pin) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await pbkdf2(pin, salt);
  const up = env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  await env.DB.batch([up.bind('pin_salt', salt), up.bind('pin_hash', hash)]);
}

function cookie(token, maxAge) {
  return `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

async function sessionOk(req, env) {
  const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.get('Cookie') || '');
  if (!m) return false;
  const row = await env.DB.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').bind(await sha256(m[1])).first();
  return !!row && row.expires_at > Date.now();
}

async function attempt(env, key) {
  return (
    (await env.DB.prepare('SELECT fails, window_start, locked_until FROM login_attempts WHERE ip = ?').bind(key).first()) ||
    { fails: 0, window_start: 0, locked_until: 0 }
  );
}

async function recordFail(env, key, prev, max, windowMs, lockMs) {
  const now = Date.now();
  const fresh = now - prev.window_start > windowMs;
  const fails = fresh ? 1 : prev.fails + 1;
  const windowStart = fresh ? now : prev.window_start;
  const locked = fails >= max ? now + lockMs : 0;
  await env.DB.prepare(
    `INSERT INTO login_attempts (ip, fails, window_start, locked_until) VALUES (?, ?, ?, ?)
     ON CONFLICT(ip) DO UPDATE SET fails = excluded.fails, window_start = excluded.window_start, locked_until = excluded.locked_until`
  ).bind(key, locked ? 0 : fails, locked ? 0 : windowStart, locked).run();
  return { fails, locked };
}

async function login(req, env) {
  const body = await req.json().catch(() => ({}));
  const pin = clean(body.pin, 32);
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  const [mine, all] = await Promise.all([attempt(env, ip), attempt(env, '*')]);
  const lockedUntil = Math.max(mine.locked_until, all.locked_until);
  if (lockedUntil > now) {
    return fail(429, `잠금 상태입니다. ${Math.ceil((lockedUntil - now) / 60e3)}분 뒤에 다시 시도하세요.`);
  }
  if (!pin) return fail(400, '비밀번호를 입력하세요.');

  const ok = await checkPin(env, pin);
  if (ok === null) return fail(503, '비밀번호가 아직 설정되지 않았습니다.');
  if (!ok) {
    const [a] = await Promise.all([
      recordFail(env, ip, mine, IP_MAX_FAILS, IP_LOCK_MS, IP_LOCK_MS),
      recordFail(env, '*', all, GLOBAL_MAX_FAILS, GLOBAL_WINDOW_MS, GLOBAL_LOCK_MS),
    ]);
    if (a.locked) return fail(429, '5회 틀려 15분간 잠겼습니다.');
    return fail(401, `비밀번호가 다릅니다. (${a.fails}/${IP_MAX_FAILS})`);
  }

  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').bind(await sha256(token), now + SESSION_DAYS * 864e5),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip),
  ]);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie(token, SESSION_DAYS * 86400) });
}

/* ---------- 데이터 ---------- */
class Bad extends Error {}
const int = (v, max = 100000000) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > max) throw new Bad('숫자는 0 이상으로 입력하세요.');
  return n;
};
const pick = (v, list, msg) => {
  if (!list.includes(v)) throw new Bad(msg);
  return v;
};
const isMonday = (s) => DATE_RE.test(s) && new Date(s + 'T00:00:00Z').getUTCDay() === 1;
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const week = (v) => {
  const s = clean(v, 10);
  if (!isMonday(s)) throw new Bad('주차는 월요일 날짜로 지정합니다.');
  return s;
};

const DEAL_FIELDS = { name: 120, owner: 30, plan: 20, amount: 0, stage: 10, expected_month: 7, contract_date: 10, memo: 2000 };
function dealPatch(body) {
  const out = {};
  for (const [k, max] of Object.entries(DEAL_FIELDS)) {
    if (!(k in body)) continue;
    if (k === 'amount') { out.amount = int(body.amount); continue; }
    const v = clean(body[k], max);
    if (k === 'name' && !v) throw new Bad('병원명은 비울 수 없습니다.');
    if (k === 'stage') pick(v, STAGES, '단계 값이 올바르지 않습니다.');
    if (k === 'plan' && v) pick(v, PLANS, '플랜 값이 올바르지 않습니다.');
    if (k === 'expected_month' && v && !MONTH_RE.test(v)) throw new Bad('예상 계약월 형식은 YYYY-MM입니다.');
    if (k === 'contract_date' && v && !DATE_RE.test(v)) throw new Bad('날짜 형식은 YYYY-MM-DD입니다.');
    out[k] = v;
  }
  return out;
}

async function bootstrap(env) {
  const [d, c, k, n, t, m] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM deals ORDER BY id DESC'),
    env.DB.prepare('SELECT * FROM commits ORDER BY week DESC, id'),
    env.DB.prepare('SELECT * FROM kpi'),
    env.DB.prepare('SELECT * FROM notes'),
    env.DB.prepare('SELECT * FROM targets'),
    env.DB.prepare('SELECT name FROM members ORDER BY sort, name'),
  ]);
  return json({
    deals: d.results, commits: c.results, kpi: k.results, notes: n.results, targets: t.results,
    members: m.results.map((r) => r.name), today: kstToday(),
    stages: STAGES, plans: PLANS, kinds: KINDS, reasons: REASONS.filter(Boolean), defaultContracts: DEFAULT_MONTH_CONTRACTS,
  });
}

async function saveDeal(env, id, body) {
  const p = dealPatch(body);
  const by = clean(body.by, 30);
  if (id) {
    const cur = await env.DB.prepare('SELECT * FROM deals WHERE id = ?').bind(id).first();
    if (!cur) return fail(404, '딜을 찾을 수 없습니다.');
    // 계약 단계로 바뀌면 계약일을 채우고, 계약에서 벗어나면 비운다. 월 마감 집계의 기준이 계약일이다.
    const stage = p.stage ?? cur.stage;
    if (stage === '계약' && !(p.contract_date ?? cur.contract_date)) p.contract_date = kstToday();
    if (stage !== '계약' && cur.contract_date && !('contract_date' in p)) p.contract_date = '';
    const keys = Object.keys(p);
    if (!keys.length) return fail(400, '바꿀 내용이 없습니다.');
    await env.DB.prepare(`UPDATE deals SET ${[...keys, 'updated_at', 'updated_by'].map((x) => `${x} = ?`).join(', ')} WHERE id = ?`)
      .bind(...keys.map((x) => p[x]), nowIso(), by, id).run();
    return json(await env.DB.prepare('SELECT * FROM deals WHERE id = ?').bind(id).first());
  }
  if (!p.name) return fail(400, '병원명을 입력하세요.');
  if (p.stage === '계약' && !p.contract_date) p.contract_date = kstToday();
  const keys = Object.keys(p);
  const res = await env.DB.prepare(
    `INSERT INTO deals (${keys.join(', ')}, created_at, updated_at, updated_by) VALUES (${keys.map(() => '?').join(', ')}, ?, ?, ?)`
  ).bind(...keys.map((x) => p[x]), nowIso(), nowIso(), by).run();
  return json(await env.DB.prepare('SELECT * FROM deals WHERE id = ?').bind(res.meta.last_row_id).first(), 201);
}

async function createCommit(env, body) {
  const w = week(body.week);
  const dealId = Number(body.deal_id);
  const target = clean(body.target, 300);
  const kind = pick(clean(body.kind, 4) || '진전', KINDS, '약속 유형이 올바르지 않습니다.');
  if (!Number.isInteger(dealId)) return fail(400, '병원을 선택하세요.');
  if (!target) return fail(400, '이번 주 약속을 입력하세요.');
  const deal = await env.DB.prepare('SELECT owner FROM deals WHERE id = ?').bind(dealId).first();
  if (!deal) return fail(404, '딜을 찾을 수 없습니다.');
  const res = await env.DB.prepare(
    'INSERT INTO commits (week, deal_id, owner, kind, target, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(w, dealId, clean(body.owner, 30) || deal.owner || '', kind, target, nowIso()).run();
  return json(await env.DB.prepare('SELECT * FROM commits WHERE id = ?').bind(res.meta.last_row_id).first(), 201);
}

async function updateCommit(env, id, body) {
  const p = {};
  if ('target' in body) { p.target = clean(body.target, 300); if (!p.target) throw new Bad('약속 내용은 비울 수 없습니다.'); }
  if ('kind' in body) p.kind = pick(clean(body.kind, 4), KINDS, '약속 유형이 올바르지 않습니다.');
  if ('owner' in body) p.owner = clean(body.owner, 30);
  if ('result' in body) {
    p.result = pick(clean(body.result, 4), RESULTS, '결과 값이 올바르지 않습니다.');
    p.closed_at = p.result ? nowIso() : '';
    p.closed_by = p.result ? clean(body.by, 30) : '';
    if (p.result !== '미달') p.reason = '';
  }
  if ('reason' in body && p.result !== '달성' && p.result !== '') p.reason = pick(clean(body.reason, 20), REASONS, '미달 사유가 올바르지 않습니다.');
  if ('note' in body) p.note = clean(body.note, 1000);
  const keys = Object.keys(p);
  if (!keys.length) return fail(400, '바꿀 내용이 없습니다.');
  const res = await env.DB.prepare(`UPDATE commits SET ${keys.map((x) => `${x} = ?`).join(', ')} WHERE id = ?`)
    .bind(...keys.map((x) => p[x]), id).run();
  if (!res.meta.changes) return fail(404, '약속을 찾을 수 없습니다.');
  return json(await env.DB.prepare('SELECT * FROM commits WHERE id = ?').bind(id).first());
}

// 지난주에 달성하지 못한 약속(미달·미마감)을 이번 주로 넘긴다. 이미 넘긴 건은 건너뛴다.
async function carry(env, body) {
  const w = week(body.week);
  const prev = addDays(w, -7);
  const res = await env.DB.prepare(
    `INSERT INTO commits (week, deal_id, owner, kind, target, carried_from, created_at)
     SELECT ?, c.deal_id, c.owner, c.kind, c.target, c.id, ? FROM commits c
     JOIN deals d ON d.id = c.deal_id
     WHERE c.week = ? AND c.result != '달성' AND d.stage NOT IN ('계약', '보류', '실주')
       AND NOT EXISTS (SELECT 1 FROM commits x WHERE x.carried_from = c.id)`
  ).bind(w, nowIso(), prev).run();
  const rows = await env.DB.prepare('SELECT * FROM commits WHERE week = ? ORDER BY id').bind(w).all();
  return json({ added: res.meta.changes, commits: rows.results });
}

async function saveKpi(env, body) {
  const w = week(body.week);
  const member = clean(body.member, 30);
  if (!member) return fail(400, '담당자를 선택하세요.');
  const f = {};
  for (const k of ['m_plan', 'm_actual', 'p_plan', 'p_actual', 'c_plan']) if (k in body) f[k] = int(body[k], 9999);
  const keys = Object.keys(f);
  if (!keys.length) return fail(400, '바꿀 내용이 없습니다.');
  await env.DB.prepare(
    `INSERT INTO kpi (week, member, ${keys.join(', ')}) VALUES (?, ?, ${keys.map(() => '?').join(', ')})
     ON CONFLICT(week, member) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}`
  ).bind(w, member, ...keys.map((k) => f[k])).run();
  return json(await env.DB.prepare('SELECT * FROM kpi WHERE week = ? AND member = ?').bind(w, member).first());
}

async function saveNote(env, body) {
  const type = pick(clean(body.type, 10), NOTE_TYPES, '미팅 종류가 올바르지 않습니다.');
  const period = clean(body.period, 10);
  if (type === 'mclose' ? !MONTH_RE.test(period) : !isMonday(period)) return fail(400, '기간 값이 올바르지 않습니다.');
  await env.DB.prepare(
    `INSERT INTO notes (type, period, decisions, issues, next, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(type, period) DO UPDATE SET decisions = excluded.decisions, issues = excluded.issues,
       next = excluded.next, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).bind(type, period, clean(body.decisions, 4000), clean(body.issues, 4000), clean(body.next, 4000), nowIso(), clean(body.by, 30)).run();
  return json(await env.DB.prepare('SELECT * FROM notes WHERE type = ? AND period = ?').bind(type, period).first());
}

async function saveTarget(env, body) {
  const month = clean(body.month, 7);
  if (!MONTH_RE.test(month)) return fail(400, '월 형식은 YYYY-MM입니다.');
  const contracts = int(body.contracts, 9999);
  const revenue = int(body.revenue);
  await env.DB.prepare(
    `INSERT INTO targets (month, contracts, revenue) VALUES (?, ?, ?)
     ON CONFLICT(month) DO UPDATE SET contracts = excluded.contracts, revenue = excluded.revenue`
  ).bind(month, contracts, revenue).run();
  return json({ month, contracts, revenue });
}

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // 엑셀 수식 주입 방지
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function exportCsv(env, kind) {
  let head, rows;
  if (kind === 'commits') {
    head = ['주차(월요일)', '병원', '담당', '유형', '약속', '결과', '미달 사유', '결과 메모', '이월 여부'];
    rows = await env.DB.prepare(
      `SELECT c.week, d.name, c.owner, c.kind, c.target, c.result, c.reason, c.note,
       CASE WHEN c.carried_from > 0 THEN '이월' ELSE '' END FROM commits c
       LEFT JOIN deals d ON d.id = c.deal_id ORDER BY c.week DESC, c.id`
    ).raw();
  } else {
    head = ['No', '병원', '담당', '플랜', '금액(만원)', '단계', '예상 계약월', '계약일', '메모'];
    rows = await env.DB.prepare(
      'SELECT id, name, owner, plan, amount, stage, expected_month, contract_date, memo FROM deals ORDER BY id'
    ).raw();
  }
  const csv = '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="cloudhospital-${kind}-${kstToday()}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

/* ---------- 라우터 ---------- */
async function api(req, env, url) {
  const { pathname } = url;
  const method = req.method;

  // 다른 사이트에서 보낸 변경 요청은 받지 않는다.
  if (method !== 'GET') {
    const origin = req.headers.get('Origin');
    if (origin && origin !== url.origin) return fail(403, '허용되지 않은 요청입니다.');
  }

  await init(env);

  if (pathname === '/api/login' && method === 'POST') return login(req, env);
  if (pathname === '/api/session' && method === 'GET') {
    const set = await env.DB.prepare("SELECT 1 AS x FROM settings WHERE key = 'pin_hash'").first();
    return json({ ok: await sessionOk(req, env), needsSetup: !set && !env.APP_PASSWORD });
  }
  // 최초 1회: 비밀번호가 없을 때만 설정할 수 있다.
  if (pathname === '/api/setup' && method === 'POST') {
    const set = await env.DB.prepare("SELECT 1 AS x FROM settings WHERE key = 'pin_hash'").first();
    if (set || env.APP_PASSWORD) return fail(409, '비밀번호가 이미 설정되어 있습니다.');
    const b = await req.json().catch(() => ({}));
    const pin = clean(b.pin, 32);
    if (!/^\d{6,12}$/.test(pin)) return fail(400, '비밀번호는 숫자 6~12자리입니다.');
    await setPin(env, pin);
    return json({ ok: true });
  }
  if (!(await sessionOk(req, env))) return fail(401, '로그인이 필요합니다.');

  if (pathname === '/api/logout' && method === 'POST') {
    const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.get('Cookie') || '');
    if (m) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(m[1])).run();
    return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
  }
  if (pathname === '/api/bootstrap' && method === 'GET') return bootstrap(env);
  if (pathname === '/api/export/deals.csv' && method === 'GET') return exportCsv(env, 'deals');
  if (pathname === '/api/export/commits.csv' && method === 'GET') return exportCsv(env, 'commits');

  const body = method === 'GET' || method === 'DELETE' ? {} : await req.json().catch(() => ({}));
  let m;

  if (pathname === '/api/deals' && method === 'POST') return saveDeal(env, 0, body);
  if ((m = /^\/api\/deals\/(\d+)$/.exec(pathname)) && method === 'PATCH') return saveDeal(env, Number(m[1]), body);
  if ((m = /^\/api\/deals\/(\d+)$/.exec(pathname)) && method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM commits WHERE deal_id = ?').bind(Number(m[1])),
      env.DB.prepare('DELETE FROM deals WHERE id = ?').bind(Number(m[1])),
    ]);
    return json({ ok: true });
  }
  if (pathname === '/api/commits' && method === 'POST') return createCommit(env, body);
  if (pathname === '/api/commits/carry' && method === 'POST') return carry(env, body);
  if ((m = /^\/api\/commits\/(\d+)$/.exec(pathname)) && method === 'PATCH') return updateCommit(env, Number(m[1]), body);
  if ((m = /^\/api\/commits\/(\d+)$/.exec(pathname)) && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM commits WHERE id = ?').bind(Number(m[1])).run();
    return json({ ok: true });
  }
  if (pathname === '/api/kpi' && method === 'PUT') return saveKpi(env, body);
  if (pathname === '/api/notes' && method === 'PUT') return saveNote(env, body);
  if (pathname === '/api/targets' && method === 'PUT') return saveTarget(env, body);
  if (pathname === '/api/members' && method === 'POST') {
    const name = clean(body.name, 30);
    if (!name) return fail(400, '이름을 입력하세요.');
    await env.DB.prepare('INSERT OR IGNORE INTO members (name, sort) VALUES (?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM members))').bind(name).run();
    return json({ ok: true }, 201);
  }
  if ((m = /^\/api\/members\/(.+)$/.exec(pathname)) && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM members WHERE name = ?').bind(decodeURIComponent(m[1])).run();
    return json({ ok: true });
  }
  if (pathname === '/api/pin' && method === 'POST') {
    const current = clean(body.current, 32);
    const next = clean(body.next, 32);
    if (!/^\d{6,12}$/.test(next)) return fail(400, '새 비밀번호는 숫자 6~12자리입니다.');
    if (!(await checkPin(env, current))) return fail(401, '현재 비밀번호가 다릅니다.');
    await setPin(env, next);
    return json({ ok: true });
  }
  return fail(404, '없는 주소입니다.');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await api(req, env, url);
      } catch (e) {
        if (e instanceof Bad) return fail(400, e.message);
        console.error(e);
        return fail(500, '서버 오류가 발생했습니다.');
      }
    }
    return env.ASSETS.fetch(req);
  },
};
