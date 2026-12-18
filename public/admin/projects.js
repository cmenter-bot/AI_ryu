// maru 현장점검 — 사업·회차·지점 장비 대장 화면 (관리 웹)
'use strict';

const RESULT_STYLE_NAMES = { ox: '○ / ×', normal: '정상 / 이상' };

// ───── 사업 목록 ─────
async function projectsView(c) {
  const projects = await api('/api/projects?all=1');
  c.replaceChildren(
    h('div.page-head', h('h2', '사업 관리'), h('button.btn.primary', { onclick: () => editProject({}, (id) => { location.hash = `#/p/${id}`; }) }, '+ 사업 추가')),
    h('p.muted', { style: { marginTop: '-8px' } }, '발주처의 용역(사업)마다 지점·장비 대장과 점검 회차(분기 등)를 관리합니다.'),
    h('div.panel', h('table',
      h('thead', h('tr', h('th', '사업명'), h('th', '발주처'), h('th', '지점'), h('th', '장비'), h('th', '기간'), h('th', '상태'))),
      h('tbody', projects.length ? projects.map((p) => h('tr.click', { onclick: () => { location.hash = `#/p/${p.id}`; } },
        h('td', h('strong', p.name)), h('td', p.client), h('td.num', p.site_count), h('td.num', p.equipment_count),
        h('td', [p.start_date, p.end_date].filter(Boolean).join(' ~ ')),
        h('td', p.active ? '진행' : h('span.muted', '종료'))))
        : h('tr', h('td', { colSpan: 6, class: 'muted', style: { textAlign: 'center', padding: '40px' } }, '사업을 추가하세요.'))))));
}

function editProject(p, done) {
  formModal(p.id ? '사업 정보 수정' : '사업 추가', [
    h('label.field', h('span', '사업(용역)명'), h('input', { type: 'text', name: 'name', value: p.name || '', required: true, placeholder: '예: 2026년 ○○ 유지보수' })),
    h('label.field', h('span', '발주처'), h('input', { type: 'text', name: 'client', value: p.client || '' })),
    h('label.field', h('span', '출력물에 넣을 수행업체명'), h('input', { type: 'text', name: 'company', value: p.company || '' })),
    h('label.field', h('span', '점검 결과 표기'), h('select', { name: 'result_style', value: p.result_style || 'ox' },
      Object.entries(RESULT_STYLE_NAMES).map(([k, n]) => h('option', { value: k }, n)))),
    h('div', { style: { display: 'flex', gap: '8px' } },
      h('label.field', { style: { flex: 1 } }, h('span', '시작일'), h('input', { type: 'date', name: 'start_date', value: p.start_date || '' })),
      h('label.field', { style: { flex: 1 } }, h('span', '종료일'), h('input', { type: 'date', name: 'end_date', value: p.end_date || '' }))),
  ], async (v) => {
    const r = await api(p.id ? `/api/projects/${p.id}` : '/api/projects', { method: p.id ? 'PUT' : 'POST', body: v });
    done(p.id || r.id);
  });
}

