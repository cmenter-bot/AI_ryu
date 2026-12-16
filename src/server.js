'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { db, UPLOAD_DIR } = require('./db');
const { hashPassword, verifyPassword } = require('./password');
const { imageInfo } = require('./image');
const { buildWorkbook } = require('./excel');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
const SESSION_DAYS = 30;
const COOKIE = 'maru_sid';

// ───────── 공통 도우미 ─────────
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const int = (v) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? n : null; };
const str = (v, max = 500) => (v == null ? '' : String(v).trim().slice(0, max));
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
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

const auth = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, '로그인이 필요합니다.'));
  if (roles.length && !roles.includes(req.user.role)) return next(new HttpError(403, '권한이 없습니다.'));
  next();
};
const OFFICE = ['office', 'admin'];
const isOffice = (u) => OFFICE.includes(u.role);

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
  res.json(db.prepare(`SELECT * FROM sites ${all ? '' : 'WHERE active = 1'} ORDER BY name`).all());
});

app.post('/api/sites', auth(...OFFICE), (req, res) => {
  const name = str(req.body?.name, 100);
  if (!name) fail(400, '현장명을 입력하세요.');
  const r = db.prepare('INSERT INTO sites (name, address, client) VALUES (?,?,?)')
    .run(name, str(req.body?.address, 200), str(req.body?.client, 100));
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/sites/:id', auth(...OFFICE), (req, res) => {
  const site = db.prepare('SELECT * FROM sites WHERE id = ?').get(int(req.params.id));
  if (!site) fail(404, '현장을 찾을 수 없습니다.');
  const b = req.body || {};
  const name = b.name !== undefined ? str(b.name, 100) : site.name;
  if (!name) fail(400, '현장명을 입력하세요.');
  db.prepare('UPDATE sites SET name = ?, address = ?, client = ?, active = ? WHERE id = ?').run(
    name,
    b.address !== undefined ? str(b.address, 200) : site.address,
    b.client !== undefined ? str(b.client, 100) : site.client,
    b.active !== undefined ? (b.active ? 1 : 0) : site.active,
    site.id,
  );
  res.json({ ok: true });
});

// ───────── 점검 양식 ─────────
function templatesWithItems(where = '') {
  const tpls = db.prepare(`SELECT * FROM templates ${where} ORDER BY name`).all();
  const st = db.prepare('SELECT id, sort, name FROM template_items WHERE template_id = ? ORDER BY sort, id');
  for (const t of tpls) t.items = st.all(t.id);
  return tpls;
}

app.get('/api/templates', auth(), (req, res) => {
  res.json(templatesWithItems(req.query.all === '1' && isOffice(req.user) ? '' : 'WHERE active = 1'));
});

function saveTemplateItems(templateId, items) {
  const names = (Array.isArray(items) ? items : []).map((n) => str(n, 100)).filter(Boolean);
  if (!names.length) fail(400, '사진 항목을 1개 이상 입력하세요.');
  db.prepare('DELETE FROM template_items WHERE template_id = ?').run(templateId);
  const ins = db.prepare('INSERT INTO template_items (template_id, sort, name) VALUES (?,?,?)');
  names.forEach((n, i) => ins.run(templateId, i + 1, n));
}

app.post('/api/templates', auth(...OFFICE), (req, res) => {
  const name = str(req.body?.name, 100);
  if (!name) fail(400, '양식 이름을 입력하세요.');
  db.exec('BEGIN');
  try {
    const r = db.prepare('INSERT INTO templates (name) VALUES (?)').run(name);
    saveTemplateItems(r.lastInsertRowid, req.body?.items);
    db.exec('COMMIT');
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (e) { db.exec('ROLLBACK'); throw e; }
});

app.put('/api/templates/:id', auth(...OFFICE), (req, res) => {
  const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(int(req.params.id));
  if (!t) fail(404, '양식을 찾을 수 없습니다.');
  db.exec('BEGIN');
  try {
    const name = req.body?.name !== undefined ? str(req.body.name, 100) : t.name;
    if (!name) fail(400, '양식 이름을 입력하세요.');
    const active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : t.active;
    db.prepare('UPDATE templates SET name = ?, active = ? WHERE id = ?').run(name, active, t.id);
    if (req.body?.items !== undefined) saveTemplateItems(t.id, req.body.items);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ ok: true });
});

