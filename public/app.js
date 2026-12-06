'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  deals: [], commits: [], kpi: [], notes: [], targets: [], members: [], today: '',
  stages: [], plans: [], kinds: [], reasons: [], defaultContracts: 10,
  me: '', week: '', month: '', closeMode: 'week', dealFilter: 'open', mine: false,
};
const OPEN = ['리드', '미팅', '제안', '협상'];
const SHADE = ['var(--blue-200)', 'var(--blue-300)', 'var(--blue)', 'var(--navy)']; // 리드→협상
const STAGE_CLASS = { 리드: 's-0', 미팅: 's-1', 제안: 's-2', 협상: 's-3', 계약: 's-4', 보류: 's-5', 실주: 's-5' };

/* ---------- 날짜·숫자 ---------- */
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const monday = (s) => addDays(s, -((new Date(s + 'T00:00:00Z').getUTCDay() + 6) % 7));
const md = (s) => `${Number(s.slice(5, 7))}.${s.slice(8, 10)}`;
const weekName = (w) => `${Number(w.slice(5, 7))}월 ${Math.ceil(Number(w.slice(8, 10)) / 7)}주차`;
const monthName = (m) => `${m.slice(0, 4)}년 ${Number(m.slice(5, 7))}월`;
const addMonth = (m, n) => {
  const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const pctText = (a, b) => (b ? pct(a, b) + '%' : '–');
const money = (v) => {
  const n = Number(v) || 0;
  if (!n) return '0';
  return n >= 10000 ? `${(n / 10000).toFixed(n % 10000 ? 1 : 0)}억` : `${n.toLocaleString('ko-KR')}만`;
};

/* ---------- 집계 ---------- */
const dealOf = (id) => S.deals.find((d) => d.id === id);
const commitsOf = (w) => S.commits.filter((c) => c.week === w);
const commitsInMonth = (m) => S.commits.filter((c) => c.week.startsWith(m));
const kpiOf = (w, member) =>
  S.kpi.find((k) => k.week === w && k.member === member) || { m_plan: 0, m_actual: 0, p_plan: 0, p_actual: 0, c_plan: 0 };
const kpiInMonth = (m) => S.kpi.filter((k) => k.week.startsWith(m));
const contracted = (from, to) =>
  S.deals.filter((d) => d.stage === '계약' && d.contract_date && d.contract_date >= from && d.contract_date <= to);
const contractedWeek = (w) => contracted(w, addDays(w, 6));
const contractedMonth = (m) => contracted(m + '-01', m + '-31');
const targetOf = (m) => S.targets.find((t) => t.month === m) || { month: m, contracts: S.defaultContracts, revenue: 0 };
const noteOf = (type, period) => S.notes.find((n) => n.type === type && n.period === period) || { decisions: '', issues: '', next: '' };
const done = (list) => list.filter((c) => c.result === '달성').length;
const sum = (list, k) => list.reduce((a, x) => a + (Number(x[k]) || 0), 0);
// 담당자 목록에 없는 이름으로 남은 기록도 표에서 빠지지 않게 한다.
const people = (...lists) => {
  const names = [...S.members];
  lists.flat().forEach((x) => { const n = x.owner ?? x.member; if (n && !names.includes(n)) names.push(n); });
  return names;
};

/* ---------- 저장소·통신 ---------- */
const store = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 비공개 모드 */ } },
};

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !['/api/login', '/api/pin'].includes(path)) {
    showLogin(false);
    throw new Error('로그인이 필요합니다.');
  }
  if (!res.ok) throw new Error(data.error || '요청을 처리하지 못했습니다.');
  return data;
}

let toastTimer;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast on' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), bad ? 3200 : 1600);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };
const upsert = (list, row, same) => {
  const i = list.findIndex(same);
  if (i < 0) list.push(row); else list[i] = row;
};

/* ---------- 로그인·최초 설정 ---------- */
let setupMode = false;
function showLogin(setup) {
  setupMode = !!setup;
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#pin2').hidden = $('#pin2Label').hidden = !setup;
  $('#pinLabel').textContent = setup ? '새 비밀번호 (숫자 6~12자리)' : '비밀번호';
  $('#loginSub').textContent = setup ? '처음 여는 사이트입니다. 팀 공용 비밀번호를 정하세요.' : '월요일의 약속을 금요일의 숫자로.';
  $('#loginBtn').textContent = setup ? '비밀번호 설정' : '들어가기';
  $('#pin').value = $('#pin2').value = '';
  $('#pin').focus();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#loginMsg');
  msg.textContent = '';
  const pin = $('#pin').value;
  try {
    if (setupMode) {
      if (pin !== $('#pin2').value) throw new Error('두 비밀번호가 다릅니다.');
      await api('/api/setup', 'POST', { pin });
    }
    await api('/api/login', 'POST', { pin });
    await start();
  } catch (err) {
    msg.textContent = err.message;
    $('#pin').value = $('#pin2').value = '';
    $('#pin').focus();
  }
});