// ───── 사업 상세: 회차 + 지점·장비 대장 ─────
async function projectView(c, id) {
  const [p, tpls] = await Promise.all([api(`/api/projects/${id}`), api(`/api/templates?project_id=${id}`)]);
  const reload = () => projectView(c, id);
  const eqCount = p.sites.reduce((n, s) => n + s.equipment.filter((e) => e.active).length, 0);

  const rounds = h('div.panel', { style: { marginBottom: '18px' } },
    h('div.filters', h('strong', { style: { flex: 1 } }, '점검 회차'),
      h('button.btn.small.primary', { onclick: () => formModal('회차 추가', [
        h('label.field', h('span', '회차 이름'), h('input', { type: 'text', name: 'name', required: true, placeholder: '예: 2026년 1분기 정기점검' })),
        h('label.field', h('span', '점검 종류'), h('select', { name: 'kind' }, h('option', { value: 'regular' }, '정기점검'), h('option', { value: 'emergency' }, '긴급보수'))),
        h('div', { style: { display: 'flex', gap: '8px' } },
          h('label.field', { style: { flex: 1 } }, h('span', '시작일'), h('input', { type: 'date', name: 'start_date' })),
          h('label.field', { style: { flex: 1 } }, h('span', '종료일'), h('input', { type: 'date', name: 'end_date' }))),
      ], async (v) => { const r = await api(`/api/projects/${id}/rounds`, { method: 'POST', body: v }); location.hash = `#/r/${r.id}`; }) }, '+ 회차 추가')),
    p.rounds.length ? h('table', h('tbody', p.rounds.map((r) => h('tr.click', { onclick: () => { location.hash = `#/r/${r.id}`; } },
      h('td', h('strong', r.name)), h('td', r.kind === 'emergency' ? '긴급보수' : '정기점검'),
      h('td', [r.start_date, r.end_date].filter(Boolean).join(' ~ ')),
      h('td', r.status === 'open' ? h('span.badge.draft', '진행 중') : h('span.badge.submitted', '마감'))))))
      : h('p.muted', { style: { padding: '0 14px 10px' } }, '회차가 없습니다. 분기 점검을 시작할 때 회차를 추가하세요.'));

  const eqRows = [];
  for (const s of p.sites) {
    eqRows.push(h('tr', { style: { background: '#f3f6f9' } },
      h('td', { colSpan: 4 }, h('strong', s.name), s.code ? h('span.muted', ` (${s.code})`) : null, s.address ? h('span.muted', `  ${s.address}`) : null,
        s.active ? null : h('span.badge', { style: { marginLeft: '8px' } }, '숨김')),
      h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
        h('button.btn.small', { onclick: () => editEquipment({}, s, tpls, reload) }, '+ 장비'), ' ',
        h('button.btn.small', { onclick: () => editSite(s, id, reload) }, '지점 수정'))));
    for (const e of s.equipment) {
      eqRows.push(h('tr', { style: e.active ? null : { opacity: 0.5 } },
        h('td', { style: { paddingLeft: '28px' } }, e.name), h('td', e.type), h('td', e.location),
        h('td', e.template_name ? e.template_name : h('span.badge.bad', '양식 없음')),
        h('td', { style: { textAlign: 'right' } }, h('button.btn.small', { onclick: () => editEquipment(e, s, tpls, reload) }, '수정'))));
    }
  }

  c.replaceChildren(
    h('div.page-head', h('a.btn', { href: '#/projects' }, '‹ 사업 목록'), h('h2', p.name),
      h('button.btn', { onclick: () => editProject(p, reload) }, '사업 정보 수정'),
      h('button.btn', { onclick: async () => { await api(`/api/projects/${id}`, { method: 'PUT', body: { active: !p.active } }); reload(); } }, p.active ? '사업 종료' : '다시 진행')),
    h('p.muted', { style: { marginTop: '-8px' } }, [p.client && `발주처 ${p.client}`, p.company && `수행 ${p.company}`, `결과 표기 ${RESULT_STYLE_NAMES[p.result_style]}`].filter(Boolean).join(' · ')),
    rounds,
    h('div.panel',
      h('div.filters', h('strong', { style: { flex: 1 } }, `지점·장비 대장 (지점 ${p.sites.length}곳, 장비 ${eqCount}대)`),
        h('a.btn.small', { href: '/api/equipment-form.xlsx' }, '엑셀 양식 받기'),
        h('button.btn.small.primary', { onclick: () => importEquipmentModal(id, reload) }, '엑셀로 올리기'),
        h('button.btn.small', { onclick: () => editSite({}, id, reload) }, '+ 지점')),
      p.sites.length ? h('table', h('thead', h('tr', h('th', '장비명'), h('th', '장비종류'), h('th', '설치위치'), h('th', '점검 양식'), h('th', ''))), h('tbody', eqRows))
        : h('p.muted', { style: { padding: '20px 14px', textAlign: 'center' } }, '장비 대장 엑셀을 올리거나 지점을 직접 추가하세요.')));
}

function editSite(s, projectId, done) {
  formModal(s.id ? '지점 수정' : '지점 추가', [
    h('label.field', h('span', '지점명'), h('input', { type: 'text', name: 'name', value: s.name || '', required: true })),
    h('label.field', h('span', '지점코드'), h('input', { type: 'text', name: 'code', value: s.code || '' })),
    h('label.field', h('span', '주소'), h('input', { type: 'text', name: 'address', value: s.address || '' })),
    s.id ? h('label.field', h('span', '상태'), h('select', { name: 'active', value: s.active ? '1' : '' }, h('option', { value: '1' }, '사용'), h('option', { value: '' }, '숨김'))) : null,
  ], async (v) => {
    if (v.active !== undefined) v.active = v.active === '1';
    await api(s.id ? `/api/sites/${s.id}` : '/api/sites', { method: s.id ? 'PUT' : 'POST', body: { ...v, project_id: projectId } });
    done();
  });
}

