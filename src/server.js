'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { db, UPLOAD_DIR, RESULT_TYPES, LAYOUTS } = require('./db');
const { hashPassword, verifyPassword } = require('./password');
const { imageInfo } = require('./image');
const { buildWorkbook } = require('./excel');
const templates = require('./templates');
const catalog = require('./catalog');
const forms = require('./forms');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
const SESSION_DAYS = 30;
const COOKIE = 'maru_sid';

// ───────── 공통 도우미 ─────────
const { HttpError, fail, int, num, str, isDate, OFFICE, isOffice, auth, tx } = require('./http');
const today = () => {
  const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 10);
};

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// ───────── 로그인 / 세션 ─────────
app.use((req, _res, next) => {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) {
    const row = db.prepare(`SELECT u.id, u.username, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`).get(token, Date.now());
    if (row) req.user = { ...row };
  }
  next();
});

app.post('/api/login', (req, res) => {
  const username = str(req.body?.username, 50);
  const password = String(req.body?.password || '');
  const user = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
  if (!user || !verifyPassword(password, user.password_hash)) fail(401, '아이디 또는 비밀번호가 맞지 않습니다.');
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)')
    .run(token, user.id, Date.now() + SESSION_DAYS * 864e5);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  res.json({ id: user.id, username: user.username, name: user.name, role: user.role });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  res.json({ ok: true });
});

app.get('/api/me', auth(), (req, res) => res.json(req.user));

app.put('/api/me/password', auth(), (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(String(req.body?.current || ''), user.password_hash)) fail(400, '현재 비밀번호가 맞지 않습니다.');
  const next = String(req.body?.next || '');
  if (next.length < 6) fail(400, '새 비밀번호는 6자 이상이어야 합니다.');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), user.id);
  res.json({ ok: true });
});

// ───────── 사용자 관리 (관리자) ─────────
app.get('/api/users', auth('admin'), (_req, res) => {
  res.json(db.prepare('SELECT id, username, name, role, active, created_at FROM users ORDER BY active DESC, name').all());
});

app.post('/api/users', auth('admin'), (req, res) => {
  const username = str(req.body?.username, 50);
  const name = str(req.body?.name, 50);
  const role = str(req.body?.role, 10);
  const password = String(req.body?.password || '');
  if (!/^[a-zA-Z0-9._-]{3,50}$/.test(username)) fail(400, '아이디는 영문/숫자 3자 이상으로 입력하세요.');
  if (!name) fail(400, '이름을 입력하세요.');
  if (!['field', 'office', 'admin'].includes(role)) fail(400, '역할이 올바르지 않습니다.');
  if (password.length < 6) fail(400, '비밀번호는 6자 이상이어야 합니다.');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) fail(409, '이미 있는 아이디입니다.');
  const r = db.prepare('INSERT INTO users (username, password_hash, name, role) VALUES (?,?,?,?)')
    .run(username, hashPassword(password), name, role);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/users/:id', auth('admin'), (req, res) => {
  const id = int(req.params.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) fail(404, '사용자를 찾을 수 없습니다.');
  const name = req.body?.name !== undefined ? str(req.body.name, 50) : user.name;
  const role = req.body?.role !== undefined ? str(req.body.role, 10) : user.role;
  const active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : user.active;
  if (!['field', 'office', 'admin'].includes(role)) fail(400, '역할이 올바르지 않습니다.');
  if (id === req.user.id && (role !== 'admin' || !active)) fail(400, '자기 자신의 관리자 권한은 해제할 수 없습니다.');
  db.prepare('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?').run(name, role, active, id);
  if (req.body?.password) {
    if (String(req.body.password).length < 6) fail(400, '비밀번호는 6자 이상이어야 합니다.');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(req.body.password)), id);
  }
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  res.json({ ok: true });
});

// ───────── 현장 ─────────
app.get('/api/sites', auth(), (req, res) => {
  const all = req.query.all === '1' && isOffice(req.user);
  const where = all ? [] : ['s.active = 1'];
  const args = [];
  if (int(req.query.project_id)) { where.push('s.project_id = ?'); args.push(int(req.query.project_id)); }
  res.json(db.prepare(`SELECT s.*, p.name AS project_name, COALESCE(p.result_style, 'ox') AS result_style FROM sites s LEFT JOIN projects p ON p.id = s.project_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.name IS NULL, p.name, s.sort, s.name`).all(...args));
});

function siteProject(v) {
  if (!int(v)) return null;
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(int(v));
  if (!p) fail(400, '사업을 찾을 수 없습니다.');
  return p;
}