async function start() {
  Object.assign(S, await api('/api/bootstrap'));
  S.me = S.members.includes(store.get('me')) ? store.get('me') : '';
  S.week = monday(S.today);
  S.month = S.today.slice(0, 7);
  $('#login').hidden = true;
  $('#app').hidden = false;
  renderMe();
  if (!S.me) openMe();
  route();
}

function renderMe() { $('#meBtn').textContent = S.me || '이름 선택'; }
function openMe() {
  $('#meList').innerHTML = S.members.map((m) => `<button type="button" data-me="${esc(m)}">${esc(m)}</button>`).join('');
  $('#meDlg').showModal();
}
$('#meBtn').addEventListener('click', openMe);
$('#meList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-me]');
  if (!b) return;
  S.me = b.dataset.me;
  store.set('me', S.me);
  renderMe();
  $('#meDlg').close();
  route();
});
$$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

/* ---------- 공통 조각 ---------- */
const head = (eyebrow, a, b, sub) =>
  `<p class="eyebrow">${eyebrow}</p><h1 class="headline">${a} <em>${b}</em></h1><p class="sub">${sub}</p>`;
const stat = (value, label, key) => `<div class="stat${key ? ' key' : ''}"><b>${value}</b><span>${label}</span></div>`;
const weekNav = () =>
  `<div class="nav"><button type="button" data-act="week" data-n="-1" aria-label="이전 주">‹</button>
   <div>${weekName(S.week)}${S.week === monday(S.today) ? ' · 이번 주' : ''}<small>${md(S.week)} ~ ${md(addDays(S.week, 6))}</small></div>
   <button type="button" data-act="week" data-n="1" aria-label="다음 주">›</button></div>`;
const monthNav = () =>
  `<div class="nav"><button type="button" data-act="month" data-n="-1" aria-label="이전 달">‹</button>
   <div>${monthName(S.month)}${S.month === S.today.slice(0, 7) ? ' · 이번 달' : ''}</div>
   <button type="button" data-act="month" data-n="1" aria-label="다음 달">›</button></div>`;
const stagePill = (st) => `<span class="pill ${STAGE_CLASS[st] || 's-0'}">${esc(st)}</span>`;
const kindPill = (c) =>
  `<span class="pill ${c.kind === '진전' ? 'k-adv' : 'k-act'}">${esc(c.kind)}</span>${c.carried_from ? '<span class="pill k-carry">이월</span>' : ''}`;
const notesForm = (type, period, labels) => {
  const n = noteOf(type, period);
  return `<div class="card set">
    <label>${labels[0]}<textarea data-note="decisions" rows="3">${esc(n.decisions)}</textarea></label>
    <label>${labels[1]}<textarea data-note="issues" rows="3">${esc(n.issues)}</textarea></label>
    <label>${labels[2]}<textarea data-note="next" rows="3">${esc(n.next)}</textarea></label>
    <button type="button" class="btn primary" data-act="note" data-type="${type}" data-period="${period}">메모 저장</button>
    ${n.updated_by ? `<p class="hint">마지막 저장: ${esc(n.updated_by)} · ${esc((n.updated_at || '').slice(0, 10))}</p>` : ''}
  </div>`;
};