// ───────── 점검 ─────────
function getInspection(id) {
  return db.prepare('SELECT * FROM inspections WHERE id = ?').get(id);
}
// 현장직원: 본인 점검 + 작성중일 때만 수정 가능 / 내부직원: 항상 가능
function assertCanEdit(user, insp) {
  if (!insp) fail(404, '점검을 찾을 수 없습니다.');
  if (isOffice(user)) return;
  if (insp.inspector_id !== user.id) fail(403, '본인이 작성한 점검만 수정할 수 있습니다.');
  if (insp.status !== 'draft') fail(403, '제출된 점검은 수정할 수 없습니다. 사무실에 요청하세요.');
}
function assertCanView(user, insp) {
  if (!insp) fail(404, '점검을 찾을 수 없습니다.');
  if (!isOffice(user) && insp.inspector_id !== user.id) fail(403, '권한이 없습니다.');
}
function itemWithInspection(itemId) {
  const item = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(itemId);
  if (!item) fail(404, '항목을 찾을 수 없습니다.');
  return { item, insp: getInspection(item.inspection_id) };
}
function photoWithInspection(photoId) {
  const photo = db.prepare('SELECT * FROM photos WHERE id = ?').get(photoId);
  if (!photo) fail(404, '사진을 찾을 수 없습니다.');
  const { item, insp } = itemWithInspection(photo.item_id);
  return { photo, item, insp };
}

app.get('/api/inspections', auth(), (req, res) => {
  const where = [];
  const args = [];
  if (!isOffice(req.user)) { where.push('i.inspector_id = ?'); args.push(req.user.id); }
  if (int(req.query.site_id)) { where.push('i.site_id = ?'); args.push(int(req.query.site_id)); }
  if (int(req.query.inspector_id)) { where.push('i.inspector_id = ?'); args.push(int(req.query.inspector_id)); }
  if (isDate(req.query.from)) { where.push('i.inspect_date >= ?'); args.push(req.query.from); }
  if (isDate(req.query.to)) { where.push('i.inspect_date <= ?'); args.push(req.query.to); }
  if (['draft', 'submitted'].includes(req.query.status)) { where.push('i.status = ?'); args.push(req.query.status); }
  if (req.query.q) {
    where.push('(s.name LIKE ? OR i.memo LIKE ? OR i.template_name LIKE ?)');
    const q = `%${str(req.query.q, 50)}%`; args.push(q, q, q);
  }
  const limit = Math.min(int(req.query.limit) || 200, 1000);
  const rows = db.prepare(`
    SELECT i.*, s.name AS site_name, u.name AS inspector_name,
      (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = i.id) AS item_count,
      (SELECT COUNT(DISTINCT it.id) FROM inspection_items it JOIN photos p ON p.item_id = it.id WHERE it.inspection_id = i.id) AS done_count,
      (SELECT COUNT(*) FROM inspection_items it JOIN photos p ON p.item_id = it.id WHERE it.inspection_id = i.id) AS photo_count,
      (SELECT COUNT(*) FROM inspection_items it WHERE it.inspection_id = i.id AND it.result = '불량') AS bad_count
    FROM inspections i JOIN sites s ON s.id = i.site_id JOIN users u ON u.id = i.inspector_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY i.inspect_date DESC, i.id DESC LIMIT ${limit}`).all(...args);
  res.json(rows);
});

