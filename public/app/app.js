// maru 현장점검 — 현장직원용 앱
// 흐름: 진행 중인 회차 → 지점 → 장비 → 점검표 입력 + 사진첩 칸 연속 촬영 → 제출
// 입력과 사진은 먼저 휴대폰에 저장되고(offline.js) 신호가 있을 때 차례로 서버에 전송된다.
'use strict';

const root = document.getElementById('root');
const state = { me: null };
const STAMP_KEY = 'maru.stamp';
const ME_KEY = 'maru.me';
const stampOn = () => localStorage.getItem(STAMP_KEY) !== '0';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js').catch(() => {});

function render(...nodes) { root.replaceChildren(...nodes); window.scrollTo(0, 0); }
function go(hash) { location.hash = hash; }
window.addEventListener('hashchange', route);

async function boot() {
  try {
    state.me = await api('/api/me');
    localStorage.setItem(ME_KEY, JSON.stringify(state.me));
  } catch (e) {
    // 신호가 없으면 마지막 로그인 정보로 계속 (서버 세션은 30일 유지)
    state.me = e.status === undefined ? JSON.parse(localStorage.getItem(ME_KEY) || 'null') : null;
  }
  route();
}

function route() {
  if (!state.me) return loginView();
  const [, page, id] = location.hash.split('/');
  if (page === 'new') return newView();
  if (page === 'r' && id) return roundView(Number(id));
  if (page === 'i' && id) return detailView(/^\d+$/.test(id) ? Number(id) : decodeURIComponent(id));
  if (page === 'sync') return syncView();
  return homeView();
}

// 위쪽 막대: 신호 상태와 보낼 자료 수를 항상 보여 준다
function topBar(title, sub, left) {
  const net = h('button.net', { onclick: () => go('#/sync') });
  const off = Offline.on(({ pending, failed, online }) => {
    net.hidden = online && !pending && !failed;
    net.className = 'net' + (failed ? ' bad' : !online ? ' off' : '');
    net.textContent = failed ? `전송 실패 ${failed}` : !online ? (pending ? `신호 없음 · 대기 ${pending}` : '신호 없음') : `전송 중 ${pending}`;
  });
  window.addEventListener('hashchange', off, { once: true });
  return h('header.top', left, h('h1', title, sub ? h('span.sub', sub) : null), net);
}
const stBadge = (i) => (i.confirmed_at ? h('span.badge.confirmed', '확인완료')
  : h('span.badge.' + i.status, i.status === 'draft' ? '작성중' : '제출완료'));
const backBtn = (hash) => h('button', { onclick: () => go(hash) }, '‹');

// ───── 로그인 ─────
function loginView() {
  const err = h('div.error');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const fd = new FormData(form);
      try {
        state.me = await api('/api/login', { method: 'POST', body: { username: fd.get('username'), password: fd.get('password') } });
        localStorage.setItem(ME_KEY, JSON.stringify(state.me));
        route();
      } catch (ex) { err.textContent = ex.status === undefined ? '신호가 없어 로그인할 수 없습니다.' : ex.message; }
    },
  },
  h('label.field', h('span', '아이디'), h('input', { type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'off', required: true })),
  h('label.field', h('span', '비밀번호'), h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true })),
  err,
  h('button.btn.primary', { type: 'submit', style: { width: '100%', padding: '13px' } }, '로그인'));
  render(h('div.login-wrap', h('div.login-card',
    h('div.brand', 'MARU ', h('b', '현장점검')),
    h('h1', '현장 점검'),
    h('p', '점검표를 채우고 사진을 바로 찍어 올립니다.'),
    form)));
}

async function logout() {
  if (Offline.counts.pending && !confirm(`아직 보내지 못한 자료가 ${Offline.counts.pending}건 있습니다. 휴대폰에 남아 있다가 다시 로그인하면 전송됩니다. 로그아웃할까요?`)) return;
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  state.me = null;
  localStorage.removeItem(ME_KEY);
  go('#');
  route();
}

const cachedNote = (r) => (r && r.cached ? h('div.cached', `신호가 없어 ${new Date(r.at).toLocaleString('ko-KR')}에 받아 둔 자료를 보여 줍니다.`) : null);