/* ---------- 현황 ---------- */
function viewHome() {
  const m = S.today.slice(0, 7);
  const w = monday(S.today);
  const t = targetOf(m);
  const won = contractedMonth(m);
  const left = Math.max(t.contracts - won.length, 0);
  const wc = commitsOf(w);
  const open = S.deals.filter((d) => OPEN.includes(d.stage));
  const counts = OPEN.map((st) => open.filter((d) => d.stage === st).length);
  const lastDay = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
  const daysLeft = lastDay - Number(S.today.slice(8, 10)) + 1;
  const names = people(open, wc, won);

  return head('01 · 현황', `${Number(m.slice(5, 7))}월 계약 ${won.length}건.`,
      left ? `목표까지 ${left}건 남았습니다.` : '월 목표를 채웠습니다.',
      `월 목표 ${t.contracts}건 · 남은 날 ${daysLeft}일 · 진행 중 딜 ${open.length}건`) +
    `<div class="stats">
      ${stat(`${won.length}<small>/${t.contracts}</small>`, '이번 달 계약', true)}
      ${stat(pctText(won.length, t.contracts), '월 목표 달성률')}
      ${stat(pctText(done(wc), wc.length), `이번 주 약속 달성률 (${done(wc)}/${wc.length})`)}
      ${stat(money(sum(open, 'amount')), '진행 중 딜 금액 합계')}
    </div>
    <h3>파이프라인</h3>
    <div class="card">
      ${open.length ? `<div class="bar">${counts.map((n, i) => (n ? `<i style="flex:${n};background:${SHADE[i]}"></i>` : '')).join('')}</div>` : ''}
      <ul class="legend">${OPEN.map((st, i) => `<li><i style="background:${SHADE[i]}"></i>${st} <b>${counts[i]}</b></li>`).join('')}</ul>
      ${open.length ? '' : '<p class="hint">아직 등록된 딜이 없습니다. 딜 탭에서 진행 중인 병원부터 넣으세요.</p>'}
    </div>
    <h3>담당자별</h3>
    <div class="scroll"><table class="tbl">
      <tr><th>담당</th><th>이번 달 계약</th><th>이번 주 약속</th><th>진행 딜</th></tr>
      ${names.map((n) => {
        const mine = wc.filter((c) => c.owner === n);
        return `<tr><td>${esc(n)}</td><td><b>${won.filter((d) => d.owner === n).length}</b></td>
          <td>${done(mine)}/${mine.length}</td><td>${open.filter((d) => d.owner === n).length}</td></tr>`;
      }).join('')}
    </table></div>
    <div class="summary"><span>이번 주 약속<b>${wc.length}</b></span><span>미마감<b>${wc.filter((c) => !c.result).length}</b></span>
      <span>진전 비율<b>${pctText(wc.filter((c) => c.kind === '진전').length, wc.length)}</b></span></div>`;
}

/* ---------- 주간전략 ---------- */
function viewPlan() {
  const list = commitsOf(S.week);
  const adv = list.filter((c) => c.kind === '진전').length;
  const carryable = commitsOf(addDays(S.week, -7)).filter((c) => {
    const d = dealOf(c.deal_id);
    return c.result !== '달성' && d && OPEN.includes(d.stage) && !S.commits.some((x) => x.carried_from === c.id);
  }).length;
  const names = people(list);

  return weekNav() +
    head('02 · 주간전략미팅', `이번 주 약속 ${list.length}건.`, `고객 행동(진전) ${adv}건.`,
      '월요일에 병원별로 금요일까지 만들 결과를 한 줄씩 적습니다. 금요일 마감에서 달성·미달로 닫습니다.') +
    (carryable ? `<button type="button" class="btn primary" data-act="carry" style="width:100%">지난주 미달·미마감 ${carryable}건 이월</button>` : '') +
    `<div class="h3row"><h3>병원별 약속</h3><button type="button" class="btn primary" data-act="addCommit">약속 추가</button></div>
    <div class="list">${list.length ? names.map((n) => {
      const mine = list.filter((c) => (c.owner || '') === n);
      return mine.map((c) => commitCard(c, false)).join('');
    }).join('') + list.filter((c) => !c.owner).map((c) => commitCard(c, false)).join('')
      : '<div class="empty">이번 주 약속이 없습니다. 진행 중인 병원마다 한 줄씩 추가하세요.</div>'}</div>
    <h3>담당자별 주간 목표</h3>
    <div class="scroll"><table class="tbl">
      <tr><th>담당</th><th>원장 미팅</th><th>제안</th><th>계약</th></tr>
      ${S.members.map((n) => {
        const k = kpiOf(S.week, n);
        const inp = (f) => `<input type="number" inputmode="numeric" min="0" value="${k[f] || ''}" placeholder="0" data-kpi="${f}" data-member="${esc(n)}" aria-label="${esc(n)} ${f}">`;
        return `<tr><td>${esc(n)}</td><td>${inp('m_plan')}</td><td>${inp('p_plan')}</td><td>${inp('c_plan')}</td></tr>`;
      }).join('')}
      <tr class="sum"><td>합계</td>${['m_plan', 'p_plan', 'c_plan'].map((f) => `<td>${sum(S.members.map((n) => kpiOf(S.week, n)), f)}</td>`).join('')}</tr>
    </table></div>
    <h3>미팅 메모</h3>` + notesForm('strategy', S.week, ['이번 주 결정 사항', '막힌 지점·지원 요청', '대표 지시·공유 사항']);
}

