// maru 현장점검 — 현장직원용 앱
// 흐름: 진행 중인 회차 → 지점 → 장비 → 점검표 입력 + 사진첩 칸 연속 촬영 → 제출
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
  if (page === 'r' && id) return roundView(Number(id));
  if (page === 'i' && id) return detailView(Number(id));
  return homeView();
}

function topBar(title, sub, left, right) {
  return h('header.top', left, h('h1', title, sub ? h('span.sub', sub) : null), right);
}

// ───── 업로드 대기열 (한 장씩 순서대로, 실패하면 눌러서 다시) ─────
const Uploads = (() => {
  const queue = [];
  let busy = false;
  const listeners = new Set();
  const count = () => queue.length + (busy ? 1 : 0);
  const notify = () => listeners.forEach((fn) => fn(count()));
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const job = queue.shift();
      notify();
      try {
        const fd = new FormData();
        fd.append('photo', job.blob, 'photo.jpg');
        for (const [k, v] of Object.entries(job.fields || {})) if (v != null) fd.append(k, v);
        const r = await api(job.url, { method: 'POST', form: fd });
        if (job.onDone) await job.onDone(r);
      } catch (e) {
        if (job.onFail) job.onFail(e, () => { queue.push(job); pump(); });
      }
    }
    busy = false;
    notify();
  }
  return {
    add(job) { queue.push(job); notify(); pump(); },
    pending: count,
    on(fn) { listeners.add(fn); fn(count()); return () => listeners.delete(fn); },
  };
})();

window.addEventListener('beforeunload', (e) => { if (Uploads.pending()) { e.preventDefault(); e.returnValue = ''; } });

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
    h('h1', '현장 점검'),
    h('p', '점검표를 채우고 사진을 바로 찍어 올립니다.'),
    form)));
}

async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  state.me = null;
  go('#');
  route();
}

// ───── 홈: 진행 중인 회차 + 내 점검 ─────
async function homeView() {
  const rounds = h('div');
  const list = h('div', h('div.empty', '불러오는 중…'));
  render(
    topBar('maru 현장점검', `${state.me.name} · ${ROLE_NAMES[state.me.role]}`, null, h('button', { onclick: logout }, '로그아웃')),
    h('main', rounds, h('h2.sec', '내 점검'), list),
    h('button.btn.primary.fab', { onclick: () => go('#/new') }, '+ 회차 없이 점검 시작'),
  );
  try {
    const [rs, rows] = await Promise.all([api('/api/rounds'), api('/api/inspections?limit=50')]);
    if (rs.length) {
      rounds.replaceChildren(h('h2.sec', '진행 중인 점검 회차'), ...rs.map((r) => h('button.card.round-card', { onclick: () => go(`#/r/${r.id}`) },
        h('div.row1', h('span.site', r.name), h('span.badge.draft', r.kind === 'emergency' ? '긴급보수' : '정기점검')),
        h('div.meta', [r.client, r.project_name].filter(Boolean).join(' · ')))));
    }
    if (!rows.length) { list.replaceChildren(h('div.empty', '아직 점검이 없습니다.', h('br'), rs.length ? '위의 회차를 눌러 시작하세요.' : '아래 버튼으로 시작하세요.')); return; }
    list.replaceChildren(...rows.map(inspCard));
  } catch (e) { list.replaceChildren(h('div.empty', e.message)); if (e.status === 401) { state.me = null; route(); } }
}

function inspCard(r) {
  const pct = r.item_count ? Math.round((r.done_count / r.item_count) * 100) : 0;
  return h('button.card.insp-card', { onclick: () => go(`#/i/${r.id}`) },
    h('div.row1', h('span.site', [r.site_name, r.equipment_name].filter(Boolean).join(' · ')),
      h('span.badge.' + r.status, r.status === 'draft' ? '작성중' : '제출완료')),
    h('div.meta', `${r.inspect_date} · ${r.template_name}`),
    h('div.meta', `사진 ${r.photo_count}장`, r.bad_count ? h('span.badge.bad', { style: { marginLeft: '6px' } }, `불량 ${r.bad_count}`) : null),
    h('div.progress', h('i', { style: { width: pct + '%' } })));
}

