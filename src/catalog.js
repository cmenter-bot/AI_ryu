'use strict';
// 사업(용역) · 회차 · 지점 장비 대장 · 장비 대장 엑셀 올리기
const ExcelJS = require('exceljs');
const { db } = require('./db');
const { fail, int, str, isDate, OFFICE, auth, tx } = require('./http');

const optDate = (v) => { const s = str(v, 10); if (s && !isDate(s)) fail(400, '날짜 형식이 올바르지 않습니다.'); return s; };

// ───── 사업 ─────
function projectBody(b, cur = {}) {
  const pick = (k, fn, dflt = '') => (b[k] !== undefined ? fn(b[k]) : (cur[k] ?? dflt));
  const out = {
    client: pick('client', (v) => str(v, 100)),
    name: pick('name', (v) => str(v, 200)),
    company: pick('company', (v) => str(v, 100)),
    result_style: pick('result_style', (v) => str(v, 10), 'ox'),
    start_date: pick('start_date', optDate),
    end_date: pick('end_date', optDate),
    memo: pick('memo', (v) => str(v, 2000)),
    active: b.active !== undefined ? (b.active ? 1 : 0) : (cur.active ?? 1),
  };
  if (!out.name) fail(400, '사업명을 입력하세요.');
  if (!['ox', 'normal'].includes(out.result_style)) fail(400, '결과 표기 방식이 올바르지 않습니다.');
  return out;
}

// ───── 장비 대장 엑셀 ─────
// 머리글 이름(띄어쓰기 무시)으로 열을 찾는다. 앞에 있는 이름이 우선.
const HEADERS = {
  site: ['지점명', '지점', '설치장소', '현장명', '관측소', '관측소명'],
  code: ['지점코드', '코드', '관측소코드'],
  address: ['주소', '설치위치주소', '설치주소', '소재지'],
  name: ['장비명', '장비', '명칭'],
  type: ['장비종류', '종류', '구분'],
  location: ['설치위치', '위치'],
  serial: ['S/N', 'SN', '시리얼', '일련번호', '제조번호'],
  installed: ['설치연도', '설치년도', '교체연도', '설치일', '설치일자'],
};
const norm = (v) => String(v ?? '').replace(/\s+/g, '').toUpperCase();

function cellText(cell) {
  const v = cell.value;
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t) => t.text).join('').trim();
    if (v.text != null) return String(v.text).trim();
    if (v.result != null) return String(v.result).trim();
    return '';
  }
  return String(v).trim();
}

function findColumns(ws) {
  for (let r = 1; r <= Math.min(ws.rowCount, 15); r++) {
    const row = ws.getRow(r);
    const cols = {};
    const used = new Set();
    for (const [key, names] of Object.entries(HEADERS)) {
      for (const n of names) {
        let hit = null;
        row.eachCell((cell, c) => { if (!hit && !used.has(c) && norm(cellText(cell)) === norm(n)) hit = c; });
        if (hit) { cols[key] = hit; used.add(hit); break; }
      }
    }
    if (cols.site && cols.name) return { headerRow: r, cols };
  }
  return null;
}

async function parseEquipmentSheet(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { fail(400, '엑셀(.xlsx) 파일을 읽을 수 없습니다.'); }
  for (const ws of wb.worksheets) {
    const found = findColumns(ws);
    if (!found) continue;
    const { headerRow, cols } = found;
    const rows = [];
    let lastSite = { site: '', code: '', address: '' };
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const get = (k) => (cols[k] ? cellText(row.getCell(cols[k])) : '');
      const rec = Object.fromEntries(Object.keys(HEADERS).map((k) => [k, get(k)]));
      if (!rec.name && !rec.site) continue;
      // 병합된 지점명 칸: 비어 있으면 위의 지점을 이어 씀
      if (rec.site) lastSite = { site: rec.site, code: rec.code, address: rec.address };
      else Object.assign(rec, { site: lastSite.site, code: rec.code || lastSite.code, address: rec.address || lastSite.address });
      if (!rec.name) continue;
      rows.push({ row: r, ...rec });
    }
    return { sheet: ws.name, rows };
  }
  fail(400, "머리글에 '지점명'과 '장비명' 열이 있는 시트를 찾지 못했습니다.");
}