function commitCard(c, closing) {
  const d = dealOf(c.deal_id) || { name: '(삭제된 딜)', stage: '' };
  let body = '';
  if (closing) {
    body = `<div class="verdict">
        <button type="button" class="ok" data-act="result" data-id="${c.id}" data-v="달성" aria-pressed="${c.result === '달성'}">달성</button>
        <button type="button" class="no" data-act="result" data-id="${c.id}" data-v="미달" aria-pressed="${c.result === '미달'}">미달</button>
      </div>
      <div class="after">
        ${c.result === '미달' ? `<label>미달 사유<select data-commit="reason" data-id="${c.id}"><option value="">선택</option>${S.reasons.map((r) => `<option${r === c.reason ? ' selected' : ''}>${esc(r)}</option>`).join('')}</select></label>` : ''}
        <div class="row2">
          <label>결과 메모<input data-commit="note" data-id="${c.id}" value="${esc(c.note)}" maxlength="1000" placeholder="실제로 일어난 일"></label>
          <label>딜 단계<select data-stage="${c.deal_id}">${S.stages.map((s) => `<option${s === d.stage ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
        </div>
      </div>`;
  }
  return `<div class="commit">
    <div class="commit-top"><b>${esc(d.name)}</b>${d.stage ? stagePill(d.stage) : ''}${kindPill(c)}
      ${closing ? '' : `<button type="button" class="x" data-act="delCommit" data-id="${c.id}">삭제</button>`}</div>
    <p>${esc(c.target)}</p>
    <p class="who">${esc(c.owner || '담당 미정')}${!closing && c.result ? ` · ${esc(c.result)}` : ''}</p>${body}</div>`;
}

/* ---------- 마감 ---------- */
function viewClose() {
  const seg = `<div class="seg"><button type="button" data-act="mode" data-v="week" aria-pressed="${S.closeMode === 'week'}">주간 마감</button>
    <button type="button" data-act="mode" data-v="month" aria-pressed="${S.closeMode === 'month'}">월 마감</button></div>`;
  return seg + (S.closeMode === 'week' ? closeWeek() : closeMonth());
}

function reasonBars(list) {
  const miss = list.filter((c) => c.result === '미달');
  if (!miss.length) return '<p class="hint">미달 건이 없습니다.</p>';
  const rows = [...S.reasons, ''].map((r) => [r || '사유 미입력', miss.filter((c) => (c.reason || '') === r).length])
    .filter((r) => r[1]).sort((a, b) => b[1] - a[1]);
  const max = rows[0][1];
  return rows.map(([r, n]) => `<div class="hbar"><span>${esc(r)}</span><div><i style="width:${(n / max) * 100}%"></i></div><b>${n}</b></div>`).join('');
}

function closeWeek() {
  const list = commitsOf(S.week);
  const ok = done(list);
  const pending = list.filter((c) => !c.result).length;
  const won = contractedWeek(S.week);
  const names = people(list, won);
  const rows = names.map((n) => ({ n, k: kpiOf(S.week, n), c: won.filter((d) => d.owner === n).length }));
  const cell = (r, f) => `<span class="plan">${r.k[f + '_plan']} →</span><input type="number" inputmode="numeric" min="0" value="${r.k[f + '_actual'] || ''}" placeholder="0" data-kpi="${f}_actual" data-member="${esc(r.n)}" aria-label="${esc(r.n)} ${f} 실적">`;

  return weekNav() +
    head('03 · 주간 마감미팅', `약속 ${list.length}건 중 ${ok}건 달성.`, `달성률 ${pctText(ok, list.length)}.`,
      '월요일 약속을 달성·미달로 닫고, 미달은 사유를 남깁니다. 딜 단계를 여기서 바꾸면 현황과 월 마감에 바로 반영됩니다.') +
    `<div class="stats">
      ${stat(pctText(ok, list.length), '약속 달성률', true)}
      ${stat(pending, '미마감 약속')}
      ${stat(won.length, '이번 주 계약')}
      ${stat(money(sum(won, 'amount')), '이번 주 계약 금액')}
    </div>
    <h3>약속 닫기</h3>
    <div class="list">${list.length ? list.map((c) => commitCard(c, true)).join('') : '<div class="empty">이 주에 등록된 약속이 없습니다. 주간전략 탭에서 먼저 약속을 넣으세요.</div>'}</div>
    <h3>담당자별 목표 → 실적</h3>
    <div class="scroll"><table class="tbl">
      <tr><th>담당</th><th>원장 미팅</th><th>제안</th><th>계약</th></tr>
      ${rows.map((r) => `<tr><td>${esc(r.n)}</td><td>${cell(r, 'm')}</td><td>${cell(r, 'p')}</td><td><span class="plan">${r.k.c_plan} →</span><b>${r.c}</b></td></tr>`).join('')}
      <tr class="sum"><td>합계</td><td>${sum(rows.map((r) => r.k), 'm_plan')} → ${sum(rows.map((r) => r.k), 'm_actual')}</td>
        <td>${sum(rows.map((r) => r.k), 'p_plan')} → ${sum(rows.map((r) => r.k), 'p_actual')}</td>
        <td>${sum(rows.map((r) => r.k), 'c_plan')} → ${won.length}</td></tr>
    </table></div>
    <p class="hint" style="margin-top:8px">계약 실적은 딜 단계가 '계약'이고 계약일이 이 주에 속한 건을 자동 집계합니다.</p>
    <h3>미달 사유</h3><div class="card">${reasonBars(list)}</div>
    <h3>마감 메모</h3>` + notesForm('wclose', S.week, ['이번 주 배운 것', '반복된 걸림돌', '다음 주로 넘길 과제']);
}

function closeMonth() {
  const m = S.month;
  const t = targetOf(m);
  const won = contractedMonth(m);
  const list = commitsInMonth(m);
  const ks = kpiInMonth(m);
  const meet = sum(ks, 'm_actual');
  const prop = sum(ks, 'p_actual');
  const rev = sum(won, 'amount');
  const names = people(list, won, ks);
  const open = S.deals.filter((d) => OPEN.includes(d.stage));
  const slipped = open.filter((d) => d.expected_month && d.expected_month <= m);

  return monthNav() +
    head('04 · 월 마감미팅', `${Number(m.slice(5, 7))}월 계약 ${won.length}건.`, `목표 ${t.contracts}건 대비 ${pctText(won.length, t.contracts)}.`,
      '주간 마감이 쌓여 자동으로 집계됩니다. 활동 수치는 월요일이 이 달에 속한 주의 합계입니다.') +
    `<div class="stats">
      ${stat(`${won.length}<small>/${t.contracts}</small>`, '계약 건수', true)}
      ${stat(money(rev), t.revenue ? `계약 금액 (목표 ${money(t.revenue)} · ${pctText(rev, t.revenue)})` : '계약 금액')}
      ${stat(pctText(done(list), list.length), `주간 약속 달성률 (${done(list)}/${list.length})`)}
      ${stat(pctText(list.filter((c) => c.kind === '진전').length, list.length), '약속 중 진전 비율')}
    </div>
    <h3>전환 구조</h3>
    <div class="card"><div class="funnel">
      <div><b>${meet}</b><span>원장 미팅</span></div><em>${pctText(prop, meet)}</em>
      <div><b>${prop}</b><span>제안</span></div><em>${pctText(won.length, prop)}</em>
      <div><b>${won.length}</b><span>계약</span></div>
    </div><p class="hint" style="margin-top:10px">미팅·제안은 주간 마감에 입력한 실적, 계약은 계약일 기준 자동 집계입니다. 같은 달 안의 건수 비율이라 실제 전환율과 시차가 있습니다.</p></div>
    <h3>담당자별</h3>
    <div class="scroll"><table class="tbl">
      <tr><th>담당</th><th>계약</th><th>금액</th><th>미팅</th><th>제안</th><th>약속 달성</th></tr>
      ${names.map((n) => {
        const w = won.filter((d) => d.owner === n);
        const k = ks.filter((x) => x.member === n);
        const c = list.filter((x) => x.owner === n);
        return `<tr><td>${esc(n)}</td><td><b>${w.length}</b></td><td>${money(sum(w, 'amount'))}</td><td>${sum(k, 'm_actual')}</td><td>${sum(k, 'p_actual')}</td><td>${pctText(done(c), c.length)}</td></tr>`;
      }).join('')}
      <tr class="sum"><td>합계</td><td>${won.length}</td><td>${money(rev)}</td><td>${meet}</td><td>${prop}</td><td>${pctText(done(list), list.length)}</td></tr>
    </table></div>
    <h3>미달 사유</h3><div class="card">${reasonBars(list)}</div>
    <h3>계약 ${won.length}건</h3>
    <div class="list">${won.length ? won.map(dealItem).join('') : '<div class="empty">이 달 계약일로 기록된 딜이 없습니다.</div>'}</div>
    <h3>예상월을 넘긴 진행 딜 ${slipped.length}건</h3>
    <div class="list">${slipped.length ? slipped.map(dealItem).join('') : '<div class="empty">예상 계약월이 지난 딜이 없습니다.</div>'}</div>
    <h3>월 목표</h3>
    <div class="card grid3">
      <label>계약 건수<input id="tgContracts" type="number" inputmode="numeric" min="0" value="${t.contracts}"></label>
      <label>계약 금액(만원)<input id="tgRevenue" type="number" inputmode="numeric" min="0" value="${t.revenue || ''}" placeholder="미설정"></label>
      <button type="button" class="btn primary" data-act="target">저장</button>
    </div>
    <h3>월 마감 메모</h3>` + notesForm('mclose', m, ['이번 달 결론', '구조적 문제', '다음 달 전략']);
}

/* ---------- 딜 ---------- */
function dealItem(d) {
  const late = OPEN.includes(d.stage) && d.expected_month && d.expected_month < S.today.slice(0, 7);
  return `<a class="item" href="#" data-act="editDeal" data-id="${d.id}">
    <div class="item-top"><span class="item-name">${esc(d.name)}</span>${stagePill(d.stage)}</div>
    <div class="item-meta">${esc(d.owner || '담당 미정')}${d.plan ? ' · ' + esc(d.plan) : ''}${d.amount ? ' · ' + money(d.amount) : ''}</div>
    ${d.stage === '계약' && d.contract_date ? `<div class="item-next">계약일 ${esc(d.contract_date)}</div>`
      : d.expected_month ? `<div class="item-next${late ? ' late' : ''}">예상 계약 ${esc(d.expected_month)}${late ? ' · 지남' : ''}</div>` : ''}
  </a>`;
}

function viewDeals() {
  const f = S.dealFilter;
  const list = S.deals.filter((d) =>
    (f === 'all' || (f === 'open' && OPEN.includes(d.stage)) || (f === 'won' && d.stage === '계약') || (f === 'lost' && ['보류', '실주'].includes(d.stage)) || d.stage === f) &&
    (!S.mine || d.owner === S.me));
  const chip = (v, label) => `<button type="button" class="chip" data-act="filter" data-v="${v}" aria-pressed="${f === v}">${label}</button>`;
  const open = S.deals.filter((d) => OPEN.includes(d.stage));
  return head('05 · 딜', `진행 중 ${open.length}건.`, `합계 ${money(sum(open, 'amount'))}.`, '주간 약속과 마감 집계의 기준이 되는 병원 목록입니다.') +
    `<div class="filters"><div class="chips">${chip('open', '진행 중')}${OPEN.map((s) => chip(s, s)).join('')}${chip('won', '계약')}${chip('lost', '보류·실주')}${chip('all', '전체')}
      <button type="button" class="chip" data-act="mine" aria-pressed="${S.mine}">내 담당만</button></div></div>
    <p class="count">${list.length}건</p>
    <div class="list">${list.length ? list.map(dealItem).join('') : '<div class="empty">조건에 맞는 딜이 없습니다.</div>'}</div>
    <button type="button" class="fabx" data-act="addDeal">딜 추가</button>`;
}

let editingDeal = 0;
let afterDeal = null;
function openDeal(id) {
  const d = id ? dealOf(id) : null;
  editingDeal = id || 0;
  const opt = (list, cur, blank) => (blank ? `<option value="">${blank}</option>` : '') + list.map((x) => `<option${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('');
  $('#dfTitle').textContent = d ? '딜 수정' : '딜 추가';
  $('#dfName').value = d?.name || '';
  $('#dfOwner').innerHTML = opt(people(d ? [d] : []), d ? d.owner : S.me, '담당 미정');
  $('#dfStage').innerHTML = opt(S.stages, d?.stage || '리드');
  $('#dfPlan').innerHTML = opt(S.plans, d?.plan || '', '미정');
  $('#dfAmount').value = d?.amount || '';
  $('#dfMonth').value = d?.expected_month || '';
  $('#dfContract').value = d?.contract_date || '';
  $('#dfMemo').value = d?.memo || '';
  $('#dfMsg').textContent = '';
  $('#dfDelete').hidden = !d;
  $('#dealDlg').showModal();
}

$('#dealForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    name: $('#dfName').value, owner: $('#dfOwner').value, stage: $('#dfStage').value, plan: $('#dfPlan').value,
    amount: $('#dfAmount').value || 0, expected_month: $('#dfMonth').value, contract_date: $('#dfContract').value,
    memo: $('#dfMemo').value, by: S.me,
  };
  try {
    const row = await api(editingDeal ? `/api/deals/${editingDeal}` : '/api/deals', editingDeal ? 'PATCH' : 'POST', body);
    upsert(S.deals, row, (d) => d.id === row.id);
    S.deals.sort((a, b) => b.id - a.id);
    $('#dealDlg').close();
    toast('저장했습니다.');
    const cb = afterDeal;
    afterDeal = null;
    if (cb) cb(row); else route();
  } catch (err) { $('#dfMsg').textContent = err.message; }
});
$('#dealDlg').addEventListener('close', () => setTimeout(() => (afterDeal = null), 0));
$('#dfDelete').addEventListener('click', guard(async () => {
  if (!confirm('이 딜과 연결된 주간 약속이 함께 삭제됩니다. 삭제할까요?')) return;
  await api(`/api/deals/${editingDeal}`, 'DELETE');
  S.deals = S.deals.filter((d) => d.id !== editingDeal);
  S.commits = S.commits.filter((c) => c.deal_id !== editingDeal);
  $('#dealDlg').close();
  toast('삭제했습니다.');
  route();
}));

/* ---------- 약속 추가 ---------- */
function openCommit(dealId) {
  const open = S.deals.filter((d) => OPEN.includes(d.stage));
  $('#cfDeal').innerHTML = '<option value="">병원 선택</option>' +
    open.map((d) => `<option value="${d.id}"${d.id === dealId ? ' selected' : ''}>${esc(d.name)} · ${esc(d.stage)}</option>`).join('');
  const d = dealId ? dealOf(dealId) : null;
  $('#cfOwner').innerHTML = '<option value="">담당 미정</option>' + S.members.map((m) => `<option${m === (d?.owner || S.me) ? ' selected' : ''}>${esc(m)}</option>`).join('');
  $('#cfKind').innerHTML = S.kinds.map((k) => `<option>${k}</option>`).join('');
  $('#cfTarget').value = '';
  $('#cfMsg').textContent = '';
  $('#commitDlg').showModal();
}
$('#cfDeal').addEventListener('change', () => {
  const d = dealOf(Number($('#cfDeal').value));
  if (d?.owner && S.members.includes(d.owner)) $('#cfOwner').value = d.owner;
});
$('#cfNewDeal').addEventListener('click', () => {
  $('#commitDlg').close();
  afterDeal = (row) => { route(); openCommit(row.id); };
  openDeal(0);
});
$('#commitForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const row = await api('/api/commits', 'POST', {
      week: S.week, deal_id: Number($('#cfDeal').value), owner: $('#cfOwner').value, kind: $('#cfKind').value, target: $('#cfTarget').value,
    });
    S.commits.push(row);
    $('#commitDlg').close();
    toast('약속을 추가했습니다.');
    route();
  } catch (err) { $('#cfMsg').textContent = err.message; }
});