// ───── 회차: 지점 > 장비 ─────
async function roundView(id) {
  const main = h('main', h('div.empty', '불러오는 중…'));
  render(topBar('점검 회차', null, h('button', { onclick: () => go('#') }, '‹')), main);
  let board;
  try { board = await api(`/api/rounds/${id}/board`); } catch (e) { main.replaceChildren(h('div.empty', e.message)); return; }
  const { round, summary, sites } = board;
  const box = h('div');
  const q = h('input', { type: 'search', placeholder: '지점·장비 찾기', style: { marginBottom: '12px' }, oninput: () => {
    const t = q.value.trim();
    [...box.children].forEach((el) => { el.hidden = !!t && !el.dataset.text.includes(t); });
  } });

  const status = (list) => {
    const mine = list.find((i) => i.inspector_id === state.me.id) || list[0];
    if (!mine) return h('span.badge', '미착수');
    return h('span.badge.' + mine.status, mine.status === 'draft' ? '작성중' : '제출');
  };
  const openEquipment = async (eq) => {
    const mine = eq.inspections.find((i) => i.inspector_id === state.me.id);
    if (mine) return go(`#/i/${mine.id}`);
    if (eq.inspections.length && !confirm(`${eq.inspections[0].inspector_name}님이 이미 이 장비 점검을 시작했습니다. 따로 하나 더 만들까요?`)) return;
    if (!eq.template_id) { toast('이 장비에 점검 양식이 지정되지 않았습니다. 사무실에 요청하세요.', 'err'); return; }
    try {
      const r = await api('/api/inspections', { method: 'POST', body: { equipment_id: eq.id, round_id: round.id } });
      go(`#/i/${r.id}`);
    } catch (e) { toast(e.message, 'err'); }
  };

  box.replaceChildren(...sites.map((s) => h('div.card.site-card', { 'data-text': [s.name, s.code, ...s.equipment.map((e) => e.name)].join(' ') },
    h('div.row1', h('span.site', s.name), s.code ? h('span.muted', s.code) : null),
    s.address ? h('div.meta', s.address) : null,
    s.equipment.length ? h('div.eq-list', s.equipment.map((e) => h('button.eq', { onclick: () => openEquipment(e) },
      h('span.eq-name', e.name, e.location ? h('small', ` · ${e.location}`) : null), status(e.inspections))))
      : h('div.meta', '등록된 장비가 없습니다.'))));

  const pct = summary.equipment ? Math.round((summary.done / summary.equipment) * 100) : 0;
  render(
    topBar(round.name, round.project_name, h('button', { onclick: () => go('#') }, '‹')),
    h('main',
      h('div.card.sum',
        h('div.sum-row', h('div', h('b', summary.done), ' 제출'), h('div', h('b', summary.draft), ' 작성중'), h('div', h('b', summary.todo), ' 미착수')),
        h('div.progress', h('i', { style: { width: pct + '%' } }))),
      q, box));
}