function editEquipment(e, site, tpls, done) {
  formModal(e.id ? '장비 수정' : `${site.name} 장비 추가`, [
    h('label.field', h('span', '장비명'), h('input', { type: 'text', name: 'name', value: e.name || '', required: true })),
    h('label.field', h('span', '장비종류 (같은 종류의 양식이 자동 연결됩니다)'), h('input', { type: 'text', name: 'type', value: e.type || '' })),
    h('label.field', h('span', '설치위치'), h('input', { type: 'text', name: 'location', value: e.location || '' })),
    h('div', { style: { display: 'flex', gap: '8px' } },
      h('label.field', { style: { flex: 1 } }, h('span', 'S/N'), h('input', { type: 'text', name: 'serial', value: e.serial || '' })),
      h('label.field', { style: { flex: 1 } }, h('span', '설치·교체연도'), h('input', { type: 'text', name: 'installed', value: e.installed || '' }))),
    h('label.field', h('span', '점검 양식'), h('select', { name: 'template_id', value: e.template_id || '' },
      h('option', { value: '' }, '(선택 안 함)'), tpls.map((t) => h('option', { value: t.id }, t.name)))),
    e.id ? h('label.field', h('span', '상태'), h('select', { name: 'active', value: e.active ? '1' : '' }, h('option', { value: '1' }, '사용'), h('option', { value: '' }, '숨김'))) : null,
  ], async (v) => {
    if (!v.template_id && !e.id) {
      const auto = tpls.find((t) => t.equipment_type && t.equipment_type === v.type);
      if (auto) v.template_id = auto.id;
    }
    if (v.active !== undefined) v.active = v.active === '1';
    await api(e.id ? `/api/equipment/${e.id}` : `/api/sites/${site.id}/equipment`, { method: e.id ? 'PUT' : 'POST', body: v });
    done();
  });
}

// 장비 대장 엑셀: 파일 고르기 → 미리보기 → 저장
function importEquipmentModal(projectId, done) {
  let file = null;
  const preview = h('div', { style: { maxHeight: '320px', overflow: 'auto' } });
  const err = h('div.error');
  const saveBtn = h('button.btn.primary', { disabled: true, onclick: async () => {
    saveBtn.disabled = true;
    try {
      const fd = new FormData(); fd.append('file', file);
      const r = await api(`/api/projects/${projectId}/equipment-import`, { method: 'POST', form: fd });
      toast(`지점 ${r.sites_added}곳 추가, 장비 ${r.equipment_added}대 추가, ${r.equipment_updated}대 갱신`);
      m.remove(); done();
    } catch (e) { err.textContent = e.message; saveBtn.disabled = false; }
  } }, '저장');
  const input = h('input', { type: 'file', accept: '.xlsx', onchange: async (e) => {
    file = e.target.files[0];
    err.textContent = ''; preview.replaceChildren(); saveBtn.disabled = true;
    if (!file) return;
    try {
      const fd = new FormData(); fd.append('file', file);
      const r = await api(`/api/projects/${projectId}/equipment-import?dry=1`, { method: 'POST', form: fd });
      preview.replaceChildren(
        h('p', `'${r.sheet}' 시트에서 장비 ${r.rows.length}대를 읽었습니다. 맞는지 확인하고 저장하세요.`),
        h('table', h('thead', h('tr', ['지점', '장비명', '종류', '설치위치'].map((t) => h('th', t)))),
          h('tbody', r.rows.map((x) => h('tr', h('td', x.site), h('td', x.name), h('td', x.type), h('td', x.location))))));
      saveBtn.disabled = false;
    } catch (ex) { err.textContent = ex.message; }
  } });
  const m = modal('장비 대장 엑셀 올리기', h('div',
    h('p.muted', { style: { fontSize: '13px' } }, "머리글에 '지점명'과 '장비명' 열이 있으면 됩니다. 장비종류·설치위치·주소·지점코드·S/N·설치연도 열도 있으면 함께 읽습니다. 같은 장비를 다시 올리면 새로 만들지 않고 고칩니다."),
    h('label.field', input), preview, err), [h('button.btn', { onclick: () => m.remove() }, '취소'), saveBtn]);
  m.querySelector('.modal').style.maxWidth = '720px';
}