/* ---------- 설정 ---------- */
function viewSettings() {
  return head('06 · 설정', '팀과 비밀번호를', '여기서 관리합니다.', '담당자, 내보내기, 비밀번호 변경.') +
    `<h3>담당자</h3>
    <div class="card set">
      <ul class="people">${S.members.map((m) => `<li>${esc(m)}<button type="button" data-act="delMember" data-v="${esc(m)}" aria-label="${esc(m)} 삭제">×</button></li>`).join('')}</ul>
      <div class="inline"><input id="newMember" placeholder="이름 추가" maxlength="30"><button type="button" class="btn primary" data-act="addMember">추가</button></div>
    </div>
    <h3>내보내기</h3>
    <div class="card set">
      <a class="btn" href="/api/export/deals.csv">딜 목록 CSV</a>
      <a class="btn" href="/api/export/commits.csv">주간 약속·결과 CSV</a>
    </div>
    <h3>비밀번호 변경</h3>
    <div class="card set">
      <label>현재 비밀번호<input id="pinCur" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></label>
      <label>새 비밀번호 (숫자 6~12자리)<input id="pinNew" type="password" inputmode="numeric" maxlength="12" autocomplete="off"></label>
      <button type="button" class="btn primary" data-act="pin">변경</button>
    </div>
    <h3>세션</h3>
    <div class="card set"><button type="button" class="btn danger" data-act="logout">로그아웃</button></div>`;
}

