// maru 현장점검 — 내부직원용 관리 웹
'use strict';

const root = document.getElementById('root');
const state = { me: null, sites: [], users: [] };
const isAdmin = () => state.me && state.me.role === 'admin';

window.addEventListener('hashchange', route);

async function boot() {
  try { state.me = await api('/api/me'); } catch { state.me = null; }
  route();
}

function route() {
  if (!state.me) return loginView();
  if (state.me.role === 'field') return fieldOnlyView();
  const [, page, id] = location.hash.split('/');
  const pages = { projects: projectsView, sites: sitesView, templates: templatesView, users: usersView };
  if (page === 'i' && id) return shell('list', (c) => detailView(c, Number(id)));
  if (page === 'p' && id) return shell('projects', (c) => projectView(c, Number(id)));
  if (page === 'r' && id) return shell('projects', (c) => roundView(c, Number(id)));
  if (page === 'list') return shell('list', listView);
  if (pages[page]) return shell(page, pages[page]);
  return shell('home', dashboardView);
}

function shell(active, fill) {
  const nav = [
    ['home', '#/', '대시보드'],
    ['list', '#/list', '점검 목록'],
    ['projects', '#/projects', '사업·회차'],
    ['sites', '#/sites', '현장 관리'],
    ['templates', '#/templates', '점검 양식'],
    isAdmin() ? ['users', '#/users', '직원 계정'] : null,
  ].filter(Boolean);
  const content = h('section.content');
  root.replaceChildren(h('div.shell',
    h('nav.side',
      h('div.brand', 'MARU ', h('b', '현장점검'), h('small', '내부직원 관리 화면')),
      nav.map(([k, href, label]) => h('a', { href, class: k === active ? 'on' : '' }, label)),
      h('div.me', `${state.me.name} · ${ROLE_NAMES[state.me.role]}`, h('br'),
        h('button', { onclick: changePassword }, '비밀번호 변경'), ' ',
        h('button', { onclick: logout }, '로그아웃'))),
    content));
  Promise.resolve(fill(content)).catch((e) => {
    if (e.status === 401) { state.me = null; route(); return; }
    content.replaceChildren(h('p.error', e.message));
  });
}

// ───── 로그인 ─────
function loginView() {
  const err = h('div.error');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      try {
        state.me = await api('/api/login', { method: 'POST', body: Object.fromEntries(fd) });
        route();
      } catch (ex) { err.textContent = ex.message; }
    },
  },
  h('label.field', h('span', '아이디'), h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true })),
  h('label.field', h('span', '비밀번호'), h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true })),
  err,
  h('button.btn.primary', { type: 'submit', style: { width: '100%', padding: '12px' } }, '로그인'));
  root.replaceChildren(h('div.login-wrap', h('div.login-card',
    h('div.brand', 'MARU ', h('b', '현장점검')),
    h('h1', '관리 화면'),
    h('p', '점검 사진 확인 · 수정 · 엑셀 사진대지 저장'),
    form)));
}

function fieldOnlyView() {
  root.replaceChildren(h('div.login-wrap', h('div.login-card',
    h('h1', '현장직원 계정입니다'),
    h('p', '현장직원은 휴대폰 앱에서 사진을 등록합니다.'),
    h('a.btn.primary', { href: '/app/', style: { width: '100%', textDecoration: 'none' } }, '현장 앱으로 이동'),
    h('button.btn.ghost', { style: { width: '100%', marginTop: '8px' }, onclick: logout }, '로그아웃'))));
}

async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  state.me = null;
  location.hash = '';
  route();
}

// ───── 공통: 모달 ─────
function modal(title, body, actions) {
  const back = h('div.modal-back', { onclick: (e) => { if (e.target === back) back.remove(); } },
    h('div.modal', h('h3', title), body, h('div.acts', actions)));
  document.body.append(back);
  return back;
}
function formModal(title, fields, onSubmit) {
  const err = h('div.error');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      try { await onSubmit(Object.fromEntries(new FormData(form))); m.remove(); } catch (ex) { err.textContent = ex.message; }
    },
  }, fields, err);
  const m = modal(title, form, [
    h('button.btn', { onclick: () => m.remove() }, '취소'),
    h('button.btn.primary', { onclick: () => form.requestSubmit() }, '저장'),
  ]);
  setTimeout(() => { const f = form.querySelector('input,select,textarea'); f && f.focus(); }, 30);
}

function changePassword() {
  formModal('비밀번호 변경', [
    h('label.field', h('span', '현재 비밀번호'), h('input', { type: 'password', name: 'current', required: true })),
    h('label.field', h('span', '새 비밀번호 (6자 이상)'), h('input', { type: 'password', name: 'next', required: true, minLength: 6 })),
  ], async (v) => { await api('/api/me/password', { method: 'PUT', body: v }); toast('비밀번호를 바꿨습니다.'); });
}

