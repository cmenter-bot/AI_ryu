'use strict';
// 서버 API 흐름 테스트: 로그인 → 현장/계정 → 점검 → 사진 → 수정·복원 → 엑셀
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'maru-test-'));
const app = require('../src/server');
const ExcelJS = require('exceljs');

// 단색 PNG 생성 (외부 라이브러리 없이)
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
const photoForm = (w, h) => { const fd = new FormData(); fd.append('photo', new Blob([png(w, h)], { type: 'image/png' }), 'p.png'); return fd; };

test('전체 흐름', async () => {
  const admin = client();
  assert.equal((await admin('GET', '/api/me')).status, 401);
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: 'wrong' })).status, 401);
  assert.equal((await admin('POST', '/api/login', { username: 'admin', password: 'maru1234' })).status, 200);

  const site = await admin('POST', '/api/sites', { name: '대관령 AWS', address: '강원 평창군', client: '기상청' });
  assert.equal(site.status, 201);
  assert.equal((await admin('POST', '/api/users', { username: 'kim', name: '김현장', role: 'field', password: 'field123' })).status, 201);
  const tpls = (await admin('GET', '/api/templates')).data;
  assert.ok(tpls.length >= 3);

  const field = client();
  assert.equal((await field('POST', '/api/login', { username: 'kim', password: 'field123' })).status, 200);
  assert.equal((await field('GET', '/api/users')).status, 403);
  assert.equal((await field('GET', '/api/export.xlsx?ids=1')).status, 403);
  const created = await field('POST', '/api/inspections', { site_id: site.data.id, template_id: tpls[0].id, inspect_date: '2026-12-16' });
  assert.equal(created.status, 201);
  const id = created.data.id;
  let insp = (await field('GET', `/api/inspections/${id}`)).data;
  assert.equal(insp.items.length, tpls[0].items.length);

  // 사진 업로드: 가로/세로 사진 + 잘못된 파일 거부
  const it0 = insp.items[0].id, it1 = insp.items[1].id;
  assert.equal((await field('POST', `/api/items/${it0}/photos`, photoForm(800, 600), true)).status, 201);
  assert.equal((await field('POST', `/api/items/${it0}/photos`, photoForm(600, 900), true)).status, 201);
  assert.equal((await field('POST', `/api/items/${it1}/photos`, photoForm(1000, 750), true)).status, 201);
  const bad = new FormData(); bad.append('photo', new Blob(['hello']), 'x.txt');
  assert.equal((await field('POST', `/api/items/${it1}/photos`, bad, true)).status, 400);
  assert.equal((await field('PUT', `/api/items/${it0}`, { result: '불량', note: '센서 오염' })).status, 200);

  // 다른 현장직원은 볼 수 없음
  await admin('POST', '/api/users', { username: 'lee', name: '이현장', role: 'field', password: 'field123' });
  const other = client();
  await other('POST', '/api/login', { username: 'lee', password: 'field123' });
  assert.equal((await other('GET', `/api/inspections/${id}`)).status, 403);
  assert.equal((await other('GET', '/api/inspections')).data.length, 0);

  // 제출 후 현장직원 수정 불가
  assert.equal((await field('PUT', `/api/inspections/${id}`, { status: 'submitted' })).status, 200);
  assert.equal((await field('POST', `/api/items/${it0}/photos`, photoForm(10, 10), true)).status, 403);

  // 내부직원: 사진 수정 → 원본 보관 → 복원
  insp = (await admin('GET', `/api/inspections/${id}`)).data;
  const pid = insp.items[0].photos[0].id;
  const fd = new FormData(); fd.append('photo', new Blob([png(400, 300)], { type: 'image/png' }), 'e.png');
  assert.equal((await admin('PUT', `/api/photos/${pid}/image`, fd, true)).status, 200);
  insp = (await admin('GET', `/api/inspections/${id}`)).data;
  assert.equal(insp.items[0].photos[0].edited, 1);
  assert.equal(insp.items[0].photos[0].width, 400);
  assert.equal((await admin('POST', `/api/photos/${pid}/restore`)).status, 200);
  insp = (await admin('GET', `/api/inspections/${id}`)).data;
  assert.equal(insp.items[0].photos[0].width, 800);
  assert.equal((await admin('PUT', `/api/photos/${pid}`, { caption: '로거함 내부 먼지' })).status, 200);
  const file = await admin('GET', `/api/photos/${pid}/file`);
  assert.equal(file.status, 200);

  // 엑셀 사진대지
  const x = await admin('GET', `/api/export.xlsx?ids=${id}`);
  assert.equal(x.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.data);
  assert.equal(wb.worksheets.length, 2);
  const photoSheet = wb.worksheets[1];
  assert.equal(photoSheet.getImages().length, 3);
  assert.equal(photoSheet.getCell('A1').value, '현장점검 사진대지');
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'sample.xlsx'), x.data);
  console.log('sample:', path.join(process.env.DATA_DIR, 'sample.xlsx'));
});
