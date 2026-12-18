'use strict';
// 사업별 회사 원본 엑셀 양식: 올리기 · 양식 지도 · 회차 내용으로 채워 내려받기
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const { db, DATA_DIR, UPLOAD_DIR } = require('./db');
const { fail, int, str, OFFICE, auth } = require('./http');
const { fillForm, checkMap } = require('./formfill');

const FORM_DIR = path.join(DATA_DIR, 'forms');
fs.mkdirSync(FORM_DIR, { recursive: true });
// 원본 양식은 사진이 들어 있으면 수백 MB라 디스크에 바로 받는다
const formUpload = multer({
  storage: multer.diskStorage({ destination: FORM_DIR, filename: (_q, _f, cb) => cb(null, `up-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`) }),
  limits: { fileSize: 400 * 1024 * 1024, files: 2 },
});

const getForm = (id) => db.prepare('SELECT * FROM forms WHERE id = ?').get(id);
const formPath = (f) => path.join(FORM_DIR, path.basename(f.file));
const isMacro = (name) => /\.xlsm$/i.test(name);

function parseMap(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { fail(400, '양식 지도(JSON)를 읽을 수 없습니다. 형식을 확인하세요.'); }
}
function takeUpload(file) {
  if (!/\.xls[xm]$/i.test(file.originalname)) { fs.rm(file.path, { force: true }, () => {}); fail(400, '엑셀 파일(.xlsx 또는 .xlsm)만 올릴 수 있습니다.'); }
  const name = `form-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${isMacro(file.originalname) ? '.xlsm' : '.xlsx'}`;
  fs.renameSync(file.path, path.join(FORM_DIR, name));
  return name;
}
// 엑셀 파일로 열리는지, 지도가 원본과 맞는지
async function validate(filePath, map) {
  let errors;
  try { errors = await checkMap(fs.readFileSync(filePath), map || { format: 'maru-form/1' }); } catch { return ['엑셀 파일을 열 수 없습니다. 원본 .xlsx/.xlsm 파일인지 확인하세요.']; }
  return map ? errors : [];
}
const fileName = (f) => Buffer.from(f.originalname, 'latin1').toString('utf8');
function cleanup(req) { for (const list of Object.values(req.files || {})) for (const f of list) fs.rm(f.path, { force: true }, () => {}); }

// 회차의 점검을 채우기 엔진이 쓰는 모양으로 모은다
function roundData(round, include, withPhotos) {
  const proj = db.prepare('SELECT * FROM projects WHERE id = ?').get(round.project_id);
  const where = include === 'all' ? '' : include === 'confirmed' ? 'AND i.confirmed_at IS NOT NULL' : "AND i.status = 'submitted'";
  const rows = db.prepare(`SELECT i.*, s.name AS site_name, s.address AS site_address, s.code AS site_code, u.name AS inspector_name,
      e.name AS equipment_name, e.type AS equipment_type, e.location AS equipment_location, e.serial AS equipment_serial, t.equipment_type AS template_type
    FROM inspections i JOIN sites s ON s.id = i.site_id JOIN users u ON u.id = i.inspector_id
    LEFT JOIN equipment e ON e.id = i.equipment_id LEFT JOIN templates t ON t.id = i.template_id
    WHERE i.round_id = ? ${where} ORDER BY s.sort, s.name, e.sort, i.id`).all(round.id);
  const items = db.prepare('SELECT * FROM inspection_items WHERE inspection_id = ? ORDER BY sort, id');
  const slots = db.prepare('SELECT * FROM inspection_slots WHERE inspection_id = ? ORDER BY sort, id');
  const photo = db.prepare('SELECT * FROM photos WHERE slot_id = ? ORDER BY sort DESC, id DESC LIMIT 1');
  const inspections = rows.map((r) => {
    const vars = { site: r.site_name, date: r.inspect_date, equipment: r.equipment_name || '', inspector: r.inspector_name, memo: r.memo,
      location: r.equipment_location || '', address: r.site_address || '', site_code: r.site_code || '', serial: r.equipment_serial || '' };
    return {
      id: r.id, site: r.site_name, equipment: r.equipment_name || '', date: r.inspect_date, inspector: r.inspector_name,
      template: r.template_name, equipment_type: r.template_type || r.equipment_type || '', layout: r.layout, vars,
      items: items.all(r.id),
      slots: slots.all(r.id).map((sl) => {
        const p = photo.get(sl.id);
        let ph = null;
        if (p && withPhotos) {
          try { ph = { buffer: fs.readFileSync(path.join(UPLOAD_DIR, path.basename(p.file))), width: p.width, height: p.height, ext: /\.png$/i.test(p.file) ? 'png' : 'jpg' }; } catch { ph = null; }
        } else if (p) ph = { buffer: null, width: p.width, height: p.height };
        return { caption: sl.caption, photo: ph };
      }),
    };
  });
  const dates = rows.map((r) => r.inspect_date).sort();
  const count = new Map(); for (const r of rows) count.set(r.inspector_name, (count.get(r.inspector_name) || 0) + 1);
  const main = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  const vars = {
    round: round.name, project: proj?.name || '', client: proj?.client || '', company: proj?.company || '',
    first_date: dates[0] || round.start_date || '', last_date: dates[dates.length - 1] || round.end_date || '',
    start_date: round.start_date || '', end_date: round.end_date || '', main_inspector: main ? main[0] : '',
  };
  return { vars, inspections };
}

