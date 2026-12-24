'use strict';
// v2 흐름 테스트: 사업 → 양식 가져오기 → 장비 대장 엑셀 → 회차 → 장비 점검(형식별 값, 사진첩 칸) → 현황판 → 엑셀
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'maru-v2-'));
const app = require('../src/server');
const ExcelJS = require('exceljs');

function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x80); for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

let server, base;
test.before(async () => { server = app.listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

function client() {
  let cookie = '';
  return async (method, url, body, isForm) => {
    const headers = cookie ? { cookie } : {};
    if (body && !isForm) headers['content-type'] = 'application/json';
    const res = await fetch(base + url, { method, headers, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
}

// 머리글이 3번째 줄에 있고, 지점명 칸이 병합된(아래 칸이 빈) 장비 대장
async function equipmentXlsx() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('대상장비');
  ws.addRow(['대상 장비 리스트']);
  ws.addRow([]);
  ws.addRow(['연번', '지점 명', '장비명', '장비종류', '설치위치', '설치위치 주소', 'S/N']);
  ws.addRow([1, '가지점', '강우량계', '우량계', '옥상', '시험군 가면', 'A1']);
  ws.addRow([2, '', '적설계', '적설계', '마당', '', 'B1']);
  ws.addRow([3, '나지점', '강우량계', '우량계', '옥상', '시험군 나면', 'A2']);
  ws.mergeCells('B4:B5');
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('v2 사업·양식·장비·회차·점검 흐름', async () => {
  const admin = client();
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: 'maru1234' })).status, 200);

  const proj = await admin('POST', '/api/projects', { client: '시험군', name: '시험 사업', company: '마루', result_style: 'ox' });
  assert.equal(proj.status, 201);
  const pid = proj.data.id;
  assert.equal((await admin('POST', '/api/projects', { name: '' })).status, 400);

  // 양식 가져오기 (사업 전용)
  const tplFile = {
    format: 'maru-template/1', name: '우량계 점검표', equipment_type: '우량계', layout: 'album6',
    items: [
      { group: '외부', name: '외관', result_type: 'ok_bad' },
      { group: '전원', name: '배터리', result_type: 'number', unit: 'V', min: 11, max: 14.5 },
      { group: '기타', name: '검정일', result_type: 'date' },
      { group: '기타', name: '중복 여부', result_type: 'yes_no' },
    ],
    slots: ['전경', '내부', '청소', '시험', '완료', '기타'],
  };
  const imp = await admin('POST', `/api/templates/import?project_id=${pid}`, tplFile);
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  const tplId = imp.data.ids[0];
  assert.equal((await admin('POST', '/api/templates/import', { name: 'x', items: [{ name: 'a', result_type: 'bogus' }] })).status, 400);
  assert.equal((await admin('POST', '/api/templates/import', { format: 'other/9', name: 'x', items: ['a'] })).status, 400);
  const exp = await admin('GET', `/api/templates/${tplId}/export`);
  assert.deepEqual(exp.data.items, tplFile.items);
  assert.deepEqual(exp.data.slots, tplFile.slots);

  // 예전 방식(이름 배열)으로 양식 수정해도 동작
  const legacy = await admin('POST', '/api/templates', { name: '옛 방식', items: ['가', '나'] });
  assert.equal(legacy.status, 201);

  // 장비 대장 엑셀: 미리보기 → 저장 → 다시 올려도 중복 없음
  const fd = () => { const f = new FormData(); f.append('file', new Blob([xlsx]), 'eq.xlsx'); return f; };
  const xlsx = await equipmentXlsx();
  const dry = await admin('POST', `/api/projects/${pid}/equipment-import?dry=1`, fd(), true);
  assert.equal(dry.status, 200, JSON.stringify(dry.data));
  assert.equal(dry.data.saved, false);
  assert.equal(dry.data.rows.length, 3);
  assert.equal(dry.data.rows[1].site, '가지점');            // 병합 칸 이어 쓰기
  assert.equal(dry.data.rows[0].address, '시험군 가면');     // '설치위치 주소'는 주소로
  assert.equal(dry.data.rows[0].location, '옥상');
  const saved = await admin('POST', `/api/projects/${pid}/equipment-import`, fd(), true);
  assert.deepEqual([saved.data.sites_added, saved.data.equipment_added], [2, 3]);
  const again = await admin('POST', `/api/projects/${pid}/equipment-import`, fd(), true);
  assert.deepEqual([again.data.sites_added, again.data.equipment_added, again.data.equipment_updated], [0, 0, 3]);

  const detail = (await admin('GET', `/api/projects/${pid}`)).data;
  assert.equal(detail.sites.length, 2);
  const rain = detail.sites[0].equipment.find((e) => e.name === '강우량계');
  assert.equal(rain.template_id, tplId);                      // 장비종류로 양식 자동 연결
  assert.equal(detail.sites[0].equipment.find((e) => e.name === '적설계').template_id, null);
  assert.equal(detail.sites[0].client, '시험군');

  const form = await admin('GET', '/api/equipment-form.xlsx');
  assert.equal(form.status, 200);

  // 회차
  const round = await admin('POST', `/api/projects/${pid}/rounds`, { name: '2026년 1분기 정기점검' });
  assert.equal(round.status, 201);

  // 현장직원이 장비를 골라 점검 (양식은 장비에 연결된 것)
  assert.equal((await admin('POST', '/api/users', { username: 'lee', name: '이현장', role: 'field', password: 'field123' })).status, 201);
  const field = client();
  await field('POST', '/api/login', { username: 'lee', password: 'field123' });
  assert.equal((await field('POST', '/api/projects', { name: 'x' })).status, 403);
  assert.equal((await field('GET', '/api/rounds')).data.length, 1);
  const created = await field('POST', '/api/inspections', { equipment_id: rain.id, round_id: round.data.id });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  const insp = (await field('GET', `/api/inspections/${id}`)).data;
  assert.equal(insp.equipment_name, '강우량계');
  assert.equal(insp.layout, 'album6');
  assert.equal(insp.result_style, 'ox');
  assert.equal(insp.items.length, 4);
  assert.equal(insp.slots.length, 6);
  const [ok, batt, date, yn] = insp.items;
  assert.equal(batt.unit, 'V');

  // 형식별 값
  assert.equal((await field('PUT', `/api/items/${ok.id}`, { result: '양호' })).status, 200);
  assert.equal((await field('PUT', `/api/items/${batt.id}`, { value: '열둘' })).status, 400);
  assert.equal((await field('PUT', `/api/items/${batt.id}`, { value: '12.10' })).status, 200);
  assert.equal((await field('PUT', `/api/items/${date.id}`, { value: '2023-11' })).status, 200);
  assert.equal((await field('PUT', `/api/items/${date.id}`, { value: '23년' })).status, 400);
  assert.equal((await field('PUT', `/api/items/${yn.id}`, { value: '부' })).status, 400);
  assert.equal((await field('PUT', `/api/items/${yn.id}`, { value: '아니오' })).status, 200);

  // 사진첩 칸에 촬영 사진 올리기
  const pf = () => { const f = new FormData(); f.append('photo', new Blob([png(64, 48)], { type: 'image/png' }), 'p.png'); f.append('taken_at', '2026-03-10T10:00:00'); return f; };
  const up = await field('POST', `/api/slots/${insp.slots[0].id}/photos`, pf(), true);
  assert.equal(up.status, 201);
  const up2 = await field('POST', `/api/items/${ok.id}/photos`, pf(), true);
  assert.equal(up2.status, 201);
  // 칸 사이 옮기기, 항목 → 칸
  assert.equal((await field('PUT', `/api/photos/${up.data.id}`, { slot_id: insp.slots[1].id })).status, 200);
  assert.equal((await field('PUT', `/api/photos/${up2.data.id}`, { slot_id: insp.slots[2].id })).status, 200);
  let after = (await field('GET', `/api/inspections/${id}`)).data;
  assert.equal(after.slots[1].photos.length, 1);
  assert.equal(after.slots[2].photos.length, 1);
  assert.equal(after.items[0].photos.length, 0);
  assert.equal(after.slots[1].photos[0].taken_at, '2026-03-10T10:00:00');
  assert.equal((await field('GET', `/api/photos/${up.data.id}/file`)).status, 200);

  // 오프라인 재전송: 같은 client_key는 한 번만 저장, 칸 사진 교체
  const pk = () => { const f = pf(); f.append('client_key', 'k-photo-1'); f.append('replace', '1'); return f; };
  const r1 = await field('POST', `/api/slots/${insp.slots[3].id}/photos`, pk(), true);
  const r2 = await field('POST', `/api/slots/${insp.slots[3].id}/photos`, pk(), true);
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 200);
  assert.equal(r2.data.id, r1.data.id);
  const r3 = await field('POST', `/api/slots/${insp.slots[3].id}/photos`, (() => { const f = pf(); f.append('client_key', 'k-photo-2'); f.append('replace', '1'); return f; })(), true);
  assert.equal(r3.status, 201);
  after = (await field('GET', `/api/inspections/${id}`)).data;
  assert.equal(after.slots[3].photos.length, 1);
  assert.equal(after.slots[3].photos[0].id, r3.data.id);
  assert.equal((await field('DELETE', `/api/photos/${r3.data.id}`)).status, 200);

  // 현황판
  let board = (await admin('GET', `/api/rounds/${round.data.id}/board`)).data;
  assert.equal((await field('GET', `/api/rounds/${round.data.id}/board`)).status, 200);  // 현장 앱도 현황을 봄
  assert.equal(board.sites[0].equipment[0].template_name, '우량계 점검표');
  assert.deepEqual(board.summary, { equipment: 3, done: 0, draft: 1, todo: 2, confirmed: 0 });
  // 대시보드: 미완료 지점
  const dash = (await admin('GET', '/api/dashboard')).data.find((d) => d.round.id === round.data.id);
  assert.deepEqual(dash.sites, { total: 2, done: 0, pending: 2 });
  assert.deepEqual(dash.pending.map((p) => [p.name, p.state, p.left.map((e) => e.state)]), [['가지점', 'partial', ['draft', 'todo']], ['나지점', 'todo', ['todo']]]);
  assert.equal((await field('GET', '/api/dashboard')).status, 403);
  await field('PUT', `/api/inspections/${id}`, { status: 'submitted' });
  board = (await admin('GET', `/api/rounds/${round.data.id}/board`)).data;
  assert.equal(board.summary.done, 1);

  // 4단계: 사무실 검토 — 수정 기록, 사진 맞바꾸기, 불량 모아 보기, 확인완료 잠금
  assert.equal((await field('PUT', `/api/items/${ok.id}`, { result: '불량' })).status, 403);  // 제출 후 현장 수정 불가
  assert.equal((await admin('PUT', `/api/items/${batt.id}`, { value: '10.5' })).status, 200);
  assert.equal((await admin('PUT', `/api/photos/${up.data.id}`, { slot_id: insp.slots[2].id, swap: true })).status, 200);
  after = (await admin('GET', `/api/inspections/${id}`)).data;
  assert.equal(after.slots[2].photos[0].id, up.data.id);
  assert.equal(after.slots[1].photos[0].id, up2.data.id);
  const issues = (await admin('GET', `/api/rounds/${round.data.id}/issues`)).data;
  assert.deepEqual(issues.map((x) => x.name), ['배터리']);
  assert.equal((await field('GET', `/api/rounds/${round.data.id}/issues`)).status, 403);
  assert.equal((await field('PUT', `/api/inspections/${id}`, { status: 'confirmed' })).status, 403);
  assert.equal((await admin('POST', `/api/rounds/${round.data.id}/confirm`, { ids: [id] })).data.confirmed, 1);
  board = (await admin('GET', `/api/rounds/${round.data.id}/board`)).data;
  assert.equal(board.summary.confirmed, 1);
  const conf = (await admin('GET', `/api/inspections/${id}`)).data;
  assert.ok(conf.confirmed_at);
  assert.equal(conf.confirmed_by_name, '관리자');
  assert.equal(conf.can_edit, false);
  assert.equal((await admin('PUT', `/api/items/${batt.id}`, { value: '12' })).status, 403);  // 확인완료 후 잠금
  assert.equal((await admin('GET', `/api/inspections?status=confirmed&round_id=${round.data.id}`)).data.length, 1);
  assert.equal((await admin('PUT', `/api/inspections/${id}`, { status: 'submitted' })).status, 200);  // 확인 취소
  const hist = (await admin('GET', `/api/inspections/${id}/history`)).data;
  assert.deepEqual(hist.map((x) => x.action), ['확인 취소', '확인완료', '사진 맞바꿈', '값 변경', '제출']);
  assert.equal(hist[3].detail, '배터리: 12.1V → 10.5V');

  // 목록 필터, 엑셀
  const list = (await admin('GET', `/api/inspections?round_id=${round.data.id}`)).data;
  assert.equal(list.length, 1);
  assert.equal(list[0].photo_count, 2);
  const x = await admin('GET', `/api/export.xlsx?ids=${id}`);
  assert.equal(x.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.data);
  assert.equal(wb.worksheets[1].getImages().length, 2);
  const values = [];
  wb.worksheets[0].eachRow((r) => r.eachCell((c) => values.push(String(c.value))));
  assert.ok(values.includes('10.5V'));

  // 회차 마감 후에는 새 점검 불가
  await admin('PUT', `/api/rounds/${round.data.id}`, { status: 'closed' });
  assert.equal((await field('POST', '/api/inspections', { equipment_id: rain.id, round_id: round.data.id })).status, 400);

  // 점검 삭제 시 사진첩 사진 파일도 삭제
  await admin('PUT', `/api/inspections/${id}`, { status: 'draft' });
  const before = fs.readdirSync(path.join(process.env.DATA_DIR, 'uploads')).length;
  assert.equal((await admin('DELETE', `/api/inspections/${id}`)).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readdirSync(path.join(process.env.DATA_DIR, 'uploads')).length, before - 2);
});