app.post('/api/inspections', auth(), (req, res) => {
  const site = db.prepare('SELECT * FROM sites WHERE id = ? AND active = 1').get(int(req.body?.site_id));
  if (!site) fail(400, '현장을 선택하세요.');
  const tpl = db.prepare('SELECT * FROM templates WHERE id = ?').get(int(req.body?.template_id));
  if (!tpl) fail(400, '점검 양식을 선택하세요.');
  const date = isDate(req.body?.inspect_date) ? req.body.inspect_date : today();
  db.exec('BEGIN');
  try {
    const r = db.prepare('INSERT INTO inspections (site_id, template_name, inspector_id, inspect_date, memo) VALUES (?,?,?,?,?)')
      .run(site.id, tpl.name, req.user.id, date, str(req.body?.memo, 2000));
    const items = db.prepare('SELECT name, sort FROM template_items WHERE template_id = ? ORDER BY sort, id').all(tpl.id);
    const ins = db.prepare('INSERT INTO inspection_items (inspection_id, sort, name) VALUES (?,?,?)');
    items.forEach((it, i) => ins.run(r.lastInsertRowid, i + 1, it.name));
    db.exec('COMMIT');
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (e) { db.exec('ROLLBACK'); throw e; }
});

app.get('/api/inspections/:id', auth(), (req, res) => {
  const insp = db.prepare(`SELECT i.*, s.name AS site_name, s.address AS site_address, u.name AS inspector_name
    FROM inspections i JOIN sites s ON s.id = i.site_id JOIN users u ON u.id = i.inspector_id WHERE i.id = ?`).get(int(req.params.id));
  assertCanView(req.user, insp);
  insp.items = db.prepare('SELECT * FROM inspection_items WHERE inspection_id = ? ORDER BY sort, id').all(insp.id);
  const ps = db.prepare('SELECT id, item_id, width, height, caption, sort, created_at, edited_at, original_file IS NOT NULL AS edited FROM photos WHERE item_id = ? ORDER BY sort, id');
  for (const it of insp.items) it.photos = ps.all(it.id);
  insp.can_edit = isOffice(req.user) || (insp.inspector_id === req.user.id && insp.status === 'draft');
  res.json(insp);
});

app.put('/api/inspections/:id', auth(), (req, res) => {
  const insp = getInspection(int(req.params.id));
  const b = req.body || {};
  // 현장직원은 '제출' 처리만 상태 변경 가능, 내부직원은 '작성중'으로 되돌릴 수 있음
  if (b.status === 'draft' && insp && insp.status === 'submitted') {
    if (!isOffice(req.user)) fail(403, '제출 취소는 사무실에서만 할 수 있습니다.');
    db.prepare("UPDATE inspections SET status = 'draft', submitted_at = NULL WHERE id = ?").run(insp.id);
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
  if (b.status === 'submitted' && insp.status === 'draft') {
    db.prepare("UPDATE inspections SET status = 'submitted', submitted_at = datetime('now','localtime') WHERE id = ?").run(insp.id);
  }
  res.json({ ok: true });
});

app.delete('/api/inspections/:id', auth(), (req, res) => {
  const insp = getInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const files = db.prepare(`SELECT p.file, p.original_file FROM photos p JOIN inspection_items it ON it.id = p.item_id
    WHERE it.inspection_id = ?`).all(insp.id);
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
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/items/:id', auth(), (req, res) => {
  const { item, insp } = itemWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const b = req.body || {};
  const result = b.result !== undefined ? str(b.result, 10) : item.result;
  if (!['', '양호', '불량', '해당없음'].includes(result)) fail(400, '결과 값이 올바르지 않습니다.');
  const name = b.name !== undefined ? str(b.name, 100) || item.name : item.name;
  const note = b.note !== undefined ? str(b.note, 1000) : item.note;
  db.prepare('UPDATE inspection_items SET name = ?, result = ?, note = ? WHERE id = ?').run(name, result, note, item.id);
  res.json({ ok: true });
});

app.delete('/api/items/:id', auth(), (req, res) => {
  const { item, insp } = itemWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  const files = db.prepare('SELECT file, original_file FROM photos WHERE item_id = ?').all(item.id);
  db.prepare('DELETE FROM inspection_items WHERE id = ?').run(item.id);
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

app.post('/api/items/:id/photos', auth(), upload.single('photo'), (req, res) => {
  const { item, insp } = itemWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  if (!req.file) fail(400, '사진 파일이 없습니다.');
  const img = saveImage(req.file.buffer);
  const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM photos WHERE item_id = ?').get(item.id).s;
  const r = db.prepare('INSERT INTO photos (item_id, file, width, height, caption, sort, created_by) VALUES (?,?,?,?,?,?,?)')
    .run(item.id, img.name, img.width, img.height, str(req.body?.caption, 300), sort, req.user.id);
  res.status(201).json({ id: Number(r.lastInsertRowid) });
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
  if (b.item_id !== undefined) {
    // 다른 항목으로 이동 (같은 점검 안에서만)
    const target = db.prepare('SELECT * FROM inspection_items WHERE id = ?').get(int(b.item_id));
    if (!target || target.inspection_id !== insp.id) fail(400, '같은 점검의 항목으로만 옮길 수 있습니다.');
    itemId = target.id;
  }
  db.prepare('UPDATE photos SET caption = ?, item_id = ?, sort = ? WHERE id = ?').run(
    b.caption !== undefined ? str(b.caption, 300) : photo.caption,
    itemId,
    b.sort !== undefined ? int(b.sort) ?? photo.sort : photo.sort,
    photo.id,
  );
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
  res.json({ ok: true });
});

app.delete('/api/photos/:id', auth(), (req, res) => {
  const { photo, insp } = photoWithInspection(int(req.params.id));
  assertCanEdit(req.user, insp);
  db.prepare('DELETE FROM photos WHERE id = ?').run(photo.id);
  removeFile(photo.file); removeFile(photo.original_file);
  res.json({ ok: true });
});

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
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? '사진 용량이 너무 큽니다 (최대 25MB).' : err.message });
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