app.post('/api/sites', auth(...OFFICE), (req, res) => {
  const name = str(req.body?.name, 100);
  if (!name) fail(400, '현장명을 입력하세요.');
  const project = siteProject(req.body?.project_id);
  const r = db.prepare('INSERT INTO sites (name, address, client, code, project_id) VALUES (?,?,?,?,?)')
    .run(name, str(req.body?.address, 200), project ? project.client : str(req.body?.client, 100), str(req.body?.code, 30), project?.id ?? null);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/sites/:id', auth(...OFFICE), (req, res) => {
  const site = db.prepare('SELECT * FROM sites WHERE id = ?').get(int(req.params.id));
  if (!site) fail(404, '현장을 찾을 수 없습니다.');
  const b = req.body || {};
  const name = b.name !== undefined ? str(b.name, 100) : site.name;
  if (!name) fail(400, '현장명을 입력하세요.');
  const project = b.project_id !== undefined ? siteProject(b.project_id) : undefined;
  db.prepare('UPDATE sites SET name = ?, address = ?, client = ?, code = ?, project_id = ?, active = ? WHERE id = ?').run(
    name,
    b.address !== undefined ? str(b.address, 200) : site.address,
    project ? project.client : (b.client !== undefined ? str(b.client, 100) : site.client),
    b.code !== undefined ? str(b.code, 30) : site.code,
    project !== undefined ? (project?.id ?? null) : site.project_id,
    b.active !== undefined ? (b.active ? 1 : 0) : site.active,
    site.id,
  );
  res.json({ ok: true });
});

// ───────── 점검 양식 ─────────
app.get('/api/templates', auth(), (req, res) => {
  res.json(templates.listTemplates({ all: req.query.all === '1' && isOffice(req.user), projectId: int(req.query.project_id) }));
});

app.get('/api/templates/meta', auth(), (_req, res) => {
  res.json({ result_types: templates.RESULT_TYPE_NAMES, layouts: templates.LAYOUT_NAMES });
});

app.post('/api/templates', auth(...OFFICE), (req, res) => {
  const id = tx(db, () => templates.createTemplate(req.body || {}));
  res.status(201).json({ id });
});

// 양식 파일 가져오기 (JSON). project_id 를 주면 그 사업 전용 양식이 된다
app.post('/api/templates/import', auth(...OFFICE), (req, res) => {
  const projectId = int(req.query.project_id);
  if (projectId && !db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) fail(400, '사업을 찾을 수 없습니다.');
  const ids = tx(db, () => templates.importTemplates(req.body, projectId));
  res.status(201).json({ ids });
});