// ───── 홈: 진행 중인 회차 + 내 점검 ─────
async function homeView() {
  const rounds = h('div');
  const list = h('div', h('div.empty', '불러오는 중…'));
  const note = h('div');
  render(
    topBar('maru 현장점검', `${state.me.name} · ${ROLE_NAMES[state.me.role]}`, h('button', { onclick: logout }, '로그아웃')),
    h('main', note, rounds, h('h2.sec', '내 점검'), list),
    h('button.btn.primary.fab', { onclick: () => go('#/new') }, '+ 회차 없이 점검 시작'),
  );
  try {
    const [rs, rows] = await Promise.all([Offline.get('/api/rounds'), Offline.get('/api/inspections?limit=50')]);
    note.replaceChildren(cachedNote(rs) || '');
    if (rs.data.length) {
      rounds.replaceChildren(h('h2.sec', '진행 중인 점검 회차'), ...rs.data.map((r) => h('button.card.round-card', { onclick: () => go(`#/r/${r.id}`) },
        h('div.row1', h('span.site', r.name), h('span.badge.draft', r.kind === 'emergency' ? '긴급보수' : '정기점검')),
        h('div.meta', [r.client, r.project_name].filter(Boolean).join(' · ')))));
    }
    const all = [...await localDrafts(), ...rows.data];
    if (!all.length) { list.replaceChildren(h('div.empty', '아직 점검이 없습니다.', h('br'), rs.data.length ? '위의 회차를 눌러 시작하세요.' : '아래 버튼으로 시작하세요.')); return; }
    list.replaceChildren(...all.map(inspCard));
  } catch (e) {
    list.replaceChildren(h('div.empty', e.message));
    if (e.status === 401) { state.me = null; route(); }
  }
}

// 신호 없이 시작해서 아직 서버에서 받아 오지 못한 점검
async function localDrafts() {
  const rows = await Offline.idb.all('cache');
  return rows.filter((c) => c.key.startsWith('insp:t-')).map((c) => ({ ...c.data, item_count: c.data.items.length, local: true }));
}

function inspCard(r) {
  const pct = r.item_count ? Math.round(((r.done_count || 0) / r.item_count) * 100) : 0;
  return h('button.card.insp-card', { onclick: () => go(`#/i/${r.id}`) },
    h('div.row1', h('span.site', [r.site_name, r.equipment_name].filter(Boolean).join(' · ')),
      r.local ? h('span.badge.draft', '휴대폰에 저장됨') : stBadge(r)),
    h('div.meta', `${r.inspect_date} · ${r.template_name}`),
    r.local ? null : h('div.meta', `사진 ${r.photo_count}장`, r.bad_count ? h('span.badge.bad', { style: { marginLeft: '6px' } }, `불량 ${r.bad_count}`) : null),
    r.local ? null : h('div.progress', h('i', { style: { width: pct + '%' } })));
}

// ───── 회차: 지점 > 장비 ─────
async function roundView(id) {
  const main = h('main', h('div.empty', '불러오는 중…'));
  render(topBar('점검 회차', null, backBtn('#')), main);
  let res;
  try { res = await Offline.get(`/api/rounds/${id}/board`); } catch (e) { main.replaceChildren(h('div.empty', e.message)); return; }
  const { round, summary, sites } = res.data;
  if (!res.cached) prefetchRound(res.data);
  const locals = (await localDrafts()).filter((d) => d.round_id === round.id);

  const box = h('div');
  const q = h('input', { type: 'search', placeholder: '지점·장비 찾기', style: { marginBottom: '12px' }, oninput: () => {
    const t = q.value.trim();
    [...box.children].forEach((el) => { el.hidden = !!t && !el.dataset.text.includes(t); });
  } });

  const status = (e) => {
    if (locals.some((d) => d.equipment_id === e.id)) return h('span.badge.draft', '휴대폰에 저장됨');
    const mine = e.inspections.find((i) => i.inspector_id === state.me.id) || e.inspections[0];
    if (!mine) return h('span.badge', '미착수');
    return stBadge(mine);
  };
  const openEquipment = async (site, eq) => {
    const local = locals.find((d) => d.equipment_id === eq.id);
    if (local) return go(`#/i/${local.id}`);
    const mine = eq.inspections.find((i) => i.inspector_id === state.me.id);
    if (mine) return go(`#/i/${mine.id}`);
    if (eq.inspections.length && !confirm(`${eq.inspections[0].inspector_name}님이 이미 이 장비 점검을 시작했습니다. 따로 하나 더 만들까요?`)) return;
    if (!eq.template_id) { toast('이 장비에 점검 양식이 지정되지 않았습니다. 사무실에 요청하세요.', 'err'); return; }
    try {
      const tmp = await startInspection({ site, equipment: eq, round, templateId: eq.template_id, resultStyle: round.result_style,
        body: { equipment_id: eq.id, round_id: round.id } });
      go(`#/i/${tmp}`);
    } catch (e) { toast(e.message, 'err'); }
  };

  box.replaceChildren(...sites.map((s) => h('div.card.site-card', { 'data-text': [s.name, s.code, ...s.equipment.map((e) => e.name)].join(' ') },
    h('div.row1', h('span.site', s.name), s.code ? h('span.muted', s.code) : null),
    s.address ? h('div.meta', s.address) : null,
    s.equipment.length ? h('div.eq-list', s.equipment.map((e) => h('button.eq', { onclick: () => openEquipment(s, e) },
      h('span.eq-name', e.name, e.location ? h('small', ` · ${e.location}`) : null), status(e))))
      : h('div.meta', '등록된 장비가 없습니다.'))));

  const pct = summary.equipment ? Math.round((summary.done / summary.equipment) * 100) : 0;
  render(
    topBar(round.name, round.project_name, backBtn('#')),
    h('main', cachedNote(res),
      h('div.card.sum',
        h('div.sum-row', h('div', h('b', summary.done), ' 제출'), h('div', h('b', summary.draft), ' 작성중'), h('div', h('b', summary.todo), ' 미착수')),
        h('div.progress', h('i', { style: { width: pct + '%' } })),
        res.cached ? null : h('div.meta', { style: { marginTop: '8px' } }, '이 회차의 양식과 내 점검을 휴대폰에 받아 두었습니다. 신호가 없어도 점검할 수 있습니다.')),
      q, box));
}