/* ---------- 라우팅·이벤트 ---------- */
const VIEWS = { home: viewHome, plan: viewPlan, close: viewClose, deals: viewDeals, settings: viewSettings };
function route(keepScroll) {
  const tab = (location.hash.replace('#/', '') || 'home').split('/')[0];
  const name = VIEWS[tab] ? tab : 'home';
  const y = window.scrollY;
  $('#view').innerHTML = VIEWS[name]();
  $$('.tabs a').forEach((a) => (a.dataset.tab === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  window.scrollTo(0, keepScroll ? y : 0);
}
window.addEventListener('hashchange', () => route());

const ACT = {
  week: (b) => { S.week = addDays(S.week, 7 * Number(b.dataset.n)); route(true); },
  month: (b) => { S.month = addMonth(S.month, Number(b.dataset.n)); route(true); },
  mode: (b) => { S.closeMode = b.dataset.v; route(); },
  filter: (b) => { S.dealFilter = b.dataset.v; route(true); },
  mine: () => { if (!S.me) return openMe(); S.mine = !S.mine; route(true); },
  addDeal: () => openDeal(0),
  editDeal: (b) => openDeal(Number(b.dataset.id)),
  addCommit: () => openCommit(0),
  async delCommit(b) {
    if (!confirm('이 약속을 삭제할까요?')) return;
    const id = Number(b.dataset.id);
    await api(`/api/commits/${id}`, 'DELETE');
    S.commits = S.commits.filter((c) => c.id !== id);
    route(true);
  },
  async carry() {
    const r = await api('/api/commits/carry', 'POST', { week: S.week });
    S.commits = S.commits.filter((c) => c.week !== S.week).concat(r.commits);
    toast(`${r.added}건을 이번 주로 넘겼습니다.`);
    route(true);
  },
  async result(b) {
    const id = Number(b.dataset.id);
    const cur = S.commits.find((c) => c.id === id);
    const v = cur.result === b.dataset.v ? '' : b.dataset.v; // 다시 누르면 해제
    const row = await api(`/api/commits/${id}`, 'PATCH', { result: v, by: S.me });
    upsert(S.commits, row, (c) => c.id === id);
    route(true);
  },
  async note(b) {
    const box = b.closest('.card');
    const body = { type: b.dataset.type, period: b.dataset.period, by: S.me };
    $$('[data-note]', box).forEach((t) => (body[t.dataset.note] = t.value));
    const row = await api('/api/notes', 'PUT', body);
    upsert(S.notes, row, (n) => n.type === row.type && n.period === row.period);
    toast('메모를 저장했습니다.');
    route(true);
  },
  async target() {
    const row = await api('/api/targets', 'PUT', { month: S.month, contracts: $('#tgContracts').value || 0, revenue: $('#tgRevenue').value || 0 });
    upsert(S.targets, row, (t) => t.month === row.month);
    toast('월 목표를 저장했습니다.');
    route(true);
  },
  async addMember() {
    const name = $('#newMember').value.trim();
    if (!name) return;
    await api('/api/members', 'POST', { name });
    if (!S.members.includes(name)) S.members.push(name);
    route(true);
  },
  async delMember(b) {
    if (!confirm(`${b.dataset.v} 님을 담당자 목록에서 뺄까요? 기존 기록은 남습니다.`)) return;
    await api(`/api/members/${encodeURIComponent(b.dataset.v)}`, 'DELETE');
    S.members = S.members.filter((m) => m !== b.dataset.v);
    route(true);
  },
  async pin() {
    await api('/api/pin', 'POST', { current: $('#pinCur').value, next: $('#pinNew').value });
    toast('비밀번호를 바꿨습니다.');
    route();
  },
  async logout() {
    await api('/api/logout', 'POST', {});
    showLogin(false);
  },
};

$('#view').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || !ACT[b.dataset.act]) return;
  if (b.tagName === 'A') e.preventDefault();
  guard(ACT[b.dataset.act])(b);
});