function importEquipment(projectId, rows) {
  const stats = { sites_added: 0, equipment_added: 0, equipment_updated: 0 };
  const tplByType = new Map(db.prepare(`SELECT equipment_type, id FROM templates
    WHERE active = 1 AND equipment_type <> '' AND (project_id = ? OR project_id IS NULL)
    ORDER BY project_id IS NULL DESC, id`).all(projectId).map((t) => [t.equipment_type, t.id]));  // 사업 전용 양식이 나중에 덮어써서 우선
  const findSite = db.prepare('SELECT * FROM sites WHERE project_id = ? AND name = ?');
  const addSite = db.prepare('INSERT INTO sites (project_id, name, code, address, client, sort) VALUES (?,?,?,?,?,?)');
  const updSite = db.prepare(`UPDATE sites SET code = CASE WHEN ? <> '' THEN ? ELSE code END,
    address = CASE WHEN ? <> '' THEN ? ELSE address END WHERE id = ?`);
  const findEq = db.prepare('SELECT * FROM equipment WHERE site_id = ? AND name = ? AND location = ?');
  const addEq = db.prepare(`INSERT INTO equipment (site_id, name, type, location, serial, installed, template_id, sort)
    VALUES (?,?,?,?,?,?,?,?)`);
  const updEq = db.prepare(`UPDATE equipment SET type = ?, serial = ?, installed = ?, active = 1,
    template_id = COALESCE(template_id, ?) WHERE id = ?`);
  const client = db.prepare('SELECT client FROM projects WHERE id = ?').get(projectId)?.client || '';
  let siteSort = db.prepare('SELECT COALESCE(MAX(sort),0) AS s FROM sites WHERE project_id = ?').get(projectId).s;
  const eqSort = new Map();
  for (const r of rows) {
    const siteName = str(r.site, 100);
    const name = str(r.name, 100);
    if (!siteName || !name) continue;
    let site = findSite.get(projectId, siteName);
    if (!site) {
      const res = addSite.run(projectId, siteName, str(r.code, 30), str(r.address, 200), client, ++siteSort);
      site = { id: Number(res.lastInsertRowid) };
      stats.sites_added++;
    } else {
      updSite.run(str(r.code, 30), str(r.code, 30), str(r.address, 200), str(r.address, 200), site.id);
    }
    const type = str(r.type, 50);
    const location = str(r.location, 200);
    const tplId = tplByType.get(type) ?? null;
    const ex = findEq.get(site.id, name, location);
    if (ex) {
      updEq.run(type, str(r.serial, 50), str(r.installed, 20), tplId, ex.id);
      stats.equipment_updated++;
    } else {
      if (!eqSort.has(site.id)) eqSort.set(site.id, db.prepare('SELECT COALESCE(MAX(sort),0) AS s FROM equipment WHERE site_id = ?').get(site.id).s);
      const s = eqSort.get(site.id) + 1; eqSort.set(site.id, s);
      addEq.run(site.id, name, type, location, str(r.serial, 50), str(r.installed, 20), tplId, s);
      stats.equipment_added++;
    }
  }
  return stats;
}