// ───── 회차 현황판 ─────
// 장비 상태: 미착수 → 작성중 → 제출(확인 전) → 확인완료
function eqState(list) {
  if (!list.length) return 'todo';
  if (list.some((i) => i.status === 'draft')) return 'draft';
  return list.every((i) => i.confirmed_at) ? 'confirmed' : 'submitted';
}
const boardView = { filter: '', tab: 'board' };

async function roundView(c, id) {
  const [{ round, summary, sites }, issues] = await Promise.all([api(`/api/rounds/${id}/board`), api(`/api/rounds/${id}/issues`)]);
  const reload = () => roundView(c, id);
  const all = sites.flatMap((s) => [...s.inspections, ...s.equipment.flatMap((e) => e.inspections)]);
  const ids = all.map((i) => i.id);
  const toConfirm = all.filter((i) => i.status === 'submitted' && !i.confirmed_at);
  const selected = new Set();

  const confirmIds = async (list) => {
    if (!list.length) return;
    if (!confirm(`점검 ${list.length}건을 확인완료로 바꿀까요? 확인완료된 점검은 확인을 취소하기 전까지 고칠 수 없습니다.`)) return;
    try { const r = await api(`/api/rounds/${id}/confirm`, { method: 'POST', body: { ids: list } }); toast(`${r.confirmed}건을 확인완료로 바꿨습니다.`); reload(); } catch (e) { toast(e.message, 'err'); }
  };
  const bar = h('div.bar.hidden');
  const updateBar = () => {
    bar.classList.toggle('hidden', selected.size === 0);
    bar.replaceChildren(h('strong', `${selected.size}건 선택`),
      h('button.btn.small.good', { onclick: () => confirmIds([...selected]) }, '선택한 점검 확인완료'),
      h('button.btn.small', { onclick: () => downloadExcel([...selected]) }, '선택한 점검 엑셀'));
  };

  const cell = (list) => {
    if (!list.length) return h('span.muted', '미착수');
    return list.map((i) => h('span', { style: { marginRight: '10px', whiteSpace: 'nowrap' } },
      i.status === 'submitted' && !i.confirmed_at
        ? h('input', { type: 'checkbox', style: { marginRight: '4px', verticalAlign: 'middle' }, onchange: (e) => { e.target.checked ? selected.add(i.id) : selected.delete(i.id); updateBar(); } }) : null,
      h('a', { href: `#/i/${i.id}`, style: { textDecoration: 'none' } },
        statusBadge(i), ' ',
        h('span', { style: { fontSize: '13px' } }, `${i.inspect_date} ${i.inspector_name}`),
        i.bad_count ? h('span.badge.bad', { style: { marginLeft: '4px' } }, `불량 ${i.bad_count}`) : null)));
  };
  const f = boardView.filter;
  const show = (list) => !f || (f === 'bad' ? list.some((i) => i.bad_count) : eqState(list) === f);
  const rows = [];
  for (const s of sites) {
    const eqRows = s.equipment.filter((e) => show(e.inspections))
      .map((e) => h('tr', h('td', { style: { paddingLeft: '28px' } }, e.name), h('td', e.type), h('td', cell(e.inspections))));
    const siteOwn = s.inspections.length && show(s.inspections);
    if (!eqRows.length && !siteOwn) continue;
    rows.push(h('tr', { style: { background: '#f3f6f9' } }, h('td', { colSpan: 3 }, h('strong', s.name), s.code ? h('span.muted', ` (${s.code})`) : null,
      siteOwn ? h('span', { style: { marginLeft: '10px' } }, cell(s.inspections)) : null)));
    rows.push(...eqRows);
  }
  const chip = (key, label) => h('button.chip' + (boardView.filter === key ? '.on' : ''), { onclick: () => { boardView.filter = key; reload(); } }, label);
  const chips = h('div.chips', chip('', `전체 ${summary.equipment}`), chip('todo', `미착수 ${summary.todo}`), chip('draft', `작성중 ${summary.draft}`),
    chip('submitted', `확인 전 ${summary.done - summary.confirmed}`), chip('confirmed', `확인완료 ${summary.confirmed}`), chip('bad', '불량 있음'),
    toConfirm.length ? h('button.btn.small.good', { style: { marginLeft: 'auto' }, onclick: () => confirmIds(toConfirm.map((i) => i.id)) }, `제출된 ${toConfirm.length}건 모두 확인완료`) : null);

  const tab = (key, label) => h('button.chip' + (boardView.tab === key ? '.on' : ''), { onclick: () => { boardView.tab = key; reload(); } }, label);
  const tabs = h('div', { style: { display: 'flex', gap: '6px', marginBottom: '10px' } }, tab('board', '장비별 현황'), tab('issues', `불량·범위 밖 항목 ${issues.length}`));

  const fmtVal = (x) => (x.result_type === 'number' ? `${x.value}${x.unit || ''}` + (x.min != null || x.max != null ? ` (정상 ${x.min ?? ''}~${x.max ?? ''}${x.unit || ''})` : '') : x.result);
  const issuePanel = h('div.panel', issues.length ? h('table',
    h('thead', h('tr', h('th', '지점 · 장비'), h('th', '항목'), h('th', '결과'), h('th', '조치·비고'), h('th', '점검'))),
    h('tbody', issues.map((x) => h('tr.click', { onclick: () => { location.hash = `#/i/${x.inspection_id}`; } },
      h('td', h('strong', x.site_name), x.equipment_name ? h('div.muted', { style: { fontSize: '12px' } }, x.equipment_name) : null),
      h('td', x.group_name ? h('div.muted', { style: { fontSize: '12px' } }, x.group_name) : null, x.name),
      h('td', h('span.issue-val', fmtVal(x))),
      h('td', x.note || h('span.muted', '없음')),
      h('td', statusBadge(x), h('div.muted', { style: { fontSize: '12px' } }, `${x.inspect_date} ${x.inspector_name}`))))))
    : h('p.muted', { style: { padding: '20px', textAlign: 'center' } }, '불량이나 정상 범위를 벗어난 항목이 없습니다.'));

  const pct = summary.equipment ? Math.round((summary.done / summary.equipment) * 100) : 0;
  c.replaceChildren(
    h('div.page-head', h('a.btn', { href: `#/p/${round.project_id}` }, `‹ ${round.project_name}`), h('h2', round.name),
      ids.length ? h('button.btn', { onclick: () => downloadExcel(ids) }, '이 회차 엑셀 저장') : null,
      h('button.btn', { onclick: async () => { await api(`/api/rounds/${id}`, { method: 'PUT', body: { status: round.status === 'open' ? 'closed' : 'open' } }); reload(); } },
        round.status === 'open' ? '회차 마감' : '다시 열기')),
    h('div.panel', { style: { padding: '14px 16px', marginBottom: '14px', display: 'flex', gap: '24px', flexWrap: 'wrap', alignItems: 'center' } },
      h('div', h('div.info-k', '진행률'), h('strong', { style: { fontSize: '22px' } }, `${pct}%`)),
      h('div', h('div.info-k', '장비'), h('strong', `${summary.equipment}대`)),
      h('div', h('div.info-k', '제출'), h('strong', `${summary.done}`)),
      h('div', h('div.info-k', '확인완료'), h('strong', `${summary.confirmed}`)),
      h('div', h('div.info-k', '작성중'), h('strong', `${summary.draft}`)),
      h('div', h('div.info-k', '미착수'), h('strong', `${summary.todo}`)),
      h('div', h('div.info-k', '불량·범위 밖'), h('strong', { style: { color: issues.length ? 'var(--bad)' : '' } }, `${issues.length}`)),
      h('div', h('div.info-k', '상태'), round.status === 'open' ? h('span.badge.draft', '진행 중') : h('span.badge.submitted', '마감'))),
    tabs,
    boardView.tab === 'issues' ? issuePanel
      : h('div.panel', chips, bar, sites.length ? (rows.length ? h('table', h('thead', h('tr', h('th', '장비'), h('th', '종류'), h('th', '점검'))), h('tbody', rows))
        : h('p.muted', { style: { padding: '20px', textAlign: 'center' } }, '조건에 맞는 장비가 없습니다.'))
        : h('p.muted', { style: { padding: '20px', textAlign: 'center' } }, '이 사업에 지점·장비가 없습니다.')));
}