// 입력값 저장 뒤 화면을 다시 그려도 다음 칸으로 옮겨 간 커서를 잃지 않게 한다.
function rerenderKeepingFocus() {
  const a = document.activeElement;
  const key = a && a.dataset && (a.dataset.kpi ? `[data-kpi="${a.dataset.kpi}"][data-member="${CSS.escape(a.dataset.member)}"]`
    : a.dataset.commit ? `[data-commit="${a.dataset.commit}"][data-id="${a.dataset.id}"]` : '');
  route(true);
  if (key) $(key)?.focus();
}

$('#view').addEventListener('change', guard(async (e) => {
  const el = e.target;
  if (el.dataset.kpi) {
    const row = await api('/api/kpi', 'PUT', { week: S.week, member: el.dataset.member, [el.dataset.kpi]: el.value || 0 });
    upsert(S.kpi, row, (k) => k.week === row.week && k.member === row.member);
    toast('저장했습니다.');
    rerenderKeepingFocus();
  } else if (el.dataset.commit) {
    const id = Number(el.dataset.id);
    const row = await api(`/api/commits/${id}`, 'PATCH', { [el.dataset.commit]: el.value });
    upsert(S.commits, row, (c) => c.id === id);
    toast('저장했습니다.');
    if (el.dataset.commit === 'reason') rerenderKeepingFocus();
  } else if (el.dataset.stage) {
    const id = Number(el.dataset.stage);
    const row = await api(`/api/deals/${id}`, 'PATCH', { stage: el.value, by: S.me });
    upsert(S.deals, row, (d) => d.id === id);
    toast(el.value === '계약' ? '계약으로 기록했습니다.' : '단계를 바꿨습니다.');
    route(true);
  }
}));

/* ---------- 시작 ---------- */
(async () => {
  try {
    const s = await api('/api/session');
    if (s.ok) await start();
    else showLogin(s.needsSetup);
  } catch (e) {
    showLogin(false);
    $('#loginMsg').textContent = e.message;
  }
})();
