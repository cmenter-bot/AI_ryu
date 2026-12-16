// maru 현장점검 — 현장직원용 앱
'use strict';

const root = document.getElementById('root');
const state = { me: null };
const STAMP_KEY = 'maru.stamp';
const stampOn = () => localStorage.getItem(STAMP_KEY) !== '0';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js').catch(() => {});

function render(...nodes) { root.replaceChildren(...nodes); window.scrollTo(0, 0); }
function go(hash) { location.hash = hash; }
window.addEventListener('hashchange', route);

async function boot() {
  try { state.me = await api('/api/me'); } catch { state.me = null; }
  route();
}

function route() {
  if (!state.me) return loginView();
  const [, page, id] = location.hash.split('/');
  if (page === 'new') return newView();
  if (page === 'i' && id) return detailView(Number(id));
  return listView();
}

function topBar(title, sub, left, right) {
  return h('header.top', left, h('h1', title, sub ? h('span.sub', sub) : null), right);
}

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
        route();
      } catch (ex) { err.textContent = ex.message; }
    },
  },
  h('label.field', h('span', '아이디'), h('input', { type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'off', required: true })),
  h('label.field', h('span', '비밀번호'), h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true })),
  err,
  h('button.btn.primary', { type: 'submit', style: { width: '100%', padding: '13px' } }, '로그인'));
  render(h('div.login-wrap', h('div.login-card',
    h('div.brand', 'MARU ', h('b', '현장점검')),
    h('h1', '현장 사진 등록'),
    h('p', '점검 항목별로 사진을 찍어 바로 올립니다.'),
    form)));
}

async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  state.me = null;
  go('#');
  route();
}

// ───── 내 점검 목록 ─────
async function listView() {
  const list = h('div', h('div.empty', '불러오는 중…'));
  render(
    topBar('내 점검', `${state.me.name} · ${ROLE_NAMES[state.me.role]}`, null, h('button', { onclick: logout }, '로그아웃')),
    h('main', list),
    h('button.btn.primary.fab', { onclick: () => go('#/new') }, '+ 새 점검 시작'),
  );
  try {
    const rows = await api('/api/inspections?limit=100');
    if (!rows.length) { list.replaceChildren(h('div.empty', '아직 점검이 없습니다.', h('br'), '아래 버튼으로 새 점검을 시작하세요.')); return; }
    list.replaceChildren(...rows.map((r) => {
      const pct = r.item_count ? Math.round((r.done_count / r.item_count) * 100) : 0;
      return h('button.card.insp-card', { onclick: () => go(`#/i/${r.id}`) },
        h('div.row1', h('span.site', r.site_name),
          h('span.badge.' + r.status, r.status === 'draft' ? '작성중' : '제출완료')),
        h('div.meta', `${r.inspect_date} · ${r.template_name}`),
        h('div.meta', `사진 ${r.photo_count}장 · 항목 ${r.done_count}/${r.item_count} 촬영`, r.bad_count ? h('span.badge.bad', { style: { marginLeft: '6px' } }, `불량 ${r.bad_count}`) : null),
        h('div.progress', h('i', { style: { width: pct + '%' } })));
    }));
  } catch (e) { list.replaceChildren(h('div.empty', e.message)); if (e.status === 401) { state.me = null; route(); } }
}