// 신호 있을 때 회차를 열면: 양식과 내 점검을 받아 둔다 (산속·저수지 대비)
async function prefetchRound(board) {
  try {
    await Offline.get('/api/templates');
    const mine = board.sites.flatMap((s) => [...s.inspections, ...s.equipment.flatMap((e) => e.inspections)]).filter((i) => i.inspector_id === state.me.id);
    for (const i of mine) await Offline.get(`/api/inspections/${i.id}`).catch(() => {});
  } catch { /* 다음에 다시 */ }
}

// 점검 시작: 휴대폰에 임시 점검을 만들고, 서버에 만드는 일은 보낼 자료로 넣는다
async function startInspection({ site, equipment, round, templateId, resultStyle, body, date, memo }) {
  const tpls = (await Offline.get('/api/templates')).data;
  const tpl = tpls.find((t) => t.id === Number(templateId));
  if (!tpl) throw new Error('양식을 휴대폰에 받아 두지 못했습니다. 신호가 있는 곳에서 회차를 한 번 열어 주세요.');
  const tmp = `t-${Offline.uid()}`;
  const snap = {
    id: tmp, tmp: true, status: 'draft', can_edit: true, result_style: resultStyle || 'ox',
    site_id: site.id, site_name: site.name,
    equipment_id: equipment ? equipment.id : null, equipment_name: equipment ? equipment.name : null, equipment_location: equipment ? equipment.location : '',
    round_id: round ? round.id : null, round_name: round ? round.name : null,
    template_name: tpl.name, layout: tpl.layout, inspect_date: date || todayStr(), memo: memo || '', inspector_name: state.me.name,
    items: tpl.items.map((it, i) => ({ sort: i + 1, group_name: it.group_name, name: it.name, result_type: it.result_type, unit: it.unit, min: it.min, max: it.max, result: '', value: '', note: '', photos: [] })),
    slots: tpl.slots.map((s, i) => ({ sort: i + 1, caption: s.caption, photos: [] })),
  };
  await Offline.putCache(`insp:${tmp}`, snap);
  await Offline.enqueue({ type: 'create', insp: tmp, body: { ...body, template_id: tpl.id, inspect_date: snap.inspect_date, memo: snap.memo } });
  return tmp;
}

