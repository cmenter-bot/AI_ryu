'use strict';
// SQLite 데이터베이스 (Node 내장 node:sqlite 사용, 별도 설치 불필요)
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./password');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'maru.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('field','office','admin')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
-- 현장(관측소/설치장소)
CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  client TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
-- 점검 양식 (장비 종류별 사진 항목 목록)
CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS template_items (
  id INTEGER PRIMARY KEY,
  template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL,
  name TEXT NOT NULL
);
-- 점검 1건
CREATE TABLE IF NOT EXISTS inspections (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  template_name TEXT NOT NULL,
  inspector_id INTEGER NOT NULL REFERENCES users(id),
  inspect_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted')),
  memo TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  submitted_at TEXT
);
-- 점검의 항목 (양식에서 복사되어 생성, 이후 양식이 바뀌어도 기록은 유지)
CREATE TABLE IF NOT EXISTS inspection_items (
  id INTEGER PRIMARY KEY,
  inspection_id INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL,
  name TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '' CHECK (result IN ('','양호','불량','해당없음')),
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES inspection_items(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  original_file TEXT,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  edited_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_insp ON inspection_items(inspection_id);
CREATE INDEX IF NOT EXISTS idx_photos_item ON photos(item_id);
`);

// 최초 실행 시 기본 데이터
function seed() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return;
  const adminPw = process.env.ADMIN_PASSWORD || 'maru1234';
  db.prepare('INSERT INTO users (username, password_hash, name, role) VALUES (?,?,?,?)')
    .run('admin', hashPassword(adminPw), '관리자', 'admin');

  const tpl = (name, items) => {
    const { lastInsertRowid } = db.prepare('INSERT INTO templates (name) VALUES (?)').run(name);
    const ins = db.prepare('INSERT INTO template_items (template_id, sort, name) VALUES (?,?,?)');
    items.forEach((it, i) => ins.run(lastInsertRowid, i + 1, it));
  };
  tpl('자동기상관측장비(AWS) 정기점검', [
    '점검 전 현장 전경', '함체(로거함) 외관', '데이터로거', '전원부·축전지', '통신장비',
    '풍향·풍속계', '기온·습도 센서', '강우량계', '기압계', '접지·피뢰설비', '점검 후 현장 전경',
  ]);
  tpl('강우량계 점검', ['점검 전 전경', '수수구·여과망 청소', '전도형 버킷', '케이블·커넥터', '점검 후 전경']);
  tpl('일반 장비 유지보수', ['작업 전', '작업 중', '교체 부품', '작업 후']);
}
seed();

module.exports = { db, DATA_DIR, UPLOAD_DIR };
