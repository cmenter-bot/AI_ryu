'use strict';
// 서버 라우트들이 함께 쓰는 도우미
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const int = (v) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? n : null; };
const num = (v) => { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v, max = 500) => (v == null ? '' : String(v).trim().slice(0, max));
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const OFFICE = ['office', 'admin'];
const isOffice = (u) => OFFICE.includes(u.role);
const auth = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, '로그인이 필요합니다.'));
  if (roles.length && !roles.includes(req.user.role)) return next(new HttpError(403, '권한이 없습니다.'));
  next();
};
// 트랜잭션: fn 안에서 오류가 나면 모두 취소
function tx(db, fn) {
  db.exec('BEGIN');
  try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
module.exports = { HttpError, fail, int, num, str, isDate, OFFICE, isOffice, auth, tx };