// ───── 회차 없이 점검 시작 ─────
async function newView() {
  const main = h('main', h('div.empty', '불러오는 중…'));
  render(topBar('새 점검', null, backBtn('#')), main);
  let sites, tpls;
  try { [sites, tpls] = (await Promise.all([Offline.get('/api/sites'), Offline.get('/api/templates')])).map((r) => r.data); } catch (e) { main.replaceChildren(h('div.empty', e.message)); return; }
  if (!sites.length) { main.replaceChildren(h('div.empty', '등록된 현장이 없습니다. 사무실에 현장 등록을 요청하세요.')); return; }
  const err = h('div.error');
  const preview = h('div.muted', { style: { fontSize: '13px', marginTop: '-6px', marginBottom: '14px' } });
  const tplSel = h('select', { name: 'template_id', required: true, onchange: () => showItems() }, tpls.map((t) => h('option', { value: t.id }, t.name)));
  const showItems = () => {
    const t = tpls.find((x) => String(x.id) === tplSel.value);
    preview.textContent = t ? `점검 항목 ${t.items.length}개 · 사진첩 ${t.slots.length}칸` : '';
  };
  const form = h('form.card', {
    onsubmit: async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(form));
      const site = sites.find((s) => String(s.id) === v.site_id);
      try {
        const tmp = await startInspection({ site, templateId: v.template_id, resultStyle: site.result_style, date: v.inspect_date, memo: v.memo,
          body: { site_id: site.id } });
        go(`#/i/${tmp}`);
      } catch (ex) { err.textContent = ex.message; }
    },
  },
  h('label.field', h('span', '현장'), h('select', { name: 'site_id', required: true },
    h('option', { value: '' }, '현장을 선택하세요'), sites.map((s) => h('option', { value: s.id }, s.project_name ? `${s.name} (${s.project_name})` : s.name)))),
  h('label.field', h('span', '점검 양식'), tplSel),
  preview,
  h('label.field', h('span', '점검일'), h('input', { type: 'date', name: 'inspect_date', value: todayStr(), required: true })),
  h('label.field', h('span', '비고 (선택)'), h('textarea', { name: 'memo', rows: 2 })),
  err,
  h('button.btn.primary', { type: 'submit', style: { width: '100%', padding: '14px' } }, '점검 시작'));
  main.replaceChildren(form);
  showItems();
}

// ───── 점검 불러오기: 서버(또는 받아 둔 것) + 아직 안 보낸 자료를 덮어쓴다 ─────
async function loadInspection(key) {
  let insp; let cached = null;
  if (Offline.isTmp(key)) {
    const real = await Offline.realId(key);
    if (real) {
      try { await Offline.get(`/api/inspections/${real}`); location.replace(`#/i/${real}`); return null; } catch { /* 임시 점검으로 계속 */ }
    }
    insp = await Offline.getCache(`insp:${key}`);
    if (!insp) throw new Error('휴대폰에 이 점검이 없습니다.');
  } else {
    const r = await Offline.get(`/api/inspections/${key}`);
    insp = r.data; cached = r;
  }
  // 이 점검에 걸린 보낼 자료 (임시 번호로 쌓인 것 포함)
  const ids = await Offline.idb.all('ids');
  const aliases = new Set([String(key), ...ids.filter((m) => String(m.real) === String(key) || m.tmp === key).flatMap((m) => [m.tmp, String(m.real)])]);
  const ops = (await Offline.idb.all('ops')).filter((o) => aliases.has(String(o.insp))).sort((a, b) => a.seq - b.seq);
  const bySort = (list, sort) => list.find((x) => x.sort === sort);
  for (const op of ops) {
    if (op.type === 'insp') Object.assign(insp, op.body);
    else if (op.type === 'item') { const it = bySort(insp.items, op.sort); if (it) Object.assign(it, op.body); }
    else if (op.type === 'slot') { const s = bySort(insp.slots, op.sort); if (s) Object.assign(s, op.body); }
    else if (op.type === 'slotPhoto') { const s = bySort(insp.slots, op.sort); if (s) s.photos = [{ local: op.blob, seq: op.seq, error: op.error }]; }
    else if (op.type === 'itemPhoto') { const it = bySort(insp.items, op.sort); if (it) it.photos.push({ local: op.blob, seq: op.seq, error: op.error }); }
    else if (op.type === 'deletePhoto') {
      for (const x of [...insp.items, ...insp.slots]) x.photos = x.photos.filter((p) => p.id !== op.photoId);
    } else if (op.type === 'deleteInsp') insp.deleted = true;
  }
  if ((insp.status === 'submitted' && !['office', 'admin'].includes(state.me.role)) || insp.confirmed_at) insp.can_edit = false;
  insp.cachedInfo = cached;
  return insp;
}