test('v1 데이터베이스를 v2로 옮겨도 기존 점검·사진이 남는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maru-mig-'));
  const script = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(${JSON.stringify(path.join(dir, 'maru.db'))});
    db.exec(require('node:fs').readFileSync(${JSON.stringify(path.join(__dirname, 'fixtures', 'v1-schema.sql'))}, 'utf8'));
    db.exec(\`INSERT INTO users (username, password_hash, name, role) VALUES ('admin','x','관리자','admin');
      INSERT INTO sites (name) VALUES ('옛 현장');
      INSERT INTO templates (name) VALUES ('옛 양식');
      INSERT INTO template_items (template_id, sort, name) VALUES (1, 1, '전경');
      INSERT INTO inspections (site_id, template_name, inspector_id, inspect_date) VALUES (1, '옛 양식', 1, '2026-12-01');
      INSERT INTO inspection_items (inspection_id, sort, name, result) VALUES (1, 1, '전경', '양호');
      INSERT INTO photos (item_id, file, width, height, caption) VALUES (1, 'a.jpg', 10, 10, '설명');\`);
    db.close();
    process.env.DATA_DIR = ${JSON.stringify(dir)};
    const { db: v2 } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'db.js'))});
    console.log(JSON.stringify({
      version: v2.prepare('PRAGMA user_version').get().user_version,
      photo: v2.prepare('SELECT item_id, slot_id, caption FROM photos').get(),
      item: v2.prepare('SELECT result, result_type FROM inspection_items').get(),
      fk: v2.prepare('PRAGMA foreign_key_check').all().length,
      tplItems: v2.prepare('SELECT result_type FROM template_items').all().length,
    }));`;
  const out = spawnSync(process.execPath, ['--no-warnings=ExperimentalWarning', '-e', script], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const r = JSON.parse(out.stdout.trim().split('\n').pop());
  assert.equal(r.version, 5);
  assert.deepEqual({ ...r.photo }, { item_id: 1, slot_id: null, caption: '설명' });
  assert.deepEqual({ ...r.item }, { result: '양호', result_type: 'ok_bad' });
  assert.equal(r.fk, 0);
  assert.equal(r.tplItems, 1);  // v1 DB에는 시드를 다시 넣지 않음
});