async function equipmentFormWorkbook() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('장비대장');
  ws.columns = [
    { header: '지점명', width: 16 }, { header: '지점코드', width: 10 }, { header: '주소', width: 34 },
    { header: '장비명', width: 22 }, { header: '장비종류', width: 14 }, { header: '설치위치', width: 20 },
    { header: 'S/N', width: 14 }, { header: '설치연도', width: 10 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDE6F0' } };
  ws.addRow(['(예) ○○지점', '', '○○군 ○○면 ○○리', '강우량계', '우량계', '관측소 옥상', '', '2023']);
  ws.addRow(['', '', '', '적설계', '적설계', '관측소 마당', '', '2023']);
  ws.getCell('A5').value = '※ 지점명이 비어 있으면 바로 위 지점의 장비로 등록됩니다. 예시 줄은 지우고 쓰세요.';
  return wb;
}

// 회차 현황: 지점 > 장비마다 그 회차 점검 상태
function roundBoard(round) {
  const sites = db.prepare('SELECT id, name, code, address FROM sites WHERE project_id = ? AND active = 1 ORDER BY sort, name').all(round.project_id);
  const eqs = db.prepare(`SELECT e.id, e.name, e.type, e.location, e.template_id, t.name AS template_name
    FROM equipment e LEFT JOIN templates t ON t.id = e.template_id WHERE e.site_id = ? AND e.active = 1 ORDER BY e.sort, e.id`);
  const insps = db.prepare(`SELECT i.id, i.site_id, i.equipment_id, i.status, i.confirmed_at, i.inspect_date, i.inspector_id, u.name AS inspector_name,
      (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = i.id AND it.result = '불량') AS bad_count
    FROM inspections i JOIN users u ON u.id = i.inspector_id WHERE i.round_id = ? ORDER BY i.id`).all(round.id);
  const byEq = new Map();
  const bySite = new Map();
  for (const i of insps) {
    if (i.equipment_id) byEq.set(i.equipment_id, [...(byEq.get(i.equipment_id) || []), i]);
    else bySite.set(i.site_id, [...(bySite.get(i.site_id) || []), i]);
  }
  const summary = { equipment: 0, done: 0, draft: 0, todo: 0, confirmed: 0 };
  for (const s of sites) {
    s.inspections = bySite.get(s.id) || [];
    s.equipment = eqs.all(s.id).map((e) => {
      e.inspections = byEq.get(e.id) || [];
      summary.equipment++;
      if (!e.inspections.length) summary.todo++;
      else if (e.inspections.every((i) => i.status === 'submitted')) {
        summary.done++;
        if (e.inspections.every((i) => i.confirmed_at)) summary.confirmed++;
      }
      else summary.draft++;
      return e;
    });
  }
  return { round, summary, sites };
}

// 대시보드: 진행 중인 정기 회차마다 점검이 끝나지 않은 지점
function dashboard() {
  const rounds = db.prepare(`SELECT r.*, p.name AS project_name, p.client FROM rounds r JOIN projects p ON p.id = r.project_id
    WHERE r.status = 'open' AND p.active = 1 AND r.kind = 'regular' ORDER BY p.id DESC, r.id DESC`).all();
  const state = (list) => (!list.length ? 'todo' : list.some((i) => i.status === 'draft') ? 'draft' : list.every((i) => i.confirmed_at) ? 'confirmed' : 'submitted');
  return rounds.map((round) => {
    const { summary, sites } = roundBoard(round);
    const withEq = sites.filter((s) => s.equipment.length);
    const pending = [];
    let doneSites = 0;
    for (const s of withEq) {
      const left = s.equipment.map((e) => ({ id: e.id, name: e.name, state: state(e.inspections),
        inspector: e.inspections.find((i) => i.status === 'draft')?.inspector_name || '', inspection_id: e.inspections[0]?.id || null }))
        .filter((e) => e.state === 'todo' || e.state === 'draft');
      if (!left.length) { doneSites++; continue; }
      pending.push({ id: s.id, name: s.name, code: s.code, address: s.address, total: s.equipment.length, left,
        state: left.every((e) => e.state === 'todo') && left.length === s.equipment.length ? 'todo' : 'partial' });
    }
    const issues = db.prepare(`SELECT COUNT(*) AS n FROM inspection_items it JOIN inspections i ON i.id = it.inspection_id
      WHERE i.round_id = ? AND it.result = '불량'`).get(round.id).n;
    const unconfirmed = db.prepare("SELECT COUNT(*) AS n FROM inspections WHERE round_id = ? AND status = 'submitted' AND confirmed_at IS NULL").get(round.id).n;
    return { round: { id: round.id, name: round.name, start_date: round.start_date, end_date: round.end_date },
      project: { id: round.project_id, name: round.project_name, client: round.client },
      summary, sites: { total: withEq.length, done: doneSites, pending: pending.length }, pending, issues, unconfirmed };
  });
}

function mount(app, upload) {
  const office = auth(...OFFICE);

  app.get('/api/dashboard', office, (_req, res) => res.json(dashboard()));

  app.get('/api/projects', auth(), (req, res) => {
    const all = req.query.all === '1' && OFFICE.includes(req.user.role);
    res.json(db.prepare(`SELECT p.*,
        (SELECT COUNT(*) FROM sites s WHERE s.project_id = p.id AND s.active = 1) AS site_count,
        (SELECT COUNT(*) FROM equipment e JOIN sites s ON s.id = e.site_id WHERE s.project_id = p.id AND e.active = 1 AND s.active = 1) AS equipment_count
      FROM projects p ${all ? '' : 'WHERE p.active = 1'} ORDER BY p.active DESC, p.id DESC`).all());
  });
  app.post('/api/projects', office, (req, res) => {
    const p = projectBody(req.body || {});
    const r = db.prepare(`INSERT INTO projects (client, name, company, result_style, start_date, end_date, memo, active)
      VALUES (?,?,?,?,?,?,?,?)`).run(p.client, p.name, p.company, p.result_style, p.start_date, p.end_date, p.memo, p.active);
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.get('/api/projects/:id', auth(), (req, res) => {
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(int(req.params.id));
    if (!p) fail(404, '사업을 찾을 수 없습니다.');
    p.rounds = db.prepare('SELECT * FROM rounds WHERE project_id = ? ORDER BY id DESC').all(p.id);
    p.sites = db.prepare('SELECT * FROM sites WHERE project_id = ? ORDER BY active DESC, sort, name').all(p.id);
    const eq = db.prepare(`SELECT e.*, t.name AS template_name FROM equipment e LEFT JOIN templates t ON t.id = e.template_id
      WHERE e.site_id = ? ORDER BY e.active DESC, e.sort, e.id`);
    for (const s of p.sites) s.equipment = eq.all(s.id);
    res.json(p);
  });
  app.put('/api/projects/:id', office, (req, res) => {
    const cur = db.prepare('SELECT * FROM projects WHERE id = ?').get(int(req.params.id));
    if (!cur) fail(404, '사업을 찾을 수 없습니다.');
    const p = projectBody(req.body || {}, cur);
    db.prepare(`UPDATE projects SET client = ?, name = ?, company = ?, result_style = ?, start_date = ?, end_date = ?, memo = ?, active = ?
      WHERE id = ?`).run(p.client, p.name, p.company, p.result_style, p.start_date, p.end_date, p.memo, p.active, cur.id);
    if (req.body?.client !== undefined) db.prepare('UPDATE sites SET client = ? WHERE project_id = ?').run(p.client, cur.id);
    res.json({ ok: true });
  });

  // 장비 대장 엑셀: ?dry=1 이면 저장하지 않고 읽은 내용만 돌려줌 (미리보기)
  app.post('/api/projects/:id/equipment-import', office, upload.single('file'), async (req, res) => {
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(int(req.params.id));
    if (!p) fail(404, '사업을 찾을 수 없습니다.');
    if (!req.file) fail(400, '엑셀 파일을 올려 주세요.');
    const parsed = await parseEquipmentSheet(req.file.buffer);
    if (!parsed.rows.length) fail(400, `'${parsed.sheet}' 시트에 장비 줄이 없습니다.`);
    if (req.query.dry === '1') return res.json({ ...parsed, saved: false });
    const stats = tx(db, () => importEquipment(p.id, parsed.rows));
    res.json({ sheet: parsed.sheet, count: parsed.rows.length, saved: true, ...stats });
  });
  app.get('/api/equipment-form.xlsx', office, async (_req, res) => {
    const wb = await equipmentFormWorkbook();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="equipment.xlsx"; filename*=UTF-8''${encodeURIComponent('장비대장_양식.xlsx')}`);
    await wb.xlsx.write(res);
    res.end();
  });

  // ───── 회차 ─────
  app.post('/api/projects/:id/rounds', office, (req, res) => {
    const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(int(req.params.id));
    if (!p) fail(404, '사업을 찾을 수 없습니다.');
    const b = req.body || {};
    const name = str(b.name, 100);
    if (!name) fail(400, '회차 이름을 입력하세요. 예: 2026년 1분기 정기점검');
    const kind = str(b.kind, 10) || 'regular';
    if (!['regular', 'emergency'].includes(kind)) fail(400, '점검 종류가 올바르지 않습니다.');
    const r = db.prepare('INSERT INTO rounds (project_id, name, kind, start_date, end_date) VALUES (?,?,?,?,?)')
      .run(p.id, name, kind, optDate(b.start_date), optDate(b.end_date));
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.get('/api/rounds', auth(), (req, res) => {
    // 현장 앱: 진행 중인 회차 목록
    res.json(db.prepare(`SELECT r.*, p.name AS project_name, p.client FROM rounds r JOIN projects p ON p.id = r.project_id
      WHERE r.status = 'open' AND p.active = 1 ORDER BY r.id DESC`).all());
  });
  app.put('/api/rounds/:id', office, (req, res) => {
    const cur = db.prepare('SELECT * FROM rounds WHERE id = ?').get(int(req.params.id));
    if (!cur) fail(404, '회차를 찾을 수 없습니다.');
    const b = req.body || {};
    const name = b.name !== undefined ? str(b.name, 100) : cur.name;
    if (!name) fail(400, '회차 이름을 입력하세요.');
    const status = b.status !== undefined ? str(b.status, 10) : cur.status;
    if (!['open', 'closed'].includes(status)) fail(400, '상태가 올바르지 않습니다.');
    db.prepare('UPDATE rounds SET name = ?, start_date = ?, end_date = ?, status = ? WHERE id = ?').run(
      name, b.start_date !== undefined ? optDate(b.start_date) : cur.start_date,
      b.end_date !== undefined ? optDate(b.end_date) : cur.end_date, status, cur.id);
    res.json({ ok: true });
  });
  app.get('/api/rounds/:id/board', auth(), (req, res) => {
    const round = db.prepare(`SELECT r.*, p.name AS project_name, p.client, p.result_style FROM rounds r JOIN projects p ON p.id = r.project_id
      WHERE r.id = ?`).get(int(req.params.id));
    if (!round) fail(404, '회차를 찾을 수 없습니다.');
    res.json(roundBoard(round));
  });

  // ───── 장비 ─────
  const eqBody = (b, cur = {}) => {
    const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) : (cur[k] ?? ''));
    const out = {
      name: pick('name', 100), type: pick('type', 50), location: pick('location', 200),
      serial: pick('serial', 50), installed: pick('installed', 20),
      template_id: b.template_id !== undefined ? (int(b.template_id) || null) : (cur.template_id ?? null),
      active: b.active !== undefined ? (b.active ? 1 : 0) : (cur.active ?? 1),
    };
    if (!out.name) fail(400, '장비명을 입력하세요.');
    if (out.template_id && !db.prepare('SELECT 1 FROM templates WHERE id = ?').get(out.template_id)) fail(400, '양식을 찾을 수 없습니다.');
    return out;
  };
  app.get('/api/sites/:id/equipment', auth(), (req, res) => {
    res.json(db.prepare(`SELECT e.*, t.name AS template_name FROM equipment e LEFT JOIN templates t ON t.id = e.template_id
      WHERE e.site_id = ? AND e.active = 1 ORDER BY e.sort, e.id`).all(int(req.params.id)));
  });
  app.post('/api/sites/:id/equipment', office, (req, res) => {
    const site = db.prepare('SELECT * FROM sites WHERE id = ?').get(int(req.params.id));
    if (!site) fail(404, '현장을 찾을 수 없습니다.');
    const e = eqBody(req.body || {});
    const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM equipment WHERE site_id = ?').get(site.id).s;
    const r = db.prepare(`INSERT INTO equipment (site_id, name, type, location, serial, installed, template_id, sort, active)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(site.id, e.name, e.type, e.location, e.serial, e.installed, e.template_id, sort, e.active);
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.put('/api/equipment/:id', office, (req, res) => {
    const cur = db.prepare('SELECT * FROM equipment WHERE id = ?').get(int(req.params.id));
    if (!cur) fail(404, '장비를 찾을 수 없습니다.');
    const e = eqBody(req.body || {}, cur);
    db.prepare(`UPDATE equipment SET name = ?, type = ?, location = ?, serial = ?, installed = ?, template_id = ?, active = ?
      WHERE id = ?`).run(e.name, e.type, e.location, e.serial, e.installed, e.template_id, e.active, cur.id);
    res.json({ ok: true });
  });
}

module.exports = { mount, parseEquipmentSheet, importEquipment };