async function runFill(form, round, include, withPhotos) {
  const map = parseMap(form.map);
  if (!map) fail(400, '이 양식에는 아직 양식 지도가 없습니다. 사업 화면에서 양식 지도를 올리세요.');
  const data = roundData(round, include, withPhotos);
  const buf = fs.readFileSync(formPath(form));
  const out = await fillForm(buf, map, data);
  return { ...out, count: data.inspections.length, map };
}

function mount(app) {
  const office = auth(...OFFICE);

  app.get('/api/projects/:id/forms', office, (req, res) => {
    const rows = db.prepare('SELECT id, project_id, name, file_name, size, map, created_at, updated_at FROM forms WHERE project_id = ? ORDER BY id').all(int(req.params.id));
    res.json(rows.map(({ map, ...r }) => {
      let m = null; try { m = map ? JSON.parse(map) : null; } catch { m = null; }
      return { ...r, has_map: !!m, map_name: m?.name || '', sections: m ? (m.sections || []).map((s) => s.sheet) : [] };
    }));
  });

  const fields = formUpload.fields([{ name: 'file', maxCount: 1 }, { name: 'map', maxCount: 1 }]);
  const readMapField = (req) => {
    const mf = req.files?.map?.[0];
    if (mf) return fs.readFileSync(mf.path, 'utf8');
    return req.body?.map_text !== undefined ? String(req.body.map_text) : undefined;
  };

  app.post('/api/projects/:id/forms', office, fields, async (req, res, next) => {
    try {
      const proj = db.prepare('SELECT id FROM projects WHERE id = ?').get(int(req.params.id));
      if (!proj) fail(404, '사업을 찾을 수 없습니다.');
      const file = req.files?.file?.[0];
      if (!file) fail(400, '원본 엑셀 파일을 고르세요.');
      const mapText = readMapField(req) || '';
      const map = parseMap(mapText);
      const name = takeUpload(file);
      const errors = await validate(path.join(FORM_DIR, name), map);
      if (errors.length) { fs.rm(path.join(FORM_DIR, name), { force: true }, () => {}); fail(400, errors.slice(0, 5).join(' / ')); }
      const r = db.prepare('INSERT INTO forms (project_id, name, file, file_name, size, map) VALUES (?,?,?,?,?,?)')
        .run(proj.id, str(req.body?.name, 100) || map?.name || fileName(file).replace(/\.xls[xm]$/i, ''), name, fileName(file), file.size, mapText);
      res.status(201).json({ id: Number(r.lastInsertRowid) });
    } catch (e) { next(e); } finally { cleanup(req); }
  });

  app.put('/api/forms/:id', office, fields, async (req, res, next) => {
    try {
      const f = getForm(int(req.params.id));
      if (!f) fail(404, '양식을 찾을 수 없습니다.');
      const file = req.files?.file?.[0];
      const mapText = readMapField(req);
      const nextMap = mapText !== undefined ? mapText : f.map;
      let newFile = null;
      if (file) newFile = takeUpload(file);
      const map = parseMap(nextMap);
      const errors = await validate(path.join(FORM_DIR, newFile || f.file), map);
      if (errors.length) { if (newFile) fs.rm(path.join(FORM_DIR, newFile), { force: true }, () => {}); fail(400, errors.slice(0, 5).join(' / ')); }
      db.prepare("UPDATE forms SET name = ?, file = ?, file_name = ?, size = ?, map = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(
        req.body?.name !== undefined ? str(req.body.name, 100) || f.name : f.name,
        newFile || f.file, file ? fileName(file) : f.file_name, file ? file.size : f.size, nextMap, f.id);
      if (newFile) fs.rm(formPath(f), { force: true }, () => {});
      res.json({ ok: true });
    } catch (e) { next(e); } finally { cleanup(req); }
  });

  app.delete('/api/forms/:id', office, (req, res) => {
    const f = getForm(int(req.params.id));
    if (!f) fail(404, '양식을 찾을 수 없습니다.');
    db.prepare('DELETE FROM forms WHERE id = ?').run(f.id);
    fs.rm(formPath(f), { force: true }, () => {});
    res.json({ ok: true });
  });

  app.get('/api/forms/:id/map.json', office, (req, res) => {
    const f = getForm(int(req.params.id));
    if (!f) fail(404, '양식을 찾을 수 없습니다.');
    res.setHeader('Content-Disposition', `attachment; filename="map.json"; filename*=UTF-8''${encodeURIComponent(f.name + '_양식지도.json')}`);
    res.type('application/json').send(f.map || '{}');
  });

  const roundAndForm = (req) => {
    const round = db.prepare('SELECT * FROM rounds WHERE id = ?').get(int(req.params.id));
    if (!round) fail(404, '회차를 찾을 수 없습니다.');
    const form = getForm(int(req.query.form_id));
    if (!form || form.project_id !== round.project_id) fail(400, '이 사업의 엑셀 양식을 고르세요.');
    const include = ['all', 'confirmed'].includes(req.query.include) ? req.query.include : 'submitted';
    return { round, form, include };
  };

  // 미리보기: 어느 점검이 어느 쪽에 들어가는지, 못 들어가는 점검
  app.get('/api/rounds/:id/form-check', office, async (req, res, next) => {
    try {
      const { round, form, include } = roundAndForm(req);
      const { report, count } = await runFill(form, round, include, false);
      res.json({ count, ...report });
    } catch (e) { next(e); }
  });

  app.get('/api/rounds/:id/form.xlsx', office, async (req, res, next) => {
    try {
      const { round, form, include } = roundAndForm(req);
      const { buffer } = await runFill(form, round, include, true);
      const macro = isMacro(form.file);
      const fname = `${round.name}_${form.name}.${macro ? 'xlsm' : 'xlsx'}`.replace(/[\\/:*?"<>|]/g, '_');
      res.setHeader('Content-Type', macro ? 'application/vnd.ms-excel.sheet.macroEnabled.12' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="form.${macro ? 'xlsm' : 'xlsx'}"; filename*=UTF-8''${encodeURIComponent(fname)}`);
      res.send(buffer);
    } catch (e) { next(e); }
  });
}

module.exports = { mount, roundData };
