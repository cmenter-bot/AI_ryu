-- v1 (2026-12-16) 스키마: 마이그레이션 테스트용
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