app.get('/api/templates/:id/export', auth(...OFFICE), (req, res) => {
  const t = templates.getTemplate(int(req.params.id));
  if (!t) fail(404, '양식을 찾을 수 없습니다.');
  const fname = `양식_${t.name}.json`.replace(/[\\/:*?"<>|]/g, '_');
  res.setHeader('Content-Disposition', `attachment; filename="template.json"; filename*=UTF-8''${encodeURIComponent(fname)}`);
  res.json(templates.exportTemplate(t));
});

app.put('/api/templates/:id', auth(...OFFICE), (req, res) => {
  const t = templates.getTemplate(int(req.params.id));
  if (!t) fail(404, '양식을 찾을 수 없습니다.');
  tx(db, () => templates.updateTemplate(t, req.body || {}));
  res.json({ ok: true });
});

// ───────── 점검 ─────────
function getInspection(id) {
  return db.prepare('SELECT * FROM inspections WHERE id = ?').get(id);
}
// 현장직원: 본인 점검 + 작성중일 때만 수정 가능 / 내부직원: 항상 가능
function assertCanEdit(user, insp) {
  if (!insp) fail(404, '점검을 찾을 수 없습니다.');
  if (insp.confirmed_at) fail(403, '확인완료된 점검입니다. 고치려면 먼저 확인을 취소하세요.');
  if (isOffice(user)) return;
  if (insp.inspector_id !== user.id) fail(403, '본인이 작성한 점검만 수정할 수 있습니다.');
  if (insp.status !== 'draft') fail(403, '제출된 점검은 수정할 수 없습니다. 사무실에 요청하세요.');
}
function assertCanView(user, insp) {
  if (!insp) fail(404, '점검을 찾을 수 없습니다.');
  if (!isOffice(user) && insp.inspector_id !== user.id) fail(403, '권한이 없습니다.');
}
// 수정 기록: 제출 뒤의 수정, 사무실 직원의 수정, 상태 변경을 남긴다 (현장직원이 작성 중에 고치는 것은 남기지 않음)
function audit(req, insp, action, detail = '', always = false) {
  if (!always && insp.status === 'draft' && !isOffice(req.user)) return;
  db.prepare('INSERT INTO audit_log (user_id, inspection_id, action, detail) VALUES (?,?,?,?)')
    .run(req.user.id, insp.id, action, String(detail).slice(0, 500));
}
const shown = (v) => (v === '' || v === null || v === undefined ? '(빈칸)' : String(v));
function itemWithInspection(itemId) {
  const item = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(itemId);
  if (!item) fail(404, '항목을 찾을 수 없습니다.');
  return { item, insp: getInspection(item.inspection_id) };
}
function slotWithInspection(slotId) {
  const slot = db.prepare('SELECT * FROM inspection_slots WHERE id = ?').get(slotId);
  if (!slot) fail(404, '사진첩 칸을 찾을 수 없습니다.');
  return { slot, insp: getInspection(slot.inspection_id) };
}
function photoWithInspection(photoId) {
  const photo = db.prepare('SELECT * FROM photos WHERE id = ?').get(photoId);
  if (!photo) fail(404, '사진을 찾을 수 없습니다.');
  if (photo.slot_id) return { photo, ...slotWithInspection(photo.slot_id) };
  const { item, insp } = itemWithInspection(photo.item_id);
  return { photo, item, insp };
}
// 점검에 딸린 모든 사진 파일 (삭제할 때 씀)
function inspectionFiles(inspId) {
  return db.prepare(`SELECT p.file, p.original_file FROM photos p
    LEFT JOIN inspection_items it ON it.id = p.item_id LEFT JOIN inspection_slots sl ON sl.id = p.slot_id
    WHERE it.inspection_id = ? OR sl.inspection_id = ?`).all(inspId, inspId);
}

app.get('/api/inspections', auth(), (req, res) => {
  const where = [];
  const args = [];
  if (!isOffice(req.user)) { where.push('i.inspector_id = ?'); args.push(req.user.id); }
  if (int(req.query.site_id)) { where.push('i.site_id = ?'); args.push(int(req.query.site_id)); }
  if (int(req.query.round_id)) { where.push('i.round_id = ?'); args.push(int(req.query.round_id)); }
  if (int(req.query.equipment_id)) { where.push('i.equipment_id = ?'); args.push(int(req.query.equipment_id)); }
  if (int(req.query.inspector_id)) { where.push('i.inspector_id = ?'); args.push(int(req.query.inspector_id)); }
  if (isDate(req.query.from)) { where.push('i.inspect_date >= ?'); args.push(req.query.from); }
  if (isDate(req.query.to)) { where.push('i.inspect_date <= ?'); args.push(req.query.to); }
  if (req.query.status === 'draft') where.push("i.status = 'draft'");
  if (req.query.status === 'submitted') where.push("i.status = 'submitted' AND i.confirmed_at IS NULL");
  if (req.query.status === 'confirmed') where.push('i.confirmed_at IS NOT NULL');
  if (req.query.q) {
    where.push('(s.name LIKE ? OR i.memo LIKE ? OR i.template_name LIKE ? OR e.name LIKE ?)');
    const q = `%${str(req.query.q, 50)}%`; args.push(q, q, q, q);
  }
  const limit = Math.min(int(req.query.limit) || 200, 1000);
  const rows = db.prepare(`
    SELECT i.*, s.name AS site_name, u.name AS inspector_name, e.name AS equipment_name, r.name AS round_name,
      (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = i.id) AS item_count,
      (SELECT COUNT(DISTINCT it.id) FROM inspection_items it JOIN photos p ON p.item_id = it.id WHERE it.inspection_id = i.id) AS done_count,
      (SELECT COUNT(*) FROM inspection_items it JOIN photos p ON p.item_id = it.id WHERE it.inspection_id = i.id)
        + (SELECT COUNT(*) FROM inspection_slots sl JOIN photos p ON p.slot_id = sl.id WHERE sl.inspection_id = i.id) AS photo_count,
      (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = i.id AND it.result = '불량') AS bad_count
    FROM inspections i JOIN sites s ON s.id = i.site_id JOIN users u ON u.id = i.inspector_id
    LEFT JOIN equipment e ON e.id = i.equipment_id LEFT JOIN rounds r ON r.id = i.round_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY i.inspect_date DESC, i.id DESC LIMIT ${limit}`).all(...args);
  res.json(rows);
});

// 점검 시작: 지점(현장) 또는 장비를 고르고 양식을 복사한다.
// 장비를 고르면 지점은 장비에서 정해지고, 양식을 안 고르면 장비에 지정된 양식을 쓴다.
app.post('/api/inspections', auth(), (req, res) => {
  const b = req.body || {};
  const clientKey = str(b.client_key, 64) || null;
  if (clientKey) {
    const dup = db.prepare('SELECT id, inspector_id FROM inspections WHERE client_key = ?').get(clientKey);
    if (dup) {
      if (dup.inspector_id !== req.user.id) fail(409, '이미 사용된 요청입니다.');
      return res.status(200).json({ id: dup.id, duplicate: true });
    }
  }
  let equipment = null;
  if (b.equipment_id) {
    equipment = db.prepare('SELECT * FROM equipment WHERE id = ? AND active = 1').get(int(b.equipment_id));
    if (!equipment) fail(400, '장비를 찾을 수 없습니다.');
  }
  const site = db.prepare('SELECT * FROM sites WHERE id = ? AND active = 1').get(equipment ? equipment.site_id : int(b.site_id));
  if (!site) fail(400, '현장을 선택하세요.');
  const tpl = templates.getTemplate(int(b.template_id) || equipment?.template_id);
  if (!tpl) fail(400, '점검 양식을 선택하세요.');
  let roundId = null;
  if (b.round_id) {
    const round = db.prepare('SELECT * FROM rounds WHERE id = ?').get(int(b.round_id));
    if (!round) fail(400, '회차를 찾을 수 없습니다.');
    if (round.status !== 'open') fail(400, '마감된 회차입니다.');
    if (site.project_id && site.project_id !== round.project_id) fail(400, '다른 사업의 회차입니다.');
    roundId = round.id;
  }
  const date = isDate(b.inspect_date) ? b.inspect_date : today();
  const id = tx(db, () => {
    const r = db.prepare(`INSERT INTO inspections (site_id, equipment_id, round_id, template_id, template_name, layout, inspector_id, inspect_date, memo, client_key)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(site.id, equipment?.id ?? null, roundId, tpl.id, tpl.name, tpl.layout, req.user.id, date, str(b.memo, 2000), clientKey);
    const ins = db.prepare(`INSERT INTO inspection_items (inspection_id, sort, group_name, name, result_type, unit, min, max)
      VALUES (?,?,?,?,?,?,?,?)`);
    tpl.items.forEach((it, i) => ins.run(r.lastInsertRowid, i + 1, it.group_name, it.name, it.result_type, it.unit, it.min, it.max));
    const insS = db.prepare('INSERT INTO inspection_slots (inspection_id, sort, caption) VALUES (?,?,?)');
    tpl.slots.forEach((sl, i) => insS.run(r.lastInsertRowid, i + 1, sl.caption));
    return Number(r.lastInsertRowid);
  });
  res.status(201).json({ id });
});

app.get('/api/inspections/:id', auth(), (req, res) => {
  const insp = db.prepare(`SELECT i.*, s.name AS site_name, s.address AS site_address, u.name AS inspector_name,
      e.name AS equipment_name, e.type AS equipment_type, e.location AS equipment_location, r.name AS round_name,
      COALESCE(p.result_style, 'ox') AS result_style, cu.name AS confirmed_by_name
    FROM inspections i JOIN sites s ON s.id = i.site_id JOIN users u ON u.id = i.inspector_id
    LEFT JOIN equipment e ON e.id = i.equipment_id LEFT JOIN rounds r ON r.id = i.round_id
    LEFT JOIN projects p ON p.id = s.project_id LEFT JOIN users cu ON cu.id = i.confirmed_by WHERE i.id = ?`).get(int(req.params.id));
  assertCanView(req.user, insp);
  insp.items = db.prepare('SELECT * FROM inspection_items WHERE inspection_id = ? ORDER BY sort, id').all(insp.id);
  const cols = 'id, item_id, slot_id, width, height, caption, sort, taken_at, created_at, edited_at, original_file IS NOT NULL AS edited';
  const ps = db.prepare(`SELECT ${cols} FROM photos WHERE item_id = ? ORDER BY sort, id`);
  for (const it of insp.items) it.photos = ps.all(it.id);
  insp.slots = db.prepare('SELECT * FROM inspection_slots WHERE inspection_id = ? ORDER BY sort, id').all(insp.id);
  const pss = db.prepare(`SELECT ${cols} FROM photos WHERE slot_id = ? ORDER BY sort, id`);
  for (const sl of insp.slots) sl.photos = pss.all(sl.id);
  insp.can_edit = !insp.confirmed_at && (isOffice(req.user) || (insp.inspector_id === req.user.id && insp.status === 'draft'));
  res.json(insp);
});

app.put('/api/inspections/:id', auth(), (req, res) => {
  const insp = getInspection(int(req.params.id));
  const b = req.body || {};
  // 상태: 작성중 → 제출(현장) → 확인완료(사무실). 되돌리기는 사무실만.
  if (insp && b.status === 'confirmed') {
    if (!isOffice(req.user)) fail(403, '확인은 사무실에서만 할 수 있습니다.');
    if (insp.status !== 'submitted') fail(400, '제출된 점검만 확인완료로 바꿀 수 있습니다.');
    if (!insp.confirmed_at) {
      db.prepare("UPDATE inspections SET confirmed_at = datetime('now','localtime'), confirmed_by = ? WHERE id = ?").run(req.user.id, insp.id);
      audit(req, insp, '확인완료', '', true);
    }
    return res.json({ ok: true });
  }
  if (insp && insp.confirmed_at && b.status === 'submitted') {
    if (!isOffice(req.user)) fail(403, '확인 취소는 사무실에서만 할 수 있습니다.');
    db.prepare('UPDATE inspections SET confirmed_at = NULL, confirmed_by = NULL WHERE id = ?').run(insp.id);
    audit(req, insp, '확인 취소', '', true);
    return res.json({ ok: true });
  }
  if (b.status === 'draft' && insp && insp.status === 'submitted') {
    if (!isOffice(req.user)) fail(403, '제출 취소는 사무실에서만 할 수 있습니다.');
    if (insp.confirmed_at) fail(403, '확인완료된 점검입니다. 먼저 확인을 취소하세요.');
    db.prepare("UPDATE inspections SET status = 'draft', submitted_at = NULL WHERE id = ?").run(insp.id);
    audit(req, insp, '작성중으로 되돌림', '', true);
    return res.json({ ok: true });
  }
  assertCanEdit(req.user, insp);
  let siteId = insp.site_id;
  if (b.site_id !== undefined) {
    const site = db.prepare('SELECT id FROM sites WHERE id = ?').get(int(b.site_id));
    if (!site) fail(400, '현장을 찾을 수 없습니다.');
    siteId = site.id;
  }
  const date = b.inspect_date !== undefined ? (isDate(b.inspect_date) ? b.inspect_date : fail(400, '날짜 형식이 올바르지 않습니다.')) : insp.inspect_date;
  const memo = b.memo !== undefined ? str(b.memo, 2000) : insp.memo;
  db.prepare('UPDATE inspections SET site_id = ?, inspect_date = ?, memo = ? WHERE id = ?').run(siteId, date, memo, insp.id);
  if (date !== insp.inspect_date) audit(req, insp, '점검일 변경', `${insp.inspect_date} → ${date}`);
  if (siteId !== insp.site_id) audit(req, insp, '지점 변경');
  if (memo !== insp.memo) audit(req, insp, '특이사항 변경', `${shown(insp.memo)} → ${shown(memo)}`);
  if (b.status === 'submitted' && insp.status === 'draft') {
    db.prepare("UPDATE inspections SET status = 'submitted', submitted_at = datetime('now','localtime') WHERE id = ?").run(insp.id);
    audit(req, insp, '제출', '', true);
  }
  res.json({ ok: true });
});

app.delete('/api/inspections/:id', auth(), (req, res) => {
  const insp = getInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const files = inspectionFiles(insp.id);
  db.prepare('DELETE FROM inspections WHERE id = ?').run(insp.id);
  files.forEach((f) => { removeFile(f.file); removeFile(f.original_file); });
  res.json({ ok: true });
});

// ───────── 점검 항목 ─────────
app.post('/api/inspections/:id/items', auth(), (req, res) => {
  const insp = getInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const name = str(req.body?.name, 100);
  if (!name) fail(400, '항목 이름을 입력하세요.');
  const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM inspection_items WHERE inspection_id = ?').get(insp.id).s;
  const r = db.prepare('INSERT INTO inspection_items (inspection_id, sort, name) VALUES (?,?,?)').run(insp.id, sort, name);
  audit(req, insp, '항목 추가', name);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

// 항목 형식에 맞는 값인지 확인 (빈 값은 '아직 안 적음')
function checkValue(item, raw) {
  const v = str(raw, 1000);
  if (v === '') return '';
  switch (item.result_type) {
    case 'number': if (!Number.isFinite(Number(v))) fail(400, `'${item.name}'에는 숫자를 입력하세요.`); return String(Number(v));
    case 'date': if (!isDate(v) && !/^\d{4}-\d{2}$/.test(v)) fail(400, `'${item.name}' 날짜 형식이 올바르지 않습니다.`); return v;
    case 'yes_no': if (!['예', '아니오'].includes(v)) fail(400, `'${item.name}'은 예/아니오로 입력하세요.`); return v;
    default: return v;
  }
}

app.put('/api/items/:id', auth(), (req, res) => {
  const { item, insp } = itemWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const b = req.body || {};
  const result = b.result !== undefined ? str(b.result, 10) : item.result;
  if (!['', '양호', '불량', '해당없음'].includes(result)) fail(400, '결과 값이 올바르지 않습니다.');
  const name = b.name !== undefined ? str(b.name, 100) || item.name : item.name;
  const note = b.note !== undefined ? str(b.note, 1000) : item.note;
  const value = b.value !== undefined ? checkValue(item, b.value) : item.value;
  db.prepare('UPDATE inspection_items SET name = ?, result = ?, note = ?, value = ? WHERE id = ?').run(name, result, note, value, item.id);
  if (name !== item.name) audit(req, insp, '항목 이름', `${item.name} → ${name}`);
  if (result !== item.result) audit(req, insp, '결과 변경', `${item.name}: ${shown(item.result)} → ${shown(result)}`);
  if (value !== item.value) {
    const u = (v) => (v === '' ? '(빈칸)' : v + (item.unit || ''));
    audit(req, insp, '값 변경', `${item.name}: ${u(item.value)} → ${u(value)}`);
  }
  if (note !== item.note) audit(req, insp, '비고 변경', `${item.name}: ${shown(item.note)} → ${shown(note)}`);
  res.json({ ok: true });
});

app.delete('/api/items/:id', auth(), (req, res) => {
  const { item, insp } = itemWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const files = db.prepare('SELECT file, original_file FROM photos WHERE item_id = ?').all(item.id);
  db.prepare('DELETE FROM inspection_items WHERE id = ?').run(item.id);
  audit(req, insp, '항목 삭제', item.name);
  files.forEach((f) => { removeFile(f.file); removeFile(f.original_file); });
  res.json({ ok: true });
});

// ───────── 사진 ─────────
function removeFile(name) {
  if (!name) return;
  fs.rm(path.join(UPLOAD_DIR, path.basename(name)), { force: true }, () => {});
}
function saveImage(buffer) {
  const info = imageInfo(buffer);
  if (!info || !info.width || !info.height) fail(400, 'JPG 또는 PNG 사진만 올릴 수 있습니다.');
  const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${info.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buffer);
  return { name, ...info };
}

// 같은 사진을 다시 보낸 경우 (응답을 못 받고 재전송) 이미 저장된 것을 돌려준다
function existingPhoto(req) {
  const key = str(req.body?.client_key, 64);
  return key ? db.prepare('SELECT id FROM photos WHERE client_key = ?').get(key) : null;
}

app.post('/api/items/:id/photos', auth(), upload.single('photo'), (req, res) => {
  const { item, insp } = itemWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  if (!req.file) fail(400, '사진 파일이 없습니다.');
  const dup = existingPhoto(req);
  if (dup) return res.status(200).json({ id: dup.id, duplicate: true });
  const img = saveImage(req.file.buffer);
  const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM photos WHERE item_id = ?').get(item.id).s;
  const r = db.prepare(`INSERT INTO photos (item_id, file, width, height, caption, sort, taken_at, lat, lng, created_by, client_key)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(item.id, img.name, img.width, img.height, str(req.body?.caption, 300), sort,
    str(req.body?.taken_at, 30) || null, num(req.body?.lat), num(req.body?.lng), req.user.id, str(req.body?.client_key, 64) || null);
  audit(req, insp, '사진 추가', item.name);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

// 사진첩 칸
app.put('/api/slots/:id', auth(), (req, res) => {
  const { slot, insp } = slotWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const caption = req.body?.caption !== undefined ? str(req.body.caption, 100) : slot.caption;
  if (!caption) fail(400, '칸 이름을 입력하세요.');
  db.prepare('UPDATE inspection_slots SET caption = ? WHERE id = ?').run(caption, slot.id);
  if (caption !== slot.caption) audit(req, insp, '사진첩 칸 이름', `${slot.caption} → ${caption}`);
  res.json({ ok: true });
});

app.post('/api/inspections/:id/slots', auth(), (req, res) => {
  const insp = getInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const caption = str(req.body?.caption, 100);
  if (!caption) fail(400, '칸 이름을 입력하세요.');
  const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM inspection_slots WHERE inspection_id = ?').get(insp.id).s;
  const r = db.prepare('INSERT INTO inspection_slots (inspection_id, sort, caption) VALUES (?,?,?)').run(insp.id, sort, caption);
  audit(req, insp, '사진첩 칸 추가', caption);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.delete('/api/slots/:id', auth(), (req, res) => {
  const { slot, insp } = slotWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const files = db.prepare('SELECT file, original_file FROM photos WHERE slot_id = ?').all(slot.id);
  db.prepare('DELETE FROM inspection_slots WHERE id = ?').run(slot.id);
  audit(req, insp, '사진첩 칸 삭제', slot.caption);
  files.forEach((f) => { removeFile(f.file); removeFile(f.original_file); });
  res.json({ ok: true });
});

app.post('/api/slots/:id/photos', auth(), upload.single('photo'), (req, res) => {
  const { slot, insp } = slotWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  if (!req.file) fail(400, '사진 파일이 없습니다.');
  const dup = existingPhoto(req);
  if (dup) return res.status(200).json({ id: dup.id, duplicate: true });
  const img = saveImage(req.file.buffer);
  // replace=1: 칸의 예전 사진을 새 사진으로 바꾼다 (칸에는 한 장)
  const old = req.body?.replace === '1' ? db.prepare('SELECT id, file, original_file FROM photos WHERE slot_id = ?').all(slot.id) : [];
  const id = tx(db, () => {
    if (old.length) db.prepare('DELETE FROM photos WHERE slot_id = ?').run(slot.id);
    const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM photos WHERE slot_id = ?').get(slot.id).s;
    return Number(db.prepare(`INSERT INTO photos (slot_id, file, width, height, caption, sort, taken_at, lat, lng, created_by, client_key)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(slot.id, img.name, img.width, img.height, str(req.body?.caption, 300), sort,
      str(req.body?.taken_at, 30) || null, num(req.body?.lat), num(req.body?.lng), req.user.id, str(req.body?.client_key, 64) || null).lastInsertRowid);
  });
  old.forEach((f) => { removeFile(f.file); removeFile(f.original_file); });
  audit(req, insp, old.length ? '사진 교체' : '사진 추가', slot.caption);
  res.status(201).json({ id });
});

app.get('/api/photos/:id/file', auth(), (req, res) => {
  const { photo, insp } = photoWithInspection(int(req.params.id));
  assertCanView(req.user, insp);
  const file = req.query.original === '1' && photo.original_file ? photo.original_file : photo.file;
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.sendFile(path.join(UPLOAD_DIR, path.basename(file)));
});

app.put('/api/photos/:id', auth(), (req, res) => {
  const { photo, insp } = photoWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const b = req.body || {};
  let itemId = photo.item_id;
  let slotId = photo.slot_id;
  if (b.item_id !== undefined && b.item_id !== null) {
    // 다른 항목으로 이동 (같은 점검 안에서만)
    const target = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(int(b.item_id));
    if (!target || target.inspection_id !== insp.id) fail(400, '같은 점검의 항목으로만 옮길 수 있습니다.');
    itemId = target.id; slotId = null;
  } else if (b.slot_id !== undefined && b.slot_id !== null) {
    const target = db.prepare('SELECT * FROM inspection_slots WHERE id = ?').get(int(b.slot_id));
    if (!target || target.inspection_id !== insp.id) fail(400, '같은 점검의 사진첩 칸으로만 옮길 수 있습니다.');
    slotId = target.id; itemId = null;
  }
  const where = (p) => (p.slot_id ? `칸 '${db.prepare('SELECT caption FROM inspection_slots WHERE id = ?').get(p.slot_id).caption}'`
    : `항목 '${db.prepare('SELECT name FROM inspection_items WHERE id = ?').get(p.item_id).name}'`);
  const from = where(photo);
  tx(db, () => {
    // swap: 옮겨 갈 칸에 있던 사진은 이 사진이 있던 칸으로 (사진첩 칸끼리 맞바꾸기)
    if (b.swap && slotId && photo.slot_id && slotId !== photo.slot_id) {
      db.prepare('UPDATE photos SET slot_id = ? WHERE slot_id = ?').run(photo.slot_id, slotId);
    }
    db.prepare('UPDATE photos SET caption = ?, item_id = ?, slot_id = ?, sort = ? WHERE id = ?').run(
      b.caption !== undefined ? str(b.caption, 300) : photo.caption,
      itemId, slotId,
      b.sort !== undefined ? int(b.sort) ?? photo.sort : photo.sort,
      photo.id,
    );
  });
  if (itemId !== photo.item_id || slotId !== photo.slot_id) audit(req, insp, b.swap ? '사진 맞바꿈' : '사진 옮김', `${from} → ${where({ item_id: itemId, slot_id: slotId })}`);
  res.json({ ok: true });
});

// 수정한 사진 저장 (처음 수정할 때 원본을 따로 보관)
app.put('/api/photos/:id/image', auth(), upload.single('photo'), (req, res) => {
  const { photo, insp } = photoWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  if (!req.file) fail(400, '사진 파일이 없습니다.');
  const img = saveImage(req.file.buffer);
  if (photo.original_file) removeFile(photo.file);
  db.prepare("UPDATE photos SET file = ?, original_file = ?, width = ?, height = ?, edited_at = datetime('now','localtime') WHERE id = ?")
    .run(img.name, photo.original_file || photo.file, img.width, img.height, photo.id);
  audit(req, insp, '사진 편집');
  res.json({ ok: true });
});

app.post('/api/photos/:id/restore', auth(), (req, res) => {
  const { photo, insp } = photoWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  if (!photo.original_file) fail(400, '수정된 적 없는 사진입니다.');
  const info = imageInfo(fs.readFileSync(path.join(UPLOAD_DIR, photo.original_file)));
  removeFile(photo.file);
  db.prepare('UPDATE photos SET file = ?, original_file = NULL, width = ?, height = ?, edited_at = NULL WHERE id = ?')
    .run(photo.original_file, info.width, info.height, photo.id);
  audit(req, insp, '사진 원본 복원');
  res.json({ ok: true });
});

app.delete('/api/photos/:id', auth(), (req, res) => {
  const { photo, insp } = photoWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  db.prepare('DELETE FROM photos WHERE id = ?').run(photo.id);
  removeFile(photo.file); removeFile(photo.original_file);
  audit(req, insp, '사진 삭제');
  res.json({ ok: true });
});

// 수정 기록
app.get('/api/inspections/:id/history', auth(...OFFICE), (req, res) => {
  const insp = getInspection(int(req.params.id));
  if (!insp) fail(404, '점검을 찾을 수 없습니다.');
  res.json(db.prepare(`SELECT a.id, a.at, a.action, a.detail, u.name AS user_name FROM audit_log a
    LEFT JOIN users u ON u.id = a.user_id WHERE a.inspection_id = ? ORDER BY a.id DESC`).all(insp.id));
});

// 회차 일괄 확인완료 (제출된 것만)
app.post('/api/rounds/:id/confirm', auth(...OFFICE), (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(int).filter(Boolean);
  if (!ids.length) fail(400, '확인할 점검을 고르세요.');
  let n = 0;
  tx(db, () => {
    for (const id of ids) {
      const insp = getInspection(id);
      if (!insp || insp.round_id !== int(req.params.id) || insp.status !== 'submitted' || insp.confirmed_at) continue;
      db.prepare("UPDATE inspections SET confirmed_at = datetime('now','localtime'), confirmed_by = ? WHERE id = ?").run(req.user.id, id);
      audit(req, insp, '확인완료', '일괄', true);
      n++;
    }
  });
  res.json({ confirmed: n });
});

// 회차의 불량·범위 밖 항목 모아 보기
app.get('/api/rounds/:id/issues', auth(...OFFICE), (req, res) => {
  res.json(db.prepare(`SELECT it.id AS item_id, it.group_name, it.name, it.result, it.result_type, it.value, it.unit, it.min, it.max, it.note,
      i.id AS inspection_id, i.status, i.confirmed_at, i.inspect_date, s.name AS site_name, e.name AS equipment_name, u.name AS inspector_name
    FROM inspection_items it JOIN inspections i ON i.id = it.inspection_id JOIN sites s ON s.id = i.site_id
    JOIN users u ON u.id = i.inspector_id LEFT JOIN equipment e ON e.id = i.equipment_id
    WHERE i.round_id = ? AND (it.result = '불량' OR (it.result_type = 'number' AND it.value <> '' AND (
      (it.min IS NOT NULL AND CAST(it.value AS REAL) < it.min) OR (it.max IS NOT NULL AND CAST(it.value AS REAL) > it.max))))
    ORDER BY s.sort, s.name, e.sort, it.sort`).all(int(req.params.id)));
});

// ───────── 사업·회차·지점 장비 (catalog.js) ─────────
catalog.mount(app, upload);
forms.mount(app);

// ───────── 엑셀 사진대지 ─────────
app.get('/api/export.xlsx', auth(...OFFICE), async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(int).filter(Boolean).slice(0, 100);
  if (!ids.length) fail(400, '내보낼 점검을 선택하세요.');
  const wb = await buildWorkbook(ids);
  if (!wb) fail(404, '점검을 찾을 수 없습니다.');
  let fname = `현장점검_사진대지_${today()}.xlsx`;
  if (ids.length === 1) {
    const one = db.prepare('SELECT i.inspect_date, s.name FROM inspections i JOIN sites s ON s.id = i.site_id WHERE i.id = ?').get(ids[0]);
    if (one) fname = `사진대지_${one.name}_${one.inspect_date}.xlsx`.replace(/[\\/:*?"<>|]/g, '_');
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent(fname)}`);
  await wb.xlsx.write(res);
  res.end();
});

// ───────── 화면 ─────────
const PUB = path.join(__dirname, '..', 'public');
app.use(express.static(PUB, { extensions: ['html'] }));
app.get('/', (_req, res) => res.sendFile(path.join(PUB, 'index.html')));

app.use('/api', (_req, _res, next) => next(new HttpError(404, '없는 주소입니다.')));
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? '파일 용량이 너무 큽니다.' : err.message });
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? '서버 오류가 발생했습니다.' : err.message });
});

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`maru 현장점검 서버 실행 중: http://localhost:${port}`);
    console.log(`  현장직원 앱:  http://localhost:${port}/app/`);
    console.log(`  관리 웹:      http://localhost:${port}/admin/`);
  });
}

module.exports = app;