// ───── 회차 없이 점검 시작 ─────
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
    preview.textContent = t ? `점검 항목 ${t.items.length}개 · 사진첩 ${t.slots.length}칸` : '';
  };
  const form = h('form.card', {
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        const r = await api('/api/inspections', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
        go(`#/i/${r.id}`);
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

// ───── 점검 화면: 점검표 + 사진첩 ─────
async function detailView(id) {
  const main = h('main', h('div.empty', '불러오는 중…'));
  render(topBar('점검', null, h('button', { onclick: () => go('#') }, '‹')), main);
  let insp;
  try { insp = await api(`/api/inspections/${id}`); } catch (e) { main.replaceChildren(h('div.empty', e.message)); return; }
  const editable = insp.can_edit;
  const labels = insp.result_style === 'normal' ? { 양호: '정상', 불량: '이상' } : { 양호: '양호', 불량: '불량' };
  const back = () => go(insp.round_id ? `#/r/${insp.round_id}` : '#');
  const title = insp.equipment_name ? `${insp.site_name} · ${insp.equipment_name}` : insp.site_name;
  const pendingBadge = h('span.pending', { hidden: true });
  const off = Uploads.on((n) => { pendingBadge.hidden = !n; pendingBadge.textContent = `전송 ${n}장`; });
  window.addEventListener('hashchange', off, { once: true });

  const stampChk = h('input', { type: 'checkbox', checked: stampOn(), onchange: (e) => localStorage.setItem(STAMP_KEY, e.target.checked ? '1' : '0') });
  const info = h('div.card.info-card',
    h('div.grid',
      h('div', h('div.k', '점검일'), insp.inspect_date),
      h('div', h('div.k', '상태'), h('span.badge.' + insp.status, insp.status === 'draft' ? '작성중' : '제출완료')),
      h('div', { style: { gridColumn: '1 / -1' } }, h('div.k', '양식'), insp.template_name)),
    editable ? h('label.toggle', stampChk, '사진에 촬영일시·지점명 표시') : null);

  const stampFor = (caption) => (stampOn() ? [nowStamp(), title, caption] : null);

  // 점검표: 그룹마다 묶고, 선택형 항목이 여럿이면 그룹 단위 "모두 양호" 버튼
  const checklist = h('div');
  const groups = [];
  for (const it of insp.items) {
    const g = groups.find((x) => x.name === (it.group_name || ''));
    if (g) g.items.push(it); else groups.push({ name: it.group_name || '', items: [it] });
  }
  let no = 0;
  for (const g of groups) {
    const cards = g.items.map((it) => itemCard(it, ++no, editable, labels, stampFor));
    const okCount = g.items.filter((it) => (it.result_type || 'ok_bad') === 'ok_bad').length;
    checklist.append(h('div.group',
      g.name || okCount > 1 ? h('div.group-head', h('span', g.name || '점검 항목'),
        editable && okCount > 1 ? h('button.btn.small', { onclick: () => cards.forEach((c) => c.setOk && c.setOk()) }, `모두 ${labels.양호}`) : null) : null,
      cards));
  }

  const album = insp.slots.length ? albumSection(insp, editable, stampFor) : null;

  const lockedMsg = !editable ? h('div.locked', '제출된 점검입니다. 수정이 필요하면 사무실에 요청하세요.') : null;
  const memo = h('textarea', { rows: 3, value: insp.memo, readOnly: !editable, placeholder: '점검 전체 특이사항',
    onblur: async (e) => {
      if (e.target.value === insp.memo) return;
      insp.memo = e.target.value;
      await api(`/api/inspections/${insp.id}`, { method: 'PUT', body: { memo: insp.memo } }).catch((x) => toast(x.message, 'err'));
    } });

  const submitBtn = editable && insp.status === 'draft' ? h('button.btn.primary.fab', {
    onclick: async () => {
      if (Uploads.pending()) { toast('아직 전송 중인 사진이 있습니다. 잠시 후 다시 누르세요.', 'err'); return; }
      if (document.querySelector('.thumb.failed, .slot.failed')) { toast('전송 실패한 사진이 있습니다. 눌러서 다시 보내 주세요.', 'err'); return; }
      const fresh = await api(`/api/inspections/${insp.id}`);
      const blank = fresh.items.filter((it) => {
        const t = it.result_type || 'ok_bad';
        return t === 'ok_bad' ? !it.result : t !== 'text' && !it.value;
      }).length;
      const emptySlots = fresh.slots.filter((s) => !s.photos.length).length;
      const warn = [blank && `안 채운 항목 ${blank}개`, emptySlots && `사진이 없는 칸 ${emptySlots}개`].filter(Boolean).join(', ');
      if (!confirm(warn ? `${warn}가 있습니다. 그래도 제출할까요?` : '점검을 제출할까요? 제출 후에는 사무실에서만 고칠 수 있습니다.')) return;
      try {
        await api(`/api/inspections/${insp.id}`, { method: 'PUT', body: { status: 'submitted' } });
        toast('제출되었습니다.');
        back();
      } catch (e) { toast(e.message, 'err'); }
    },
  }, '점검 제출') : null;

  const delBtn = editable && insp.status === 'draft' ? h('button.btn.danger.ghost', {
    style: { width: '100%' },
    onclick: async () => {
      if (!confirm('이 점검과 사진을 모두 삭제할까요?')) return;
      await api(`/api/inspections/${insp.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'err'));
      back();
    },
  }, '점검 삭제') : null;

  root.replaceChildren(
    topBar(title, insp.round_name || insp.inspect_date, h('button', { onclick: back }, '‹'), pendingBadge),
    h('main', lockedMsg, info,
      insp.items.length ? h('h2.sec', '점검표') : null, checklist,
      album,
      h('h2.sec', '특이사항'), h('div.card', memo),
      delBtn),
    submitBtn || '');
}

function itemCard(it, no, editable, labels, stampFor) {
  const type = it.result_type || 'ok_bad';
  const card = h('div.card.item', { 'data-item': it.id });
  const saveItem = async (body) => {
    try { await api(`/api/items/${it.id}`, { method: 'PUT', body }); return true; } catch (e) { toast(e.message, 'err'); return false; }
  };
  const markDone = () => card.classList.toggle('done', !!(type === 'ok_bad' ? it.result : it.value));

  // 조치사항·비고 (불량을 고르면 열림)
  let lastNote = it.note;
  const note = h('textarea.note', { rows: 1, value: it.note, readOnly: !editable, placeholder: '조치사항 / 비고',
    onblur: (e) => { if (e.target.value !== lastNote) { lastNote = e.target.value; saveItem({ note: lastNote }); } } });
  const noteBox = h('div', { hidden: !it.note && it.result !== '불량' }, note);

  let input;
  if (type === 'ok_bad' || type === 'yes_no') {
    const opts = type === 'ok_bad' ? [['양호', labels.양호], ['불량', labels.불량], ['해당없음', '해당없음']] : [['예', '예'], ['아니오', '아니오']];
    const field = type === 'ok_bad' ? 'result' : 'value';
    const set = (v) => {
      it[field] = v;
      btns.forEach((b) => b.classList.toggle('on', b.dataset.v === v));
      markDone();
      saveItem({ [field]: v });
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
    const hint = h('div.hint', range ? `정상 ${range}` : '');
    const el = h('input.num', { type: 'text', inputMode: 'decimal', value: it.value, readOnly: !editable, placeholder: '값 입력',
      oninput: (e) => check(e.target.value),
      onblur: async (e) => {
        const v = e.target.value.trim().replace(',', '.');
        if (v !== it.value && await saveItem({ value: v })) { it.value = v; markDone(); }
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
      onchange: async (e) => { if (await saveItem({ value: e.target.value })) { it.value = e.target.value; markDone(); } } });
  } else {
    input = h('textarea.note', { rows: 2, value: it.value, readOnly: !editable, placeholder: '내용 입력',
      onblur: async (e) => { if (e.target.value !== it.value && await saveItem({ value: e.target.value })) { it.value = e.target.value; markDone(); } } });
  }

  // 항목 사진 (선택)
  const thumbs = h('div.thumbs');
  it.photos.forEach((p) => thumbs.append(photoThumb(p, editable, it.name)));
  const shootItem = async () => {
    const files = await Camera.nativeShot();
    for (const f of files) {
      const blob = await resizeImage(f, { stamp: stampFor(it.name) });
      const el = pendingThumb(blob);
      thumbs.append(el);
      Uploads.add({ url: `/api/items/${it.id}/photos`, blob, fields: { taken_at: Camera.localIso() },
        onDone: (r) => { el.replaceWith(photoThumb({ id: r.id }, editable, it.name)); },
        onFail: (e, retry) => failThumb(el, e, retry) });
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

function photoThumb(photo, editable, alt) {
  const src = `/api/photos/${photo.id}/file?v=${encodeURIComponent(photo.edited_at || '')}`;
  const t = h('div.thumb',
    h('img', { src, loading: 'lazy', alt, onclick: () => viewer(src) }),
    editable ? h('button.del', {
      title: '삭제',
      onclick: async (e) => {
        e.stopPropagation();
        if (!confirm('이 사진을 삭제할까요?')) return;
        try { await api(`/api/photos/${photo.id}`, { method: 'DELETE' }); t.remove(); } catch (ex) { toast(ex.message, 'err'); }
      },
    }, '×') : null);
  return t;
}
function pendingThumb(blob) { return h('div.thumb.uploading', h('img', { src: URL.createObjectURL(blob), alt: '' })); }
function failThumb(el, e, retry) {
  el.className = 'thumb failed';
  el.onclick = () => { el.onclick = null; el.className = 'thumb uploading'; retry(); };
  toast(`전송 실패: ${e.message}`, 'err');
}

// 사진첩: 칸마다 한 장. 빈 칸을 누르면 그 칸부터 연속 촬영, 찍힌 칸을 누르면 메뉴
function albumSection(insp, editable, stampFor) {
  const grid = h('div.album');
  const slots = insp.slots.map((s) => ({ ...s, filled: s.photos.length > 0 }));
  const tiles = new Map();
  const photoSrc = (p) => `/api/photos/${p.id}/file?v=${encodeURIComponent(p.edited_at || '')}`;

  const paintTile = (s) => {
    const tile = tiles.get(s.id);
    const photo = s.photos[s.photos.length - 1];
    const src = s.localUrl || (photo && photoSrc(photo));
    tile.className = 'slot' + (src ? ' filled' : '') + (s.state ? ` ${s.state}` : '');
    tile.replaceChildren(
      h('div.slot-img', src ? h('img', { src, loading: 'lazy', alt: s.caption }) : h('span.slot-plus', editable ? '📷' : '사진 없음'),
        s.photos.length > 1 ? h('span.slot-count', `${s.photos.length}장`) : null),
      h('div.slot-cap', s.caption));
  };

  const startCamera = (startIndex) => Camera.openSequence({
    title: [insp.site_name, insp.equipment_name].filter(Boolean).join(' · '),
    slots,
    startIndex,
    stampLines: (s) => stampFor(s.caption),
    onShot: (s, blob, meta) => uploadTo(s, blob, meta),
  });

  // 칸에는 한 장만 둔다: 다시 찍으면 새 사진이 올라간 뒤 예전 사진을 지운다
  const uploadTo = (s, blob, meta) => {
    const replacing = s.photos.slice();
    s.localUrl = URL.createObjectURL(blob);
    s.filled = true;
    s.state = 'uploading';
    paintTile(s);
    Uploads.add({ url: `/api/slots/${s.id}/photos`, blob, fields: { taken_at: meta.taken_at, lat: meta.lat, lng: meta.lng },
      onDone: async (r) => {
        for (const p of replacing) await api(`/api/photos/${p.id}`, { method: 'DELETE' }).catch(() => {});
        s.photos = [{ id: r.id, edited_at: '' }];
        s.state = '';
        paintTile(s);
      },
      onFail: (e, retry) => {
        s.state = 'failed';
        paintTile(s);
        tiles.get(s.id).onclick = () => { s.state = 'uploading'; paintTile(s); bindTile(s); retry(); };
        toast(`전송 실패: ${e.message}`, 'err');
      } });
  };

  const menu = (s, i) => {
    const photo = s.photos[s.photos.length - 1];
    const src = s.localUrl || (photo && photoSrc(photo));
    const sheet = h('div.sheet-back', { onclick: (e) => { if (e.target === sheet) sheet.remove(); } },
      h('div.sheet',
        h('div.sheet-title', s.caption),
        src ? h('img.sheet-img', { src, alt: '' }) : null,
        editable ? [
          h('button.btn.sky', { onclick: () => { sheet.remove(); startCamera(i); } }, src ? '다시 찍기' : '이 칸부터 연속 촬영'),
          h('button.btn', { onclick: async () => {
            sheet.remove();
            const files = await Camera.nativeShot(true);
            if (files[0]) uploadTo(s, await resizeImage(files[0], { stamp: stampFor(s.caption) }), { taken_at: Camera.localIso() });
          } }, '앨범에서 고르기'),
          h('button.btn', { onclick: async () => {
            const cap = prompt('칸 이름 (엑셀 캡션)', s.caption);
            if (!cap || cap === s.caption) return;
            try { await api(`/api/slots/${s.id}`, { method: 'PUT', body: { caption: cap } }); s.caption = cap; paintTile(s); sheet.remove(); } catch (e) { toast(e.message, 'err'); }
          } }, '칸 이름 바꾸기'),
          photo ? h('button.btn.danger.ghost', { onclick: async () => {
            if (!confirm('이 칸의 사진을 지울까요?')) return;
            for (const p of s.photos) await api(`/api/photos/${p.id}`, { method: 'DELETE' }).catch(() => {});
            s.photos = []; s.filled = false; s.localUrl = null; s.thumb = null; paintTile(s); sheet.remove();
          } }, '사진 지우기') : null,
        ] : null,
        h('button.btn.ghost', { onclick: () => sheet.remove() }, '닫기')));
    document.body.append(sheet);
  };

  const bindTile = (s) => {
    const i = slots.indexOf(s);
    tiles.get(s.id).onclick = () => {
      if (editable && !s.filled) startCamera(i);
      else menu(s, i);
    };
  };

  for (const s of slots) {
    const tile = h('button.slot');
    tiles.set(s.id, tile);
    paintTile(s);
    bindTile(s);
    grid.append(tile);
  }
  const firstEmpty = () => Math.max(0, slots.findIndex((s) => !s.filled));
  return h('div',
    h('div.sec-row', h('h2.sec', `사진첩 (${slots.length}칸)`),
      editable ? h('button.btn.sky.small', { onclick: () => startCamera(firstEmpty()) }, '📷 연속 촬영') : null),
    grid);
}

function viewer(src) {
  const v = h('div.viewer', { onclick: () => v.remove() }, h('img', { src, alt: '' }), h('button', '닫기'));
  document.body.append(v);
}

boot();
