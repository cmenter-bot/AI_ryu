'use strict';
// 점검 양식: 점검표 항목(그룹 > 항목 > 결과 형식) + 사진첩 칸
const { db, RESULT_TYPES, LAYOUTS } = require('./db');
const { fail, int, num, str } = require('./http');

const RESULT_TYPE_NAMES = { ok_bad: '양호/불량', yes_no: '예/아니오', number: '숫자', date: '날짜', text: '글자' };
const LAYOUT_NAMES = { items: '항목별 사진', sheet2: '점검표 + 사진 2장', album6: '점검표 + 사진첩', steps3: '수시점검·장애처리 (단계 사진)' };

function loadTemplate(t) {
  t.items = db.prepare(`SELECT id, sort, group_name, name, result_type, unit, min, max
    FROM template_items WHERE template_id = ? ORDER BY sort, id`).all(t.id);
  t.slots = db.prepare('SELECT id, sort, caption FROM template_slots WHERE template_id = ? ORDER BY sort, id').all(t.id);
  return t;
}

function listTemplates({ all = false, projectId = null } = {}) {
  const where = [];
  const args = [];
  if (!all) where.push('t.active = 1');
  if (projectId) { where.push('(t.project_id = ? OR t.project_id IS NULL)'); args.push(projectId); }
  return db.prepare(`SELECT t.*, p.name AS project_name FROM templates t LEFT JOIN projects p ON p.id = t.project_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.project_id IS NULL, p.name, t.equipment_type, t.name`)
    .all(...args).map(loadTemplate);
}

function getTemplate(id) {
  const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
  return t ? loadTemplate(t) : null;
}

// 항목: 예전처럼 이름 문자열 배열도 받고, {group, name, result_type, unit, min, max} 객체도 받는다
function normalizeItems(items) {
  const out = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const it = typeof raw === 'string' ? { name: raw } : (raw || {});
    const name = str(it.name, 100);
    if (!name) continue;
    const resultType = str(it.result_type, 10) || 'ok_bad';
    if (!RESULT_TYPES.includes(resultType)) fail(400, `'${name}' 항목의 결과 형식이 올바르지 않습니다.`);
    const min = resultType === 'number' ? num(it.min) : null;
    const max = resultType === 'number' ? num(it.max) : null;
    if (min != null && max != null && min > max) fail(400, `'${name}' 항목의 최소값이 최대값보다 큽니다.`);
    out.push({
      group_name: str(it.group_name ?? it.group, 50),
      name,
      result_type: resultType,
      unit: resultType === 'number' ? str(it.unit, 20) : '',
      min, max,
    });
  }
  return out;
}

function normalizeSlots(slots) {
  return (Array.isArray(slots) ? slots : [])
    .map((s) => str(typeof s === 'string' ? s : s && s.caption, 100))
    .filter(Boolean);
}

function normalizeHeader(b, current = {}) {
  const pick = (k, fn) => (b[k] !== undefined ? fn(b[k]) : current[k]);
  const out = {
    name: pick('name', (v) => str(v, 100)),
    equipment_type: pick('equipment_type', (v) => str(v, 50)) ?? '',
    layout: pick('layout', (v) => str(v, 10)) || 'items',
    description: pick('description', (v) => str(v, 500)) ?? '',
    project_id: b.project_id !== undefined ? int(b.project_id) : (current.project_id ?? null),
    active: b.active !== undefined ? (b.active ? 1 : 0) : (current.active ?? 1),
  };
  if (!out.name) fail(400, '양식 이름을 입력하세요.');
  if (!LAYOUTS.includes(out.layout)) fail(400, '사진 배치 형식이 올바르지 않습니다.');
  if (out.project_id && !db.prepare('SELECT 1 FROM projects WHERE id = ?').get(out.project_id)) fail(400, '사업을 찾을 수 없습니다.');
  return out;
}

function replaceContents(templateId, items, slots) {
  if (!items.length && !slots.length) fail(400, '점검 항목이나 사진 칸을 1개 이상 입력하세요.');
  db.prepare('DELETE FROM template_items WHERE template_id = ?').run(templateId);
  db.prepare('DELETE FROM template_slots WHERE template_id = ?').run(templateId);
  const ins = db.prepare(`INSERT INTO template_items (template_id, sort, group_name, name, result_type, unit, min, max)
    VALUES (?,?,?,?,?,?,?,?)`);
  items.forEach((it, i) => ins.run(templateId, i + 1, it.group_name, it.name, it.result_type, it.unit, it.min, it.max));
  const insS = db.prepare('INSERT INTO template_slots (template_id, sort, caption) VALUES (?,?,?)');
  slots.forEach((c, i) => insS.run(templateId, i + 1, c));
}

function createTemplate(b) {
  const head = normalizeHeader(b);
  const r = db.prepare(`INSERT INTO templates (name, equipment_type, layout, description, project_id, active)
    VALUES (?,?,?,?,?,?)`).run(head.name, head.equipment_type, head.layout, head.description, head.project_id, head.active);
  const id = Number(r.lastInsertRowid);
  replaceContents(id, normalizeItems(b.items), normalizeSlots(b.slots));
  return id;
}

function updateTemplate(t, b) {
  const head = normalizeHeader(b, t);
  db.prepare(`UPDATE templates SET name = ?, equipment_type = ?, layout = ?, description = ?, project_id = ?, active = ?
    WHERE id = ?`).run(head.name, head.equipment_type, head.layout, head.description, head.project_id, head.active, t.id);
  if (b.items !== undefined || b.slots !== undefined) {
    replaceContents(t.id,
      b.items !== undefined ? normalizeItems(b.items) : t.items,
      b.slots !== undefined ? normalizeSlots(b.slots) : t.slots.map((s) => s.caption));
  }
}

// 다른 서버·사업으로 옮길 수 있는 파일 형식 (사업 연결은 빼고 내보냄)
const EXPORT_FORMAT = 'maru-template/1';
function exportTemplate(t) {
  return {
    format: EXPORT_FORMAT,
    name: t.name,
    equipment_type: t.equipment_type,
    layout: t.layout,
    description: t.description,
    items: t.items.map(({ group_name, name, result_type, unit, min, max }) => {
      const o = { group: group_name, name, result_type };
      if (result_type === 'number') Object.assign(o, { unit, min, max });
      return o;
    }),
    slots: t.slots.map((s) => s.caption),
  };
}

// 한 파일에 양식 1개 또는 {format, templates:[...]} 여러 개
function importTemplates(body, projectId) {
  const list = Array.isArray(body?.templates) ? body.templates : [body];
  if (!list.length || list.length > 100) fail(400, '가져올 양식이 없습니다.');
  for (const t of list) {
    if (!t || typeof t !== 'object') fail(400, '양식 파일 형식이 올바르지 않습니다.');
    if (t.format && t.format !== EXPORT_FORMAT) fail(400, '지원하지 않는 양식 파일입니다.');
  }
  return list.map((t) => createTemplate({ ...t, project_id: projectId ?? null, active: 1 }));
}

module.exports = {
  RESULT_TYPE_NAMES, LAYOUT_NAMES, listTemplates, getTemplate, createTemplate, updateTemplate,
  exportTemplate, importTemplates,
};