// ───── 새 점검 ─────
async function newView() {
  const back = h('button', { onclick: () => go('#') }, '‹ 목록');
  const main = h('main', h('div.empty', '불러오는 중…'));
  render(topBar('새 점검', null, back), main);
  const [sites, tpls] = await Promise.all([api('/api/sites'), api('/api/templates')]);
  if (!sites.length) { main.replaceChildren(h('div.empty', '등록된 현장이 없습니다. 사무실에 현장 등록을 요청하세요.')); return; }
  const err = h('div.error');
  const preview = h('div.muted', { style: { fontSize: '13px', marginTop: '-6px', marginBottom: '14px' } });
  const tplSel = h('select', { name: 'template_id', required: true, onchange: () => showItems() },
    tpls.map((t) => h('option', { value: t.id }, t.name)));
  const showItems = () => {
    const t = tpls.find((x) => String(x.id) === tplSel.value);
    preview.textContent = t ? `사진 항목 ${t.items.length}개: ${t.items.map((i) => i.name).join(', ')}` : '';
  };
  const form = h('form.card', {
    onsubmit: async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      try {
        const r = await api('/api/inspections', { method: 'POST', body: Object.fromEntries(fd) });
        go(`#/i/${r.id}`);
      } catch (ex) { err.textContent = ex.message; }
    },
  },
  h('label.field', h('span', '현장'), h('select', { name: 'site_id', required: true },
    h('option', { value: '' }, '현장을 선택하세요'), sites.map((s) => h('option', { value: s.id }, s.name)))),
  h('label.field', h('span', '점검 양식'), tplSel),
  preview,
  h('label.field', h('span', '점검일'), h('input', { type: 'date', name: 'inspect_date', value: todayStr(), required: true })),
  h('label.field', h('span', '비고 (선택)'), h('textarea', { name: 'memo', rows: 2, placeholder: '예: 정기점검 3분기' })),
  err,
  h('button.btn.primary', { type: 'submit', style: { width: '100%', padding: '14px' } }, '점검 시작'));
  main.replaceChildren(form);
  showItems();
}

