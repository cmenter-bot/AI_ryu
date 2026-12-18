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

// ───────── v2: 사업·회차·장비, 점검표 항목 형식, 사진첩 칸 ─────────
// PRAGMA user_version 으로 한 번만 실행. 기존 v1 데이터는 그대로 두고 칸만 늘린다.
const RESULT_TYPES = ['ok_bad', 'yes_no', 'number', 'date', 'text'];
const LAYOUTS = ['items', 'sheet2', 'album6', 'steps3'];

function migrate() {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version >= 2) return;
  db.exec('PRAGMA foreign_keys = OFF; BEGIN');
  try {
    db.exec(`
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  client TEXT NOT NULL DEFAULT '',          -- 발주처
  name TEXT NOT NULL,                       -- 사업(용역)명
  company TEXT NOT NULL DEFAULT '',         -- 출력물에 찍을 수행업체명
  result_style TEXT NOT NULL DEFAULT 'ox' CHECK (result_style IN ('ox','normal')),  -- ○/× 또는 정상/이상
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
-- 회차: 2026년 1분기 정기점검, 긴급보수 1건 등
CREATE TABLE rounds (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular','emergency')),
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX idx_rounds_project ON rounds(project_id);

ALTER TABLE sites ADD COLUMN project_id INTEGER REFERENCES projects(id);
ALTER TABLE sites ADD COLUMN code TEXT NOT NULL DEFAULT '';
ALTER TABLE sites ADD COLUMN sort INTEGER NOT NULL DEFAULT 0;

-- 장비: 지점 안의 점검 대상 1대
CREATE TABLE equipment (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '',            -- 장비종류 (양식 고르는 기준)
  location TEXT NOT NULL DEFAULT '',        -- 설치위치
  serial TEXT NOT NULL DEFAULT '',
  installed TEXT NOT NULL DEFAULT '',       -- 설치·교체연도
  template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_equipment_site ON equipment(site_id);

ALTER TABLE templates ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE templates ADD COLUMN equipment_type TEXT NOT NULL DEFAULT '';
ALTER TABLE templates ADD COLUMN layout TEXT NOT NULL DEFAULT 'items';
ALTER TABLE templates ADD COLUMN description TEXT NOT NULL DEFAULT '';

ALTER TABLE template_items ADD COLUMN group_name TEXT NOT NULL DEFAULT '';
ALTER TABLE template_items ADD COLUMN result_type TEXT NOT NULL DEFAULT 'ok_bad';
ALTER TABLE template_items ADD COLUMN unit TEXT NOT NULL DEFAULT '';
ALTER TABLE template_items ADD COLUMN min REAL;
ALTER TABLE template_items ADD COLUMN max REAL;

-- 사진첩 칸 (예: 6장형의 칸별 캡션)
CREATE TABLE template_slots (
  id INTEGER PRIMARY KEY,
  template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL,
  caption TEXT NOT NULL
);

ALTER TABLE inspections ADD COLUMN round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL;
ALTER TABLE inspections ADD COLUMN equipment_id INTEGER REFERENCES equipment(id) ON DELETE SET NULL;
ALTER TABLE inspections ADD COLUMN template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL;
ALTER TABLE inspections ADD COLUMN layout TEXT NOT NULL DEFAULT 'items';

ALTER TABLE inspection_items ADD COLUMN group_name TEXT NOT NULL DEFAULT '';
ALTER TABLE inspection_items ADD COLUMN result_type TEXT NOT NULL DEFAULT 'ok_bad';
ALTER TABLE inspection_items ADD COLUMN unit TEXT NOT NULL DEFAULT '';
ALTER TABLE inspection_items ADD COLUMN min REAL;
ALTER TABLE inspection_items ADD COLUMN max REAL;
ALTER TABLE inspection_items ADD COLUMN value TEXT NOT NULL DEFAULT '';   -- 숫자·날짜·글자·예/아니오 값

CREATE TABLE inspection_slots (
  id INTEGER PRIMARY KEY,
  inspection_id INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL,
  caption TEXT NOT NULL
);
CREATE INDEX idx_slots_insp ON inspection_slots(inspection_id);

-- 사진: 항목 사진 또는 사진첩 칸 사진. item_id NOT NULL 을 풀기 위해 테이블을 다시 만든다.
CREATE TABLE photos_v2 (
  id INTEGER PRIMARY KEY,
  item_id INTEGER REFERENCES inspection_items(id) ON DELETE CASCADE,
  slot_id INTEGER REFERENCES inspection_slots(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  original_file TEXT,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  taken_at TEXT,
  lat REAL,
  lng REAL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  edited_at TEXT,
  CHECK ((item_id IS NULL) <> (slot_id IS NULL))
);
INSERT INTO photos_v2 (id, item_id, file, original_file, width, height, caption, sort, created_by, created_at, edited_at)
  SELECT id, item_id, file, original_file, width, height, caption, sort, created_by, created_at, edited_at FROM photos;
DROP TABLE photos;
ALTER TABLE photos_v2 RENAME TO photos;
CREATE INDEX idx_photos_item ON photos(item_id);
CREATE INDEX idx_photos_slot ON photos(slot_id);
PRAGMA user_version = 2;
`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}
migrate();

// v3: 휴대폰에서 다시 보낸 같은 요청을 한 번만 저장하기 위한 키
function migrate3() {
  if (db.prepare('PRAGMA user_version').get().user_version >= 3) return;
  db.exec(`BEGIN;
ALTER TABLE inspections ADD COLUMN client_key TEXT;
CREATE UNIQUE INDEX idx_insp_client_key ON inspections(client_key) WHERE client_key IS NOT NULL;
ALTER TABLE photos ADD COLUMN client_key TEXT;
CREATE UNIQUE INDEX idx_photos_client_key ON photos(client_key) WHERE client_key IS NOT NULL;
PRAGMA user_version = 3;
COMMIT;`);
}
migrate3();

// v4: 사무실 확인완료(확인자·시각)와 수정 기록
function migrate4() {
  if (db.prepare('PRAGMA user_version').get().user_version >= 4) return;
  db.exec(`BEGIN;
ALTER TABLE inspections ADD COLUMN confirmed_at TEXT;
ALTER TABLE inspections ADD COLUMN confirmed_by INTEGER REFERENCES users(id);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  user_id INTEGER REFERENCES users(id),
  inspection_id INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_audit_insp ON audit_log(inspection_id, id);
PRAGMA user_version = 4;
COMMIT;`);
}
migrate4();

// v5: 사업별 회사 원본 엑셀 양식과 양식 지도
function migrate5() {
  if (db.prepare('PRAGMA user_version').get().user_version >= 5) return;
  db.exec(`BEGIN;
CREATE TABLE forms (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  file TEXT NOT NULL,
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  map TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
PRAGMA user_version = 5;
COMMIT;`);
}
migrate5();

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

  // v2 예시 양식: 점검표 + 사진첩 6장형 (실제 발주처 양식은 관리 웹에서 가져오기로 등록)
  const { lastInsertRowid: exId } = db.prepare(`INSERT INTO templates (name, equipment_type, layout, description)
    VALUES (?,?,?,?)`).run('예시) 우량계 점검표 + 사진첩 6장', '우량계', 'album6', '항목 형식과 사진첩 칸 사용 예시');
  const exItem = db.prepare(`INSERT INTO template_items (template_id, sort, group_name, name, result_type, unit, min, max)
    VALUES (?,?,?,?,?,?,?,?)`);
  [
    ['외부', '외관 상태', 'ok_bad'], ['외부', '수수구 이물질', 'ok_bad'],
    ['내부', '센서 동작', 'ok_bad'], ['전원', '배터리 전압', 'number', 'V', 11, 14.5],
    ['통신', '자료 전송 상태', 'ok_bad'], ['기타', '특이사항', 'text'],
  ].forEach(([g, n, t, u = '', mn = null, mx = null], i) => exItem.run(exId, i + 1, g, n, t, u, mn, mx));
  const exSlot = db.prepare('INSERT INTO template_slots (template_id, sort, caption) VALUES (?,?,?)');
  ['장비 전경', '외부 점검', '내부 점검', '청소', '동작 시험', '점검 완료'].forEach((c, i) => exSlot.run(exId, i + 1, c));
}
seed();

module.exports = { db, DATA_DIR, UPLOAD_DIR, RESULT_TYPES, LAYOUTS };