// ───── 점검 화면: 점검표 + 사진첩 ─────
async function detailView(key) {
  const main = h('main', h('div.empty', '불러오는 중…'));
  render(topBar('점검', null, backBtn('#')), main);
  let insp;
  try { insp = await loadInspection(key); } catch (e) { main.replaceChildren(h('div.empty', e.message)); return; }
  if (!insp) return;
  if (insp.deleted) { main.replaceChildren(h('div.empty', '삭제한 점검입니다.')); return; }
  const editable = insp.can_edit;
  const labels = insp.result_style === 'normal' ? { 양호: '정상', 불량: '이상' } : { 양호: '양호', 불량: '불량' };
  const backHash = insp.round_id ? `#/r/${insp.round_id}` : '#';
  const title = insp.equipment_name ? `${insp.site_name} · ${insp.equipment_name}` : insp.site_name;
  const enqueue = (op) => Offline.enqueue({ insp: key, ...op });
  const ctx = { insp, editable, labels, enqueue, stampFor: (caption) => (stampOn() ? [nowStamp(), title, caption] : null) };

  const stampChk = h('input', { type: 'checkbox', checked: stampOn(), onchange: (e) => localStorage.setItem(STAMP_KEY, e.target.checked ? '1' : '0') });
  const stateBadge = h('div', insp.tmp ? h('span.badge.draft', '휴대폰에 저장됨') : stBadge(insp));
  if (insp.tmp) {
    window.addEventListener('hashchange', Offline.on(async ({ pending, failed }) => {
      if (!pending && !failed && (await Offline.realId(key))) stateBadge.replaceChildren(stBadge(insp));
    }), { once: true });
  }
  const info = h('div.card.info-card',
    h('div.grid',
      h('div', h('div.k', '점검일'), editable
        ? h('input.date-in', { type: 'date', value: insp.inspect_date, onchange: (e) => {
          const v = e.target.value;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { e.target.value = insp.inspect_date; return; }
          if (v === insp.inspect_date) return;
          insp.inspect_date = v; enqueue({ type: 'insp', body: { inspect_date: v } }); toast('점검일을 바꿨습니다.');
        } })
        : insp.inspect_date),
      h('div', h('div.k', '상태'), stateBadge),
      h('div', { style: { gridColumn: '1 / -1' } }, h('div.k', '양식'), insp.template_name)),
    editable ? h('label.toggle', stampChk, '사진에 촬영일시·지점명 표시') : null);

  // 점검표: 그룹마다 묶고, 선택형 항목이 여럿이면 그룹 단위 "모두 양호"
  const checklist = h('div');
  const groups = [];
  for (const it of insp.items) {
    const g = groups.find((x) => x.name === (it.group_name || ''));
    if (g) g.items.push(it); else groups.push({ name: it.group_name || '', items: [it] });
  }
  let no = 0;
  for (const g of groups) {
    const cards = g.items.map((it) => itemCard(ctx, it, ++no));
    const okCount = g.items.filter((it) => (it.result_type || 'ok_bad') === 'ok_bad').length;
    checklist.append(h('div.group',
      g.name || okCount > 1 ? h('div.group-head', h('span', g.name || '점검 항목'),
        editable && okCount > 1 ? h('button.btn.small', { onclick: () => cards.forEach((c) => c.setOk && c.setOk()) }, `모두 ${labels.양호}`) : null) : null,
      cards));
  }

  const album = insp.slots.length ? albumSection(ctx) : null;
  const lockedMsg = !editable ? h('div.locked', insp.confirmed_at ? '사무실에서 확인완료한 점검입니다.' : '제출된 점검입니다. 수정이 필요하면 사무실에 요청하세요.') : null;
  const memo = h('textarea', { rows: 3, value: insp.memo, readOnly: !editable, placeholder: '점검 전체 특이사항',
    onblur: (e) => { if (e.target.value !== insp.memo) { insp.memo = e.target.value; enqueue({ type: 'insp', body: { memo: insp.memo } }); } } });

  const submitBtn = editable && insp.status === 'draft' ? h('button.btn.primary.fab', {
    onclick: async () => {
      const blank = insp.items.filter((it) => {
        const t = it.result_type || 'ok_bad';
        return t === 'ok_bad' ? !it.result : t !== 'text' && !it.value;
      }).length;
      const emptySlots = insp.slots.filter((s) => !s.photos.length).length;
      const warn = [blank && `안 채운 항목 ${blank}개`, emptySlots && `사진이 없는 칸 ${emptySlots}개`].filter(Boolean).join(', ');
      const tail = Offline.online ? '' : '\n\n신호가 없어 지금은 휴대폰에 저장되고, 신호가 잡히면 사진과 함께 차례로 전송됩니다.';
      if (!confirm((warn ? `${warn}가 있습니다. 그래도 제출할까요?` : '점검을 제출할까요? 제출 후에는 사무실에서만 고칠 수 있습니다.') + tail)) return;
      await enqueue({ type: 'insp', body: { status: 'submitted' } });
      toast(Offline.online ? '제출했습니다.' : '제출을 휴대폰에 저장했습니다. 신호가 잡히면 전송됩니다.');
      go(backHash);
    },
  }, '점검 제출') : null;

  const delBtn = editable && insp.status === 'draft' ? h('button.btn.danger.ghost', {
    style: { width: '100%' },
    onclick: async () => {
      if (!confirm('이 점검과 사진을 모두 삭제할까요?')) return;
      if (insp.tmp && !(await Offline.realId(key))) await Offline.dropInsp(key);
      else await enqueue({ type: 'deleteInsp' });
      go(backHash);
    },
  }, '점검 삭제') : null;

  root.replaceChildren(
    topBar(title, insp.round_name || insp.inspect_date, backBtn(backHash)),
    h('main', cachedNote(insp.cachedInfo), lockedMsg, info,
      insp.items.length ? h('h2.sec', '점검표') : null, checklist,
      album,
      h('h2.sec', '특이사항'), h('div.card', memo),
      delBtn),
    submitBtn || '');
}