// ───── 점검 상세 (항목별 촬영) ─────
async function detailView(id) {
  const main = h('main', h('div.empty', '불러오는 중…'));
  render(topBar('점검', null, h('button', { onclick: () => go('#') }, '‹ 목록')), main);
  let insp;
  try { insp = await api(`/api/inspections/${id}`); } catch (e) { main.replaceChildren(h('div.empty', e.message)); return; }

  const header = topBar(insp.site_name, `${insp.inspect_date} · ${insp.template_name}`, h('button', { onclick: () => go('#') }, '‹'));
  const itemsBox = h('div');
  const editable = insp.can_edit;

  const stampChk = h('input', { type: 'checkbox', checked: stampOn(), onchange: (e) => localStorage.setItem(STAMP_KEY, e.target.checked ? '1' : '0') });
  const info = h('div.card.info-card',
    h('div.grid',
      h('div', h('div.k', '점검자'), insp.inspector_name),
      h('div', h('div.k', '상태'), h('span.badge.' + insp.status, insp.status === 'draft' ? '작성중' : '제출완료')),
      insp.memo ? h('div', { style: { gridColumn: '1 / -1' } }, h('div.k', '비고'), insp.memo) : null),
    editable ? h('label.toggle', stampChk, '사진에 촬영일시·현장명 표시') : null);

  const items = insp.items.map((it, idx) => itemCard(insp, it, idx, editable));
  itemsBox.append(...items);

  const addItemBtn = editable ? h('button.btn', {
    style: { width: '100%', marginBottom: '12px' },
    onclick: async () => {
      const name = prompt('추가할 항목 이름');
      if (!name || !name.trim()) return;
      try {
        await api(`/api/inspections/${insp.id}/items`, { method: 'POST', body: { name } });
        detailView(id);
      } catch (e) { toast(e.message, 'err'); }
    },
  }, '+ 항목 추가') : null;

  const submitBtn = editable && insp.status === 'draft' ? h('button.btn.primary.fab', {
    onclick: async () => {
      const pending = document.querySelectorAll('.thumb.uploading, .thumb.failed').length;
      if (pending) { toast('업로드가 끝나지 않은 사진이 있습니다.', 'err'); return; }
      const empty = insp.items.filter((it) => !itemsBox.querySelector(`[data-item="${it.id}"] .thumb`)).length;
      const msg = empty ? `사진이 없는 항목이 ${empty}개 있습니다. 그래도 제출할까요?` : '점검을 제출할까요? 제출 후에는 수정할 수 없습니다.';
      if (!confirm(msg)) return;
      try {
        await api(`/api/inspections/${insp.id}`, { method: 'PUT', body: { status: 'submitted' } });
        toast('제출되었습니다.');
        go('#');
      } catch (e) { toast(e.message, 'err'); }
    },
  }, '점검 제출') : null;

  const lockedMsg = !editable ? h('div.locked', '제출된 점검입니다. 수정이 필요하면 사무실에 요청하세요.') : null;
  const delBtn = editable ? h('button.btn.danger.ghost', {
    style: { width: '100%' },
    onclick: async () => {
      if (!confirm('이 점검과 사진을 모두 삭제할까요?')) return;
      await api(`/api/inspections/${insp.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'err'));
      go('#');
    },
  }, '점검 삭제') : null;

  root.replaceChildren(header, h('main', lockedMsg, info, itemsBox, addItemBtn, delBtn), submitBtn || '');
}

function itemCard(insp, it, idx, editable) {
  const thumbs = h('div.thumbs');
  const card = h('div.card.item' + (it.photos.length ? '.done' : ''), { 'data-item': it.id });
  const refreshDone = () => card.classList.toggle('done', thumbs.children.length > 0);

  const addThumb = (photo) => {
    const t = h('div.thumb',
      h('img', { src: `/api/photos/${photo.id}/file?v=${encodeURIComponent(photo.edited_at || '')}`, loading: 'lazy', alt: it.name, onclick: () => viewer(`/api/photos/${photo.id}/file?v=${encodeURIComponent(photo.edited_at || '')}`) }),
      editable ? h('button.del', {
        title: '삭제',
        onclick: async (e) => {
          e.stopPropagation();
          if (!confirm('이 사진을 삭제할까요?')) return;
          try { await api(`/api/photos/${photo.id}`, { method: 'DELETE' }); t.remove(); refreshDone(); } catch (ex) { toast(ex.message, 'err'); }
        },
      }, '×') : null);
    thumbs.append(t);
  };
  it.photos.forEach(addThumb);

  // 선택/촬영한 사진을 줄여서 순서대로 업로드
  const queue = [];
  let busy = false;
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const job = queue.shift();
      job.el.className = 'thumb uploading';
      try {
        const stamp = stampOn() ? [nowStamp(), insp.site_name, it.name] : null;
        const blob = job.blob || (job.blob = await resizeImage(job.file, { stamp }));
        const fd = new FormData();
        fd.append('photo', blob, 'photo.jpg');
        const r = await api(`/api/items/${it.id}/photos`, { method: 'POST', form: fd });
        URL.revokeObjectURL(job.url);
        job.el.remove();
        addThumb({ id: r.id, edited_at: '' });
        refreshDone();
      } catch (e) {
        job.el.className = 'thumb failed';
        job.el.onclick = () => { job.el.onclick = null; queue.push(job); pump(); };
        toast(`업로드 실패: ${e.message}`, 'err');
      }
    }
    busy = false;
  };
  const onFiles = (files) => {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const url = URL.createObjectURL(file);
      const el = h('div.thumb.uploading', h('img', { src: url, alt: '' }));
      thumbs.append(el);
      queue.push({ file, url, el });
    }
    refreshDone();
    pump();
  };
  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: (e) => { onFiles([...e.target.files]); e.target.value = ''; } });
  const albumInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { onFiles([...e.target.files]); e.target.value = ''; } });

  const saveItem = async (body) => {
    try { await api(`/api/items/${it.id}`, { method: 'PUT', body }); } catch (e) { toast(e.message, 'err'); }
  };
  const resultBtns = ['양호', '불량', '해당없음'].map((v) => h('button', {
    'data-v': v, class: it.result === v ? 'on' : '', disabled: !editable,
    onclick: () => {
      const next = it.result === v ? '' : v;
      it.result = next;
      resultBtns.forEach((b) => b.classList.toggle('on', b.dataset.v === next));
      saveItem({ result: next });
    },
  }, v));

  let lastNote = it.note;
  const note = h('textarea.note', {
    rows: 1, placeholder: editable ? '점검 내용 / 특이사항' : '', value: it.note, readOnly: !editable,
    onblur: (e) => { if (e.target.value !== lastNote) { lastNote = e.target.value; saveItem({ note: lastNote }); } },
  });

  card.append(
    h('div.item-head', h('span.item-no', idx + 1), h('span.item-name', it.name)),
    h('div.item-body',
      thumbs,
      editable ? h('div.shoot',
        h('button.btn.sky', { onclick: () => camInput.click() }, '📷 촬영'),
        h('button.btn', { onclick: () => albumInput.click() }, '앨범')) : null,
      h('div.results', resultBtns),
      (editable || it.note) ? note : null,
      camInput, albumInput));
  return card;
}

function viewer(src) {
  const v = h('div.viewer', { onclick: () => v.remove() }, h('img', { src, alt: '' }), h('button', '닫기'));
  document.body.append(v);
}

boot();