async function downloadExcel(ids) {
  return downloadFile(`/api/export.xlsx?ids=${ids.join(',')}`, '사진대지.xlsx', '엑셀 사진대지를 만드는 중…');
}
async function downloadFile(url0, fallback, busy) {
  if (busy) toast(busy);
  const res = await fetch(url0, { credentials: 'same-origin' });
  if (!res.ok) {
    let msg = '엑셀 저장 실패';
    try { msg = (await res.json()).error || msg; } catch { /* 무시 */ }
    toast(msg, 'err');
    return;
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/);
  const name = m ? decodeURIComponent(m[1]) : fallback;
  const url = URL.createObjectURL(await res.blob());
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// 상태 표시: 작성중 → 제출 → 확인완료
function statusBadge(i, long) {
  if (i.confirmed_at) return h('span.badge.confirmed', long ? `확인완료 · ${i.confirmed_at}` : '확인완료');
  if (i.status === 'draft') return h('span.badge.draft', '작성중');
  return h('span.badge.submitted', long && i.submitted_at ? `제출 · ${i.submitted_at}` : '제출');
}

// ───── 점검 목록 ─────
const listFilter = { from: '', to: '', site_id: '', inspector_id: '', status: '', q: '' };

async function listView(c) {
  const [sites, users] = await Promise.all([api('/api/sites?all=1'), isAdmin() ? api('/api/users') : Promise.resolve([])]);
  state.sites = sites;
  const selected = new Set();
  const bar = h('div.bar.hidden');
  const tbody = h('tbody');
  const allChk = h('input', { type: 'checkbox', onchange: (e) => { tbody.querySelectorAll('input[type=checkbox]').forEach((x) => { x.checked = e.target.checked; x.dispatchEvent(new Event('change')); }); } });

  const updateBar = () => {
    bar.classList.toggle('hidden', selected.size === 0);
    bar.replaceChildren(
      h('strong', `${selected.size}건 선택`),
      h('button.btn.small.primary', { onclick: () => downloadExcel([...selected]) }, '선택한 점검 엑셀 사진대지 저장'),
      h('button.btn.small', { onclick: () => { allChk.checked = false; tbody.querySelectorAll('input[type=checkbox]').forEach((x) => { x.checked = false; }); selected.clear(); updateBar(); } }, '선택 해제'));
  };

  const f = listFilter;
  const set = (k) => (e) => { f[k] = e.target.value; load(); };
  const filters = h('div.filters',
    h('input', { type: 'date', value: f.from, onchange: set('from'), title: '시작일' }), '~',
    h('input', { type: 'date', value: f.to, onchange: set('to'), title: '종료일' }),
    h('select', { value: f.site_id, onchange: set('site_id') }, h('option', { value: '' }, '전체 현장'), sites.map((s) => h('option', { value: s.id }, s.name))),
    users.length ? h('select', { value: f.inspector_id, onchange: set('inspector_id') }, h('option', { value: '' }, '전체 점검자'), users.map((u) => h('option', { value: u.id }, u.name))) : null,
    h('select', { value: f.status, onchange: set('status') }, h('option', { value: '' }, '전체 상태'), h('option', { value: 'draft' }, '작성중'), h('option', { value: 'submitted' }, '제출 (확인 전)'), h('option', { value: 'confirmed' }, '확인완료')),
    h('input', { type: 'search', placeholder: '현장·장비·양식·비고 검색', value: f.q, oninput: debounce(set('q'), 300) }));

  c.replaceChildren(
    h('div.page-head', h('h2', '점검 목록')),
    h('div.panel', filters, bar, h('div', { style: { overflowX: 'auto' } }, h('table',
      h('thead', h('tr', h('th', { style: { width: '36px' } }, allChk), h('th', '점검일'), h('th', '현장'), h('th', '점검 양식'), h('th', '점검자'), h('th', '사진'), h('th', '항목'), h('th', '상태'), h('th', ''))),
      tbody))));

  async function load() {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const rows = await api('/api/inspections?' + qs);
    selected.clear(); allChk.checked = false; updateBar();
    if (!rows.length) { tbody.replaceChildren(h('tr', h('td', { colSpan: 9, class: 'muted', style: { textAlign: 'center', padding: '40px' } }, '조건에 맞는 점검이 없습니다.'))); return; }
    tbody.replaceChildren(...rows.map((r) => {
      const chk = h('input', { type: 'checkbox', onclick: (e) => e.stopPropagation(), onchange: (e) => { e.target.checked ? selected.add(r.id) : selected.delete(r.id); updateBar(); } });
      return h('tr.click', { onclick: () => { location.hash = `#/i/${r.id}`; } },
        h('td', chk), h('td', r.inspect_date), h('td', h('strong', r.site_name), r.equipment_name ? h('div.muted', { style: { fontSize: '12px' } }, r.equipment_name) : null), h('td', r.template_name, r.round_name ? h('div.muted', { style: { fontSize: '12px' } }, r.round_name) : null),
        h('td', r.inspector_name), h('td.num', `${r.photo_count}장`),
        h('td', `${r.done_count}/${r.item_count}`, r.bad_count ? h('span.badge.bad', { style: { marginLeft: '6px' } }, `불량 ${r.bad_count}`) : null),
        h('td', statusBadge(r)),
        h('td', h('button.btn.small', { onclick: (e) => { e.stopPropagation(); downloadExcel([r.id]); } }, '엑셀')));
    }));
  }
  await load();
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ───── 점검 상세 ─────
async function detailView(c, id) {
  const insp = await api(`/api/inspections/${id}`);
  const sites = state.sites.length ? state.sites : (state.sites = await api('/api/sites?all=1'));
  const reload = () => detailView(c, id);
  const save = async (body) => { try { await api(`/api/inspections/${id}`, { method: 'PUT', body }); toast('저장했습니다.'); } catch (e) { toast(e.message, 'err'); } };

  const locked = !!insp.confirmed_at;
  const total = insp.items.reduce((n, it) => n + it.photos.length, 0) + insp.slots.reduce((n, sl) => n + sl.photos.length, 0);
  const info = h('div.panel',
    h('div.info-k', '현장'),
    h('select', { value: insp.site_id, disabled: locked, onchange: (e) => save({ site_id: e.target.value }) }, sites.map((s) => h('option', { value: s.id }, s.name))),
    h('div.info-k', '점검일'),
    h('input', { type: 'date', value: insp.inspect_date, disabled: locked, onchange: (e) => save({ inspect_date: e.target.value }) }),
    insp.equipment_name ? [h('div.info-k', '장비'), h('div.info-v', insp.equipment_name, insp.equipment_location ? h('span.muted', ` · ${insp.equipment_location}`) : null)] : null,
    insp.round_name ? [h('div.info-k', '회차'), h('div.info-v', h('a', { href: `#/r/${insp.round_id}` }, insp.round_name))] : null,
    h('div.info-k', '점검 양식'), h('div.info-v', insp.template_name),
    h('div.info-k', '점검자'), h('div.info-v', insp.inspector_name),
    h('div.info-k', '상태'),
    h('div', statusBadge(insp, true), insp.confirmed_by_name ? h('div.muted', { style: { fontSize: '12px', marginTop: '4px' } }, `확인자 ${insp.confirmed_by_name}`) : null),
    h('div.info-k', '비고'),
    h('textarea', { rows: 3, value: insp.memo, disabled: locked, onchange: (e) => save({ memo: e.target.value }) }),
    h('div.info-k', `사진 ${total}장`),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '14px' } },
      h('button.btn.primary', { onclick: () => downloadExcel([id]) }, '엑셀 사진대지 저장'),
      insp.status === 'submitted' && !locked
        ? h('button.btn.good', { onclick: async () => { await save({ status: 'confirmed' }); reload(); } }, '✓ 확인완료') : null,
      locked
        ? h('button.btn', { onclick: async () => { if (confirm('확인을 취소하면 다시 고칠 수 있습니다.')) { await save({ status: 'submitted' }); reload(); } } }, '확인 취소')
        : insp.status === 'draft'
          ? h('button.btn', { onclick: async () => { await save({ status: 'submitted' }); reload(); } }, '제출완료로 변경')
          : h('button.btn', { onclick: async () => { if (confirm('작성중으로 되돌리면 현장직원이 다시 수정할 수 있습니다.')) { await save({ status: 'draft' }); reload(); } } }, '작성중으로 되돌리기'),
      h('button.btn', { onclick: () => historyModal(id) }, '수정 기록'),
      locked ? null : h('button.btn', { onclick: async () => {
        const name = prompt('추가할 항목 이름'); if (!name) return;
        try { await api(`/api/inspections/${id}/items`, { method: 'POST', body: { name } }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '+ 항목 추가'),
      locked ? null : h('button.btn', { onclick: async () => {
        const caption = prompt('추가할 사진첩 칸 이름'); if (!caption) return;
        try { await api(`/api/inspections/${id}/slots`, { method: 'POST', body: { caption } }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '+ 사진첩 칸 추가'),
      locked ? null : h('button.btn.danger', { onclick: async () => {
        if (!confirm('이 점검과 모든 사진을 삭제할까요? 되돌릴 수 없습니다.')) return;
        try { await api(`/api/inspections/${id}`, { method: 'DELETE' }); location.hash = '#/list'; } catch (e) { toast(e.message, 'err'); }
      } }, '점검 삭제')));

  // 점검표 항목은 그룹 제목을 붙여서, 사진첩 칸은 그 아래 따로
  const items = [];
  let lastGroup = null;
  insp.items.forEach((it, idx) => {
    if (it.group_name && it.group_name !== lastGroup) items.push(h('h4.group-title', it.group_name));
    lastGroup = it.group_name;
    items.push(itemPanel(insp, it, idx, reload));
  });
  const slots = insp.slots.length ? [
    h('h3.section-title', `사진첩 (${insp.slots.length}칸)`, locked ? null : h('span.muted', { style: { fontSize: '12px', fontWeight: 400, marginLeft: '8px' } }, '사진을 다른 칸으로 끌어 놓으면 두 칸의 사진이 맞바뀝니다')),
    h('div.slot-grid', insp.slots.map((sl, idx) => slotPanel(insp, sl, idx, reload)))] : [];
  const title = [insp.site_name, insp.equipment_name, insp.inspect_date].filter(Boolean).join(' · ');
  c.replaceChildren(
    h('div.page-head', h('a.btn', { href: '#/list' }, '‹ 목록'), h('h2', title)),
    locked ? h('div.locked-note', `확인완료된 점검입니다 (${insp.confirmed_by_name || ''} · ${insp.confirmed_at}). 고치려면 왼쪽의 '확인 취소'를 누르세요.`) : '',
    h('div.detail-grid', info, h('fieldset.plain', { disabled: locked }, insp.items.length ? h('h3.section-title', '점검표') : null, items, slots)));
}

// 수정 기록 (누가 언제 무엇을)
async function historyModal(id) {
  const rows = await api(`/api/inspections/${id}/history`);
  const m = modal('수정 기록', rows.length
    ? h('table', h('thead', h('tr', h('th', '시각'), h('th', '사람'), h('th', '내용'))),
      h('tbody', rows.map((r) => h('tr', h('td', { style: { whiteSpace: 'nowrap' } }, r.at), h('td', r.user_name || ''), h('td', h('strong', r.action), r.detail ? h('div.muted', { style: { fontSize: '13px' } }, r.detail) : null)))))
    : h('p.muted', '아직 기록이 없습니다. 제출 뒤의 수정, 사무실의 수정, 상태 변경이 여기에 남습니다.'),
  [h('button.btn', { onclick: () => m.remove() }, '닫기')]);
  m.querySelector('.modal').style.maxWidth = '640px';
}

function itemPanel(insp, it, idx, reload) {
  const saveItem = async (body) => { try { await api(`/api/items/${it.id}`, { method: 'PUT', body }); } catch (e) { toast(e.message, 'err'); } };
  const photos = h('div.photos', it.photos.map((p) => photoCard(insp, it, p, reload)));
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => uploadFiles([...e.target.files]) });
  const drop = h('div.dropzone', { onclick: () => fileIn.click() }, '사진 추가: 클릭하거나 파일을 여기로 끌어 놓으세요');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); });

  async function uploadFiles(files) {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    drop.textContent = `업로드 중… (0/${imgs.length})`;
    let n = 0;
    for (const f of imgs) {
      try {
        const blob = await resizeImage(f);
        const fd = new FormData(); fd.append('photo', blob, 'photo.jpg');
        await api(`/api/items/${it.id}/photos`, { method: 'POST', form: fd });
      } catch (e) { toast(`${f.name}: ${e.message}`, 'err'); }
      drop.textContent = `업로드 중… (${++n}/${imgs.length})`;
    }
    reload();
  }

  const type = it.result_type || 'ok_bad';
  let resultInput;
  if (type === 'ok_bad') {
    resultInput = h('select', { value: it.result, onchange: (e) => saveItem({ result: e.target.value }) },
      ['', '양호', '불량', '해당없음'].map((v) => h('option', { value: v }, v || '결과 없음')));
  } else if (type === 'yes_no') {
    resultInput = h('select', { value: it.value, onchange: (e) => saveItem({ value: e.target.value }) },
      ['', '예', '아니오'].map((v) => h('option', { value: v }, v || '입력 없음')));
  } else {
    const out = (v) => type === 'number' && v !== '' && ((it.min != null && Number(v) < it.min) || (it.max != null && Number(v) > it.max));
    resultInput = h('span.value-in',
      h('input', { type: type === 'number' ? 'text' : 'text', inputMode: type === 'number' ? 'decimal' : null, value: it.value,
        placeholder: type === 'date' ? 'YYYY-MM 또는 YYYY-MM-DD' : (type === 'number' && (it.min != null || it.max != null) ? `${it.min ?? ''}~${it.max ?? ''}` : ''),
        class: out(it.value) ? 'warn' : '',
        onchange: async (e) => { await saveItem({ value: e.target.value }); e.target.classList.toggle('warn', out(e.target.value)); } }),
      it.unit ? h('span.unit', it.unit) : null);
  }

  return h('div.panel.item-panel',
    h('div.ihead',
      h('span.no', idx + 1),
      h('input.name', { type: 'text', value: it.name, onchange: (e) => saveItem({ name: e.target.value }) }),
      resultInput,
      h('button.btn.small.danger.ghost', { title: '항목 삭제', onclick: async () => {
        if (!confirm(`'${it.name}' 항목과 사진 ${it.photos.length}장을 삭제할까요?`)) return;
        try { await api(`/api/items/${it.id}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '삭제')),
    h('div.ibody',
      photos,
      h('textarea', { rows: 2, placeholder: '점검 내용 / 특이사항', value: it.note, onchange: (e) => saveItem({ note: e.target.value }), style: { marginBottom: '10px' } }),
      drop, fileIn));
}

// it: 사진이 들어 있는 항목 또는 사진첩 칸 ({name} 이 있는 객체)
function photoCard(insp, it, p, reload) {
  const src = `/api/photos/${p.id}/file?v=${encodeURIComponent(p.edited_at || p.created_at)}`;
  const targets = [
    ...insp.items.filter((x) => x.id !== p.item_id).map((x) => ({ key: `i${x.id}`, label: x.name, body: { item_id: x.id } })),
    ...insp.slots.filter((x) => x.id !== p.slot_id).map((x) => ({ key: `s${x.id}`, label: `사진첩: ${x.caption}`, body: { slot_id: x.id } })),
  ];
  const moveSel = h('select', {
    style: { fontSize: '12px', padding: '5px', flex: '1 1 100%' },
    onchange: async (e) => {
      const t = targets.find((x) => x.key === e.target.value);
      if (!t) return;
      try { await api(`/api/photos/${p.id}`, { method: 'PUT', body: t.body }); reload(); } catch (ex) { toast(ex.message, 'err'); }
    },
  }, h('option', { value: '' }, '다른 칸으로 옮기기…'), targets.map((x) => h('option', { value: x.key }, x.label)));

  const card = h('div.photo',
    h('div.img', { onclick: () => lightbox(src) },
      h('img', { src, loading: 'lazy', alt: it.name }),
      p.edited ? h('span.tag', '수정됨') : null),
    h('input', { type: 'text', placeholder: '사진 설명 (엑셀에 표시)', value: p.caption, onchange: async (e) => {
      try { await api(`/api/photos/${p.id}`, { method: 'PUT', body: { caption: e.target.value } }); toast('설명을 저장했습니다.'); } catch (ex) { toast(ex.message, 'err'); }
    } }),
    h('div.acts',
      h('button.btn.small.sky', { onclick: async () => {
        const out = await openPhotoEditor(src, { title: `${it.name} 사진 편집` });
        if (!out) return;
        const fd = new FormData(); fd.append('photo', out.blob, 'edited.jpg');
        try { await api(`/api/photos/${p.id}/image`, { method: 'PUT', form: fd }); toast('수정한 사진을 저장했습니다. 원본은 따로 보관됩니다.'); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '편집'),
      p.edited ? h('button.btn.small', { onclick: async () => {
        if (!confirm('수정 전 원본 사진으로 되돌릴까요?')) return;
        try { await api(`/api/photos/${p.id}/restore`, { method: 'POST' }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '원본') : null,
      h('a.btn.small', { href: src, download: `${insp.site_name}_${it.name}_${p.id}.jpg` }, '받기'),
      h('button.btn.small.danger', { onclick: async () => {
        if (!confirm('이 사진을 삭제할까요?')) return;
        try { await api(`/api/photos/${p.id}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '삭제'),
      targets.length ? moveSel : null));
  // 사진첩 칸의 사진은 다른 칸으로 끌어 옮길 수 있다
  if (p.slot_id && !insp.confirmed_at) {
    card.draggable = true;
    card.classList.add('draggable');
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/maru-photo', String(p.id)); e.dataTransfer.effectAllowed = 'move'; card.classList.add('dragging'); });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  }
  return card;
}

// 사진첩 칸: 캡션 + 사진 + 끌어 놓기
function slotPanel(insp, sl, idx, reload) {
  const holder = { name: sl.caption };
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => uploadFiles([...e.target.files]) });
  const drop = h('div.dropzone', { onclick: () => fileIn.click() }, sl.photos.length ? '+ 사진 추가' : '사진을 끌어 놓거나 클릭');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); });
  async function uploadFiles(files) {
    for (const f of files.filter((x) => x.type.startsWith('image/'))) {
      try {
        const fd = new FormData(); fd.append('photo', await resizeImage(f), 'photo.jpg');
        await api(`/api/slots/${sl.id}/photos`, { method: 'POST', form: fd });
      } catch (e) { toast(`${f.name}: ${e.message}`, 'err'); }
    }
    reload();
  }
  const panel = h('div.panel.item-panel.slot',
    h('div.ihead',
      h('span.no', idx + 1),
      h('input.name', { type: 'text', value: sl.caption, onchange: async (e) => {
        try { await api(`/api/slots/${sl.id}`, { method: 'PUT', body: { caption: e.target.value } }); } catch (ex) { toast(ex.message, 'err'); }
      } }),
      h('button.btn.small.danger.ghost', { onclick: async () => {
        if (!confirm(`'${sl.caption}' 칸과 사진 ${sl.photos.length}장을 삭제할까요?`)) return;
        try { await api(`/api/slots/${sl.id}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '삭제')),
    h('div.ibody', h('div.photos', sl.photos.map((p) => photoCard(insp, holder, p, reload))), drop, fileIn));
  const isPhoto = (e) => [...e.dataTransfer.types].includes('text/maru-photo');
  panel.addEventListener('dragover', (e) => { if (isPhoto(e)) { e.preventDefault(); panel.classList.add('drop-target'); } });
  panel.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) panel.classList.remove('drop-target'); });
  panel.addEventListener('drop', async (e) => {
    if (!isPhoto(e)) return;
    e.preventDefault(); e.stopPropagation(); panel.classList.remove('drop-target');
    const photoId = Number(e.dataTransfer.getData('text/maru-photo'));
    if (sl.photos.some((p) => p.id === photoId)) return;
    try { await api(`/api/photos/${photoId}`, { method: 'PUT', body: { slot_id: sl.id, swap: true } }); toast(`'${sl.caption}' 칸으로 옮겼습니다.`); reload(); } catch (ex) { toast(ex.message, 'err'); }
  });
  return panel;
}

function lightbox(src) {
  const lb = h('div.lightbox', { onclick: () => lb.remove() }, h('img', { src, alt: '' }));
  document.body.append(lb);
}

// ───── 현장 관리 ─────
async function sitesView(c) {
  const sites = await api('/api/sites?all=1');
  state.sites = sites;
  const edit = (s = {}) => formModal(s.id ? '현장 수정' : '현장 추가', [
    h('label.field', h('span', '현장명 (관측소·설치장소)'), h('input', { type: 'text', name: 'name', value: s.name || '', required: true })),
    h('label.field', h('span', '주소'), h('input', { type: 'text', name: 'address', value: s.address || '' })),
    h('label.field', h('span', '발주처'), h('input', { type: 'text', name: 'client', value: s.client || '' })),
  ], async (v) => {
    await api(s.id ? `/api/sites/${s.id}` : '/api/sites', { method: s.id ? 'PUT' : 'POST', body: v });
    sitesView(c);
  });
  c.replaceChildren(
    h('div.page-head', h('h2', '현장 관리'), h('button.btn.primary', { onclick: () => edit() }, '+ 현장 추가')),
    h('div.panel', h('table',
      h('thead', h('tr', h('th', '현장명'), h('th', '주소'), h('th', '발주처'), h('th', '상태'), h('th', ''))),
      h('tbody', sites.length ? sites.map((s) => h('tr',
        h('td', h('strong', s.name)), h('td', s.address), h('td', s.client),
        h('td', s.active ? '사용' : h('span.muted', '숨김')),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
          h('button.btn.small', { onclick: () => edit(s) }, '수정'), ' ',
          h('button.btn.small', { onclick: async () => { await api(`/api/sites/${s.id}`, { method: 'PUT', body: { active: !s.active } }); sitesView(c); } }, s.active ? '숨기기' : '다시 사용'))))
        : h('tr', h('td', { colSpan: 5, class: 'muted', style: { textAlign: 'center', padding: '40px' } }, '현장을 추가하세요. 현장직원이 점검할 때 이 목록에서 고릅니다.'))))));
}

// ───── 점검 양식 ─────
async function templatesView(c) {
  const [tpls, meta, projects] = await Promise.all([api('/api/templates?all=1'), api('/api/templates/meta'), api('/api/projects?all=1')]);
  const reload = () => templatesView(c);

  const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    let body;
    try { body = JSON.parse(await f.text()); } catch { toast('양식 파일(JSON)을 읽을 수 없습니다.', 'err'); return; }
    const pid = projectSel.value;
    try {
      const r = await api(`/api/templates/import${pid ? `?project_id=${pid}` : ''}`, { method: 'POST', body });
      toast(`양식 ${r.ids.length}개를 가져왔습니다.`); reload();
    } catch (ex) { toast(ex.message, 'err'); }
  } });
  const projectSel = h('select', { style: { width: 'auto' } }, h('option', { value: '' }, '공통 양식으로'), projects.map((p) => h('option', { value: p.id }, `${p.name} 전용으로`)));

  c.replaceChildren(
    h('div.page-head', h('h2', '점검 양식'),
      projectSel, h('button.btn', { onclick: () => importInput.click() }, '양식 파일 가져오기'), importInput,
      h('button.btn.primary', { onclick: () => editTemplate({ items: [], slots: [], layout: 'sheet2' }, meta, projects, reload) }, '+ 양식 추가')),
    h('p.muted', { style: { marginTop: '-8px' } }, '장비 종류별 점검표 항목과 사진첩 칸을 정합니다. 장비의 "장비종류"와 양식의 "장비종류"가 같으면 자동으로 연결됩니다.'),
    h('div.panel', h('table',
      h('thead', h('tr', h('th', '양식 이름'), h('th', '사업'), h('th', '장비종류'), h('th', '점검표'), h('th', '사진'), h('th', '상태'), h('th', ''))),
      h('tbody', tpls.map((t) => h('tr',
        h('td', h('strong', t.name)),
        h('td', t.project_name || h('span.muted', '공통')),
        h('td', t.equipment_type),
        h('td', { style: { fontSize: '13px' } }, `${t.items.length}개 항목`),
        h('td', { style: { fontSize: '13px' } }, meta.layouts[t.layout] || t.layout, t.slots.length ? ` · ${t.slots.length}칸` : ''),
        h('td', t.active ? '사용' : h('span.muted', '숨김')),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
          h('button.btn.small', { onclick: () => editTemplate(t, meta, projects, reload) }, '수정'), ' ',
          h('a.btn.small', { href: `/api/templates/${t.id}/export` }, '파일로 받기'), ' ',
          h('button.btn.small', { onclick: async () => { await api(`/api/templates/${t.id}`, { method: 'PUT', body: { active: !t.active } }); reload(); } }, t.active ? '숨기기' : '다시 사용'))))))));
}

function editTemplate(t, meta, projects, done) {
  const tbody = h('tbody');
  const typeOpts = Object.entries(meta.result_types);
  const addItem = (it = {}) => {
    const type = h('select', { value: it.result_type || 'ok_bad', onchange: () => toggle() }, typeOpts.map(([k, n]) => h('option', { value: k }, n)));
    const unit = h('input.num-in', { type: 'text', value: it.unit || '', placeholder: '단위' });
    const min = h('input.num-in', { type: 'text', value: it.min ?? '', placeholder: '최소' });
    const max = h('input.num-in', { type: 'text', value: it.max ?? '', placeholder: '최대' });
    const toggle = () => { [unit, min, max].forEach((x) => { x.style.visibility = type.value === 'number' ? 'visible' : 'hidden'; }); };
    const row = h('tr',
      h('td', h('input', { type: 'text', value: it.group_name || '', placeholder: '그룹 (예: 외부)', 'data-k': 'group' })),
      h('td', h('input', { type: 'text', value: it.name || '', placeholder: '점검 항목', 'data-k': 'name' })),
      h('td', type), h('td', { style: { whiteSpace: 'nowrap' } }, unit, ' ', min, ' ', max),
      h('td', { style: { whiteSpace: 'nowrap' } },
        h('button.btn.small.ghost', { type: 'button', title: '위로', onclick: () => row.previousSibling && row.previousSibling.before(row) }, '↑'),
        h('button.btn.small.ghost', { type: 'button', title: '삭제', onclick: () => row.remove() }, '×')));
    row._read = () => ({ group: row.querySelector('[data-k=group]').value, name: row.querySelector('[data-k=name]').value, result_type: type.value, unit: unit.value, min: min.value, max: max.value });
    toggle();
    tbody.append(row);
    return row;
  };
  (t.items.length ? t.items : [{}, {}, {}]).forEach(addItem);

  const slotList = h('div.tpl-items');
  const addSlot = (val = '') => {
    const row = h('div.row', h('span'), h('input', { type: 'text', value: val, placeholder: '예: 외부 커버 분리' }),
      h('button.btn.small.ghost', { type: 'button', onclick: () => { row.remove(); renum(); } }, '×'));
    slotList.append(row); renum();
    return row;
  };
  const renum = () => [...slotList.children].forEach((r, i) => { r.firstChild.textContent = i + 1; });
  t.slots.forEach((s) => addSlot(s.caption));

  const layout = h('select', { value: t.layout || 'items', onchange: () => {
    const need = { sheet2: 2, album6: 6, steps3: 3 }[layout.value] || 0;
    const presets = { steps3: ['교체 전', '교체 중', '교체 완료'], sheet2: ['장비 전경', '함체 내부'] }[layout.value] || [];
    while (slotList.children.length < need) addSlot(presets[slotList.children.length] || '');
  } }, Object.entries(meta.layouts).map(([k, n]) => h('option', { value: k }, n)));
  const name = h('input', { type: 'text', value: t.name || '', placeholder: '예: 강우량계 정기점검표' });
  const eqType = h('input', { type: 'text', value: t.equipment_type || '', placeholder: '예: 우량계' });
  const project = h('select', { value: t.project_id || '' }, h('option', { value: '' }, '공통 (모든 사업)'), projects.map((p) => h('option', { value: p.id }, p.name)));
  const err = h('div.error');

  const m = modal(t.id ? '점검 양식 수정' : '점검 양식 추가', h('div',
    h('div', { style: { display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: '8px' } },
      h('label.field', h('span', '양식 이름'), name),
      h('label.field', h('span', '장비종류'), eqType),
      h('label.field', h('span', '사업'), project),
      h('label.field', h('span', '사진 배치'), layout)),
    h('label.field', h('span', '점검표 항목 (위에서부터 순서대로)')),
    h('div', { style: { maxHeight: '40vh', overflow: 'auto' } }, h('table', h('thead', h('tr', h('th', '그룹'), h('th', '항목'), h('th', '결과 형식'), h('th', '숫자: 단위·정상범위'), h('th', ''))), tbody)),
    h('button.btn.small', { type: 'button', style: { margin: '6px 0 14px' }, onclick: () => addItem({ group_name: tbody.lastChild ? tbody.lastChild._read().group : '' }).querySelector('[data-k=name]').focus() }, '+ 항목 추가'),
    h('label.field', h('span', '사진첩 칸 (칸마다 찍을 내용, 엑셀 캡션으로 출력)')),
    slotList,
    h('button.btn.small', { type: 'button', onclick: () => addSlot().querySelector('input').focus() }, '+ 칸 추가'),
    h('p.muted', { style: { fontSize: '13px' } }, '양식을 바꿔도 이미 시작된 점검에는 영향이 없습니다.'),
    err), [
    h('button.btn', { onclick: () => m.remove() }, '취소'),
    h('button.btn.primary', { onclick: async () => {
      const items = [...tbody.children].map((r) => r._read()).filter((x) => x.name.trim());
      const slots = [...slotList.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean);
      const body = { name: name.value, equipment_type: eqType.value, project_id: project.value || null, layout: layout.value, items, slots };
      try {
        await api(t.id ? `/api/templates/${t.id}` : '/api/templates', { method: t.id ? 'PUT' : 'POST', body });
        m.remove(); done();
      } catch (e) { err.textContent = e.message; }
    } }, '저장')]);
  m.querySelector('.modal').classList.add('tpl-edit');
}

// ───── 직원 계정 (관리자) ─────
async function usersView(c) {
  const users = await api('/api/users');
  const roleSel = (v) => h('select', { name: 'role', value: v || 'field' }, Object.entries(ROLE_NAMES).map(([k, n]) => h('option', { value: k }, n)));
  const add = () => formModal('직원 계정 추가', [
    h('label.field', h('span', '이름'), h('input', { type: 'text', name: 'name', required: true })),
    h('label.field', h('span', '아이디 (영문/숫자)'), h('input', { type: 'text', name: 'username', required: true, autocomplete: 'off' })),
    h('label.field', h('span', '초기 비밀번호 (6자 이상)'), h('input', { type: 'text', name: 'password', required: true, autocomplete: 'off' })),
    h('label.field', h('span', '역할'), roleSel('field')),
  ], async (v) => { await api('/api/users', { method: 'POST', body: v }); usersView(c); });
  const edit = (u) => formModal(`${u.name} 계정 수정`, [
    h('label.field', h('span', '이름'), h('input', { type: 'text', name: 'name', value: u.name, required: true })),
    h('label.field', h('span', '역할'), roleSel(u.role)),
    h('label.field', h('span', '새 비밀번호 (바꿀 때만 입력)'), h('input', { type: 'text', name: 'password', autocomplete: 'off' })),
  ], async (v) => { if (!v.password) delete v.password; await api(`/api/users/${u.id}`, { method: 'PUT', body: v }); usersView(c); });
  c.replaceChildren(
    h('div.page-head', h('h2', '직원 계정'), h('button.btn.primary', { onclick: add }, '+ 계정 추가')),
    h('p.muted', { style: { marginTop: '-8px' } }, '현장직원은 휴대폰 앱(/app)만, 내부직원은 이 관리 화면을 씁니다. 관리자는 계정까지 관리합니다.'),
    h('div.panel', h('table',
      h('thead', h('tr', h('th', '이름'), h('th', '아이디'), h('th', '역할'), h('th', '상태'), h('th', ''))),
      h('tbody', users.map((u) => h('tr',
        h('td', h('strong', u.name)), h('td', u.username), h('td', ROLE_NAMES[u.role]),
        h('td', u.active ? '사용' : h('span.muted', '사용 중지')),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
          h('button.btn.small', { onclick: () => edit(u) }, '수정'), ' ',
          u.id !== state.me.id ? h('button.btn.small', { onclick: async () => {
            try { await api(`/api/users/${u.id}`, { method: 'PUT', body: { active: !u.active } }); usersView(c); } catch (e) { toast(e.message, 'err'); }
          } }, u.active ? '사용 중지' : '다시 사용') : null)))))));
}

boot();