function itemCard(ctx, it, no) {
  const { editable, labels, enqueue, stampFor } = ctx;
  const type = it.result_type || 'ok_bad';
  const card = h('div.card.item');
  const saveItem = (body) => { Object.assign(it, body); enqueue({ type: 'item', sort: it.sort, body }); };
  const markDone = () => card.classList.toggle('done', !!(type === 'ok_bad' ? it.result : it.value));

  // 조치사항·비고 (불량을 고르면 열림)
  const note = h('textarea.note', { rows: 1, value: it.note, readOnly: !editable, placeholder: '조치사항 / 비고',
    onblur: (e) => { if (e.target.value !== it.note) saveItem({ note: e.target.value }); } });
  const noteBox = h('div', { hidden: !it.note && it.result !== '불량' }, note);

  let input;
  if (type === 'ok_bad' || type === 'yes_no') {
    const opts = type === 'ok_bad' ? [['양호', labels.양호], ['불량', labels.불량], ['해당없음', '해당없음']] : [['예', '예'], ['아니오', '아니오']];
    const field = type === 'ok_bad' ? 'result' : 'value';
    const set = (v) => {
      btns.forEach((b) => b.classList.toggle('on', b.dataset.v === v));
      saveItem({ [field]: v });
      markDone();
      if (v === '불량') { noteBox.hidden = false; note.focus(); }
    };
    const btns = opts.map(([v, text]) => h('button', {
      'data-v': v, class: it[field] === v ? 'on' : '', disabled: !editable,
      onclick: () => set(it[field] === v ? '' : v),
    }, text));
    if (type === 'ok_bad') card.setOk = () => { if (!it.result) set('양호'); };
    input = h('div.results' + (type === 'yes_no' ? '.two' : ''), btns);
  } else if (type === 'number') {
    const range = it.min != null || it.max != null ? `${it.min ?? ''}~${it.max ?? ''}${it.unit || ''}` : '';
    const hint = h('div.hint');
    const el = h('input.num', { type: 'text', inputMode: 'decimal', value: it.value, readOnly: !editable, placeholder: '값 입력',
      oninput: (e) => check(e.target.value),
      onblur: (e) => {
        const v = e.target.value.trim().replace(',', '.');
        if (v !== '' && !Number.isFinite(Number(v))) { toast('숫자를 입력하세요.', 'err'); return; }
        if (v !== it.value) { saveItem({ value: v }); markDone(); }
      } });
    const check = (v) => {
      const out = v !== '' && ((it.min != null && Number(v) < it.min) || (it.max != null && Number(v) > it.max));
      el.classList.toggle('warn', out);
      hint.textContent = out ? `정상 범위(${range})를 벗어났습니다` : (range ? `정상 ${range}` : '');
    };
    check(it.value);
    input = h('div', h('div.num-row', el, it.unit ? h('span.unit', it.unit) : null), hint);
  } else if (type === 'date') {
    input = h('input', { type: 'date', value: /^\d{4}-\d{2}-\d{2}$/.test(it.value) ? it.value : '', readOnly: !editable,
      onchange: (e) => { saveItem({ value: e.target.value }); markDone(); } });
  } else {
    input = h('textarea.note', { rows: 2, value: it.value, readOnly: !editable, placeholder: '내용 입력',
      onblur: (e) => { if (e.target.value !== it.value) { saveItem({ value: e.target.value }); markDone(); } } });
  }

  // 항목 사진 (선택)
  const thumbs = h('div.thumbs');
  const paintThumbs = () => thumbs.replaceChildren(...it.photos.map((p) => photoThumb(p, editable, it.name, async () => {
    await removePhoto(p, enqueue);
    it.photos = it.photos.filter((x) => x !== p);
    paintThumbs();
  })));
  paintThumbs();
  window.addEventListener('hashchange', Offline.on(() => { if (markSent(it.photos)) paintThumbs(); }), { once: true });
  const shootItem = async () => {
    for (const f of await Camera.nativeShot()) {
      const blob = await resizeImage(f, { stamp: stampFor(it.name) });
      const op = await enqueue({ type: 'itemPhoto', sort: it.sort, blob, fields: { taken_at: Camera.localIso() } });
      it.photos.push({ local: blob, seq: op.seq });
      paintThumbs();
    }
  };

  const tools = editable ? h('div.item-tools',
    h('button.link', { onclick: () => { noteBox.hidden = !noteBox.hidden; if (!noteBox.hidden) note.focus(); } }, '비고'),
    h('button.link', { onclick: shootItem }, '📷 항목 사진')) : null;

  card.append(
    h('div.item-head', h('span.item-no', no), h('span.item-name', it.name)),
    h('div.item-body', input, noteBox, thumbs, tools));
  markDone();
  return card;
}

