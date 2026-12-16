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
  const pages = { sites: sitesView, templates: templatesView, users: usersView };
  if (page === 'i' && id) return shell('list', (c) => detailView(c, Number(id)));
  if (pages[page]) return shell(page, pages[page]);
  return shell('list', listView);
}

function shell(active, fill) {
  const nav = [
    ['list', '#/', '점검 목록'],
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
  toast('엑셀 사진대지를 만드는 중…');
  const res = await fetch(`/api/export.xlsx?ids=${ids.join(',')}`, { credentials: 'same-origin' });
  if (!res.ok) {
    let msg = '엑셀 저장 실패';
    try { msg = (await res.json()).error || msg; } catch { /* 무시 */ }
    toast(msg, 'err');
    return;
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/);
  const name = m ? decodeURIComponent(m[1]) : '사진대지.xlsx';
  const url = URL.createObjectURL(await res.blob());
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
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
    h('select', { value: f.status, onchange: set('status') }, h('option', { value: '' }, '전체 상태'), h('option', { value: 'submitted' }, '제출완료'), h('option', { value: 'draft' }, '작성중')),
    h('input', { type: 'search', placeholder: '현장명·양식·비고 검색', value: f.q, oninput: debounce(set('q'), 300) }));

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
        h('td', chk), h('td', r.inspect_date), h('td', h('strong', r.site_name)), h('td', r.template_name),
        h('td', r.inspector_name), h('td.num', `${r.photo_count}장`),
        h('td', `${r.done_count}/${r.item_count}`, r.bad_count ? h('span.badge.bad', { style: { marginLeft: '6px' } }, `불량 ${r.bad_count}`) : null),
        h('td', h('span.badge.' + r.status, r.status === 'draft' ? '작성중' : '제출완료')),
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

  const total = insp.items.reduce((n, it) => n + it.photos.length, 0);
  const info = h('div.panel',
    h('div.info-k', '현장'),
    h('select', { value: insp.site_id, onchange: (e) => save({ site_id: e.target.value }) }, sites.map((s) => h('option', { value: s.id }, s.name))),
    h('div.info-k', '점검일'),
    h('input', { type: 'date', value: insp.inspect_date, onchange: (e) => save({ inspect_date: e.target.value }) }),
    h('div.info-k', '점검 양식'), h('div.info-v', insp.template_name),
    h('div.info-k', '점검자'), h('div.info-v', insp.inspector_name),
    h('div.info-k', '상태'),
    h('div', h('span.badge.' + insp.status, insp.status === 'draft' ? '작성중' : `제출완료 · ${insp.submitted_at || ''}`)),
    h('div.info-k', '비고'),
    h('textarea', { rows: 3, value: insp.memo, onchange: (e) => save({ memo: e.target.value }) }),
    h('div.info-k', `사진 ${total}장`),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '14px' } },
      h('button.btn.primary', { onclick: () => downloadExcel([id]) }, '엑셀 사진대지 저장'),
      insp.status === 'draft'
        ? h('button.btn', { onclick: async () => { await save({ status: 'submitted' }); reload(); } }, '제출완료로 변경')
        : h('button.btn', { onclick: async () => { if (confirm('작성중으로 되돌리면 현장직원이 다시 수정할 수 있습니다.')) { await save({ status: 'draft' }); reload(); } } }, '작성중으로 되돌리기'),
      h('button.btn', { onclick: async () => {
        const name = prompt('추가할 항목 이름'); if (!name) return;
        try { await api(`/api/inspections/${id}/items`, { method: 'POST', body: { name } }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '+ 항목 추가'),
      h('button.btn.danger', { onclick: async () => {
        if (!confirm('이 점검과 모든 사진을 삭제할까요? 되돌릴 수 없습니다.')) return;
        try { await api(`/api/inspections/${id}`, { method: 'DELETE' }); location.hash = '#/'; } catch (e) { toast(e.message, 'err'); }
      } }, '점검 삭제')));

  const items = insp.items.map((it, idx) => itemPanel(insp, it, idx, reload));
  c.replaceChildren(
    h('div.page-head', h('a.btn', { href: '#/' }, '‹ 목록'), h('h2', `${insp.site_name} · ${insp.inspect_date}`)),
    h('div.detail-grid', info, h('div', items)));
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

  return h('div.panel.item-panel',
    h('div.ihead',
      h('span.no', idx + 1),
      h('input.name', { type: 'text', value: it.name, onchange: (e) => saveItem({ name: e.target.value }) }),
      h('select', { value: it.result, onchange: (e) => saveItem({ result: e.target.value }) },
        ['', '양호', '불량', '해당없음'].map((v) => h('option', { value: v }, v || '결과 없음'))),
      h('button.btn.small.danger.ghost', { title: '항목 삭제', onclick: async () => {
        if (!confirm(`'${it.name}' 항목과 사진 ${it.photos.length}장을 삭제할까요?`)) return;
        try { await api(`/api/items/${it.id}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message, 'err'); }
      } }, '삭제')),
    h('div.ibody',
      photos,
      h('textarea', { rows: 2, placeholder: '점검 내용 / 특이사항', value: it.note, onchange: (e) => saveItem({ note: e.target.value }), style: { marginBottom: '10px' } }),
      drop, fileIn));
}

function photoCard(insp, it, p, reload) {
  const src = `/api/photos/${p.id}/file?v=${encodeURIComponent(p.edited_at || p.created_at)}`;
  const moveSel = h('select', {
    style: { fontSize: '12px', padding: '5px', flex: '1 1 100%' },
    onchange: async (e) => {
      if (!e.target.value) return;
      try { await api(`/api/photos/${p.id}`, { method: 'PUT', body: { item_id: Number(e.target.value) } }); reload(); } catch (ex) { toast(ex.message, 'err'); }
    },
  }, h('option', { value: '' }, '다른 항목으로 옮기기…'), insp.items.filter((x) => x.id !== it.id).map((x) => h('option', { value: x.id }, x.name)));

  return h('div.photo',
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
      insp.items.length > 1 ? moveSel : null));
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
  const tpls = await api('/api/templates?all=1');
  const edit = (t = { items: [] }) => {
    const list = h('div.tpl-items');
    const addRow = (val = '') => {
      const row = h('div.row', h('span'), h('input', { type: 'text', value: val, placeholder: '예: 풍향·풍속계' }),
        h('button.btn.small.ghost', { type: 'button', onclick: () => { row.remove(); renum(); } }, '×'));
      list.append(row); renum();
      return row;
    };
    const renum = () => [...list.children].forEach((r, i) => { r.firstChild.textContent = i + 1; });
    (t.items.length ? t.items.map((i) => i.name) : ['', '', '']).forEach(addRow);
    const name = h('input', { type: 'text', value: t.name || '', required: true, placeholder: '예: AWS 정기점검' });
    const err = h('div.error');
    const m = modal(t.id ? '점검 양식 수정' : '점검 양식 추가', h('div',
      h('label.field', h('span', '양식 이름'), name),
      h('label.field', h('span', '사진 항목 (위에서부터 순서대로)')),
      list,
      h('button.btn.small', { type: 'button', onclick: () => addRow().querySelector('input').focus() }, '+ 항목 추가'),
      h('p.muted', { style: { fontSize: '13px' } }, '양식을 바꿔도 이미 시작된 점검에는 영향이 없습니다.'),
      err), [
      h('button.btn', { onclick: () => m.remove() }, '취소'),
      h('button.btn.primary', { onclick: async () => {
        const items = [...list.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean);
        try {
          await api(t.id ? `/api/templates/${t.id}` : '/api/templates', { method: t.id ? 'PUT' : 'POST', body: { name: name.value, items } });
          m.remove(); templatesView(c);
        } catch (e) { err.textContent = e.message; }
      } }, '저장')]);
  };
  c.replaceChildren(
    h('div.page-head', h('h2', '점검 양식'), h('button.btn.primary', { onclick: () => edit() }, '+ 양식 추가')),
    h('p.muted', { style: { marginTop: '-8px' } }, '장비 종류별로 찍어야 할 사진 항목을 정해 두면, 현장직원 앱에 그 순서대로 나옵니다.'),
    h('div.panel', h('table',
      h('thead', h('tr', h('th', '양식 이름'), h('th', '사진 항목'), h('th', '상태'), h('th', ''))),
      h('tbody', tpls.map((t) => h('tr',
        h('td', h('strong', t.name)),
        h('td', { style: { fontSize: '13px' } }, t.items.map((i) => i.name).join(' · ')),
        h('td', t.active ? '사용' : h('span.muted', '숨김')),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
          h('button.btn.small', { onclick: () => edit(t) }, '수정'), ' ',
          h('button.btn.small', { onclick: async () => { await api(`/api/templates/${t.id}`, { method: 'PUT', body: { active: !t.active } }); templatesView(c); } }, t.active ? '숨기기' : '다시 사용'))))))));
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