// 사진 지우기: 서버에 올라간 사진은 서버에서, 아직이면 보낼 목록에서
const removePhoto = (p, enqueue) => {
  const id = p.id || Offline.sentPhoto(p.seq);
  return id ? enqueue({ type: 'deletePhoto', photoId: id }) : Offline.dropOp(p.seq);
};
// 방금 보낸 사진을 찾아 표시한다. 바뀐 것이 있으면 true
const markSent = (photos) => photos.filter((p) => p.seq && !p.sent && Offline.sentPhoto(p.seq) && (p.sent = true)).length > 0;

const photoSrc = (p) => (p.local ? (p.url || (p.url = URL.createObjectURL(p.local))) : `/api/photos/${p.id}/file?v=${encodeURIComponent(p.edited_at || '')}`);

function photoThumb(photo, editable, alt, onDelete) {
  const src = photoSrc(photo);
  return h('div.thumb' + (photo.local && !photo.sent ? (photo.error ? '.failed' : '.uploading') : ''),
    h('img', { src, loading: 'lazy', alt, onclick: () => viewer(src) }),
    editable ? h('button.del', {
      title: '삭제',
      onclick: (e) => { e.stopPropagation(); if (confirm('이 사진을 삭제할까요?')) onDelete(); },
    }, '×') : null);
}

// 사진첩: 칸마다 한 장. 빈 칸을 누르면 그 칸부터 연속 촬영, 찍힌 칸을 누르면 메뉴
function albumSection(ctx) {
  const { insp, editable, enqueue, stampFor } = ctx;
  const grid = h('div.album');
  const slots = insp.slots.map((s) => ({ ...s, filled: s.photos.length > 0 }));
  const tiles = new Map();

  const paintTile = (s) => {
    const tile = tiles.get(s.sort);
    const photo = s.photos[s.photos.length - 1];
    const src = photo ? photoSrc(photo) : null;
    const waiting = photo && photo.local && !photo.sent;
    tile.className = 'slot' + (src ? ' filled' : '') + (waiting ? (photo.error ? ' failed' : ' uploading') : '');
    tile.replaceChildren(
      h('div.slot-img', src ? h('img', { src, loading: 'lazy', alt: s.caption }) : h('span.slot-plus', editable ? '📷' : '사진 없음')),
      h('div.slot-cap', s.caption));
  };

  const startCamera = (startIndex) => Camera.openSequence({
    title: [insp.site_name, insp.equipment_name].filter(Boolean).join(' · '),
    slots,
    startIndex,
    stampLines: (s) => stampFor(s.caption),
    onShot: (s, blob, meta) => putPhoto(s, blob, meta),
  });

  // 칸에는 한 장만: 같은 칸의 아직 안 보낸 사진은 버리고, 서버 사진은 새 사진으로 바꾼다(replace)
  const putPhoto = async (s, blob, meta) => {
    for (const p of s.photos) if (p.seq && !Offline.sentPhoto(p.seq)) await Offline.dropOp(p.seq);
    const op = await enqueue({ type: 'slotPhoto', sort: s.sort, blob, fields: { taken_at: meta.taken_at, lat: meta.lat, lng: meta.lng } });
    s.photos = [{ local: blob, seq: op.seq }];
    s.filled = true;
    paintTile(s);
  };
  // 전송이 끝난 칸은 "전송 중" 표시를 지운다
  const off = Offline.on(() => { for (const s of slots) if (tiles.has(s.sort) && markSent(s.photos)) paintTile(s); });
  window.addEventListener('hashchange', off, { once: true });

  const menu = (s, i) => {
    const photo = s.photos[s.photos.length - 1];
    const src = photo ? photoSrc(photo) : null;
    const sheet = h('div.sheet-back', { onclick: (e) => { if (e.target === sheet) sheet.remove(); } },
      h('div.sheet',
        h('div.sheet-title', s.caption),
        src ? h('img.sheet-img', { src, alt: '' }) : null,
        editable ? [
          h('button.btn.sky', { onclick: () => { sheet.remove(); startCamera(i); } }, src ? '다시 찍기' : '이 칸부터 연속 촬영'),
          h('button.btn', { onclick: async () => {
            sheet.remove();
            const files = await Camera.nativeShot(true);
            if (files[0]) putPhoto(s, await resizeImage(files[0], { stamp: stampFor(s.caption) }), { taken_at: Camera.localIso() });
          } }, '앨범에서 고르기'),
          h('button.btn', { onclick: () => {
            const cap = prompt('칸 이름 (엑셀 캡션)', s.caption);
            if (!cap || cap === s.caption) return;
            s.caption = cap;
            enqueue({ type: 'slot', sort: s.sort, body: { caption: cap } });
            paintTile(s); sheet.remove();
          } }, '칸 이름 바꾸기'),
          photo ? h('button.btn.danger.ghost', { onclick: async () => {
            if (!confirm('이 칸의 사진을 지울까요?')) return;
            for (const p of s.photos) await removePhoto(p, enqueue);
            s.photos = []; s.filled = false; s.thumb = null; paintTile(s); sheet.remove();
          } }, '사진 지우기') : null,
        ] : null,
        h('button.btn.ghost', { onclick: () => sheet.remove() }, '닫기')));
    document.body.append(sheet);
  };

  slots.forEach((s, i) => {
    const tile = h('button.slot', { onclick: () => { if (editable && !s.filled) startCamera(i); else menu(s, i); } });
    tiles.set(s.sort, tile);
    paintTile(s);
    grid.append(tile);
  });
  const firstEmpty = () => Math.max(0, slots.findIndex((s) => !s.filled));
  return h('div',
    h('div.sec-row', h('h2.sec', `사진첩 (${slots.length}칸)`),
      editable ? h('button.btn.sky.small', { onclick: () => startCamera(firstEmpty()) }, '📷 연속 촬영') : null),
    grid);
}

// ───── 보낼 자료 현황 ─────
async function syncView() {
  const main = h('main');
  render(topBar('전송 현황', null, backBtn('#')), main);
  const names = { create: '점검 만들기', item: '점검 항목', insp: '점검 정보', slot: '칸 이름', slotPhoto: '사진첩 사진', itemPhoto: '항목 사진', deletePhoto: '사진 지우기', deleteInsp: '점검 지우기' };
  const paint = async () => {
    const ops = await Offline.idb.all('ops');
    const failed = ops.filter((o) => o.error);
    main.replaceChildren(
      h('div.card',
        h('p', Offline.online ? '서버와 연결되어 있습니다.' : '신호가 없습니다. 신호가 잡히면 자동으로 보냅니다.'),
        h('p', `보낼 자료 ${ops.length - failed.length}건 · 실패 ${failed.length}건`),
        h('button.btn.primary', { style: { width: '100%' }, onclick: () => Offline.retryFailed() }, '지금 다시 보내기')),
      failed.length ? h('h2.sec', '서버가 받지 않은 자료') : null,
      failed.map((o) => h('div.card',
        h('div', h('b', names[o.type] || o.type), ` · ${new Date(o.at).toLocaleString('ko-KR')}`),
        h('div.meta', o.error),
        h('button.btn.danger.ghost', { onclick: async () => { if (confirm('이 자료를 버릴까요? 되돌릴 수 없습니다.')) await Offline.dropOp(o.seq); } }, '버리기'))));
  };
  const off = Offline.on(() => paint());
  window.addEventListener('hashchange', off, { once: true });
}

function viewer(src) {
  const v = h('div.viewer', { onclick: () => v.remove() }, h('img', { src, alt: '' }), h('button', '닫기'));
  document.body.append(v);
}

boot();
