'use strict';
// 5단계: 회사 원본 엑셀 양식 채우기 (가짜 양식으로 시험 — 실제 회사 양식은 저장소에 넣지 않는다)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'maru-form-'));
const app = require('../src/server');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { fillForm, checkMap, excelDate } = require('../src/formfill');

function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x80); for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 가짜 원본 양식: 표지(이름 붙은 칸), 리스트, 점검표(세로 블록 2개), 사진첩(가로 블록 2개, 지난번 사진 1장)
async function sampleForm() {
  const wb = new ExcelJS.Workbook();
  const cover = wb.addWorksheet('표지');
  cover.getCell('A1').value = '시험 유지보수 점검';
  cover.getCell('B3').value = new Date(Date.UTC(2026, 0, 1)); cover.getCell('B3').numFmt = 'yyyy-mm-dd';
  wb.definedNames.add("'표지'!$B$3", '점검일자');
  const list = wb.addWorksheet('리스트');
  list.addRow(['지점', '점검일']); list.addRow(['가지점', null]); list.addRow(['나지점', null]);
  const ck = wb.addWorksheet('점검표');
  for (const base of [0, 10]) {
    ck.getCell(`A${base + 2}`).value = '지점명'; ck.getCell(`B${base + 2}`).value = base ? '나지점' : '가지점';
    ['외관', '배선', '전압'].forEach((n, i) => {
      ck.getCell(`A${base + 4 + i}`).value = n;
      ck.getCell(`D${base + 4 + i}`).value = '정상 , 이상';
      ck.getCell(`E${base + 4 + i}`).value = '지난번 비고';
    });
    ck.getCell(`A${base + 8}`).value = '특이사항';
    ck.getCell(`B${base + 8}`).value = { formula: `"지점: "&B${base + 2}`, result: '지점: 가지점' };
  }
  const al = wb.addWorksheet('사진첩');
  for (const c of [0, 4]) {
    const col = (n) => String.fromCharCode(65 + c + n);
    al.getCell(`${col(1)}2`).value = c ? '나지점' : '가지점';
    al.mergeCells(`${col(0)}4:${col(2)}4`); al.getRow(4).height = 120;
    al.getCell(`${col(0)}5`).value = '예전 캡션';
  }
  const old = wb.addImage({ buffer: png(40, 30), extension: 'png' });
  al.addImage(old, { tl: { col: 4.2, row: 3.2 }, ext: { width: 80, height: 60 } });  // 나지점 사진 칸의 지난번 사진
  const logo = wb.addImage({ buffer: png(20, 20), extension: 'png' });
  al.addImage(logo, { tl: { col: 0, row: 0 }, ext: { width: 20, height: 20 } });     // 로고 (지우면 안 됨)
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const MAP = {
  format: 'maru-form/1', name: '시험 양식',
  cells: [{ cell: 'named:점검일자', value: '{first_date}', type: 'date' }, { cell: "'표지'!A2", value: '{round}' }],
  sections: [
    { sheet: '리스트', type: 'table', key: 'A2:A3', set: { B: { value: '{date}', type: 'date' } } },
    { sheet: '점검표', block: { key: 'B2', rows: 10, count: 2 }, clear: ['E4:E6'],
      items: [{ item: 0, circle: 'D4', note: 'E4' }, { item: 1, circle: 'D5', note: 'E5' }, { item: '배터리 전압', result: 'D6' }],
      values: [{ cell: 'C8', value: '{item:특이사항|앞:- }' }] },
    { sheet: '사진첩', block: { key: 'B2', cols: 4, count: 2 }, photos: [{ slot: 0, range: 'A4:C4', caption: 'A5' }] },
  ],
};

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

test('양식 지도 검사', async () => {
  const buf = await sampleForm();
  assert.deepEqual(await checkMap(buf, MAP), []);
  const bad = await checkMap(buf, { ...MAP, sections: [{ sheet: '없는시트' }], cells: [{ cell: 'named:없는이름' }] });
  assert.equal(bad.length, 2);
});

test('사업 양식 올리기 → 회차 내용으로 원본 양식 채워 받기', async () => {
  const admin = client();
  await admin('POST', '/api/login', { username: 'admin', password: 'maru1234' });
  const pid = (await admin('POST', '/api/projects', { name: '시험 사업', client: '시험군' })).data.id;
  const tpl = await admin('POST', '/api/templates/import', { format: 'maru-template/1', name: '시험 점검표', equipment_type: '시험장비', layout: 'album6',
    items: [{ name: '외관' }, { name: '배선' }, { name: '배터리 전압', result_type: 'number', unit: 'V' }, { name: '특이사항', result_type: 'text' }], slots: ['전경'] });
  const tid = tpl.data.ids[0];
  const round = (await admin('POST', `/api/projects/${pid}/rounds`, { name: '2026년 1분기' })).data;
  const ids = [];
  for (const [site, date] of [['나지점', '2026-03-05'], ['가지점', '2026-03-04']]) {
    const s = (await admin('POST', '/api/sites', { name: site, project_id: pid })).data;
    const e = (await admin('POST', `/api/sites/${s.id}/equipment`, { name: '시험장비', type: '시험장비', template_id: tid })).data;
    const i = (await admin('POST', '/api/inspections', { equipment_id: e.id, round_id: round.id })).data;
    const d = (await admin('GET', `/api/inspections/${i.id}`)).data;
    await admin('PUT', `/api/inspections/${i.id}`, { inspect_date: date });
    await admin('PUT', `/api/items/${d.items[0].id}`, { result: '양호' });
    await admin('PUT', `/api/items/${d.items[1].id}`, { result: site === '나지점' ? '불량' : '양호', note: site === '나지점' ? '배선 교체' : '' });
    await admin('PUT', `/api/items/${d.items[2].id}`, { value: '12.6' });
    await admin('PUT', `/api/items/${d.items[3].id}`, { value: site === '가지점' ? '이상 없음' : '' });
    const f = new FormData(); f.append('photo', new Blob([png(64, 48)], { type: 'image/png' }), 'p.png');
    await admin('POST', `/api/slots/${d.slots[0].id}/photos`, f, true);
    await admin('PUT', `/api/inspections/${i.id}`, { status: 'submitted' });
    ids.push(i.id);
  }

  // 양식 올리기 (지도와 함께). 지도가 원본과 안 맞으면 거절
  const up = (map) => { const f = new FormData(); f.append('file', new Blob([fs.readFileSync(formPath)]), 'sample.xlsx'); f.append('map_text', JSON.stringify(map)); return f; };
  const formPath = path.join(process.env.DATA_DIR, 'sample.xlsx');
  fs.writeFileSync(formPath, await sampleForm());
  assert.equal((await admin('POST', `/api/projects/${pid}/forms`, up({ ...MAP, sections: [{ sheet: '없음' }] }), true)).status, 400);
  const notExcel = new FormData(); notExcel.append('file', new Blob(['hello']), 'x.xlsx');
  const ne = await admin('POST', `/api/projects/${pid}/forms`, notExcel, true);
  assert.equal(ne.status, 400);
  assert.match(ne.data.error, /열 수 없습니다/);
  const created = await admin('POST', `/api/projects/${pid}/forms`, up(MAP), true);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const forms = (await admin('GET', `/api/projects/${pid}/forms`)).data;
  assert.equal(forms[0].name, '시험 양식');
  assert.deepEqual(forms[0].sections, ['리스트', '점검표', '사진첩']);

  const check = (await admin('GET', `/api/rounds/${round.id}/form-check?form_id=${forms[0].id}`)).data;
  assert.equal(check.count, 2);
  assert.equal(check.unplaced.length, 0);
  assert.deepEqual(check.placed.filter((p) => p.sheet === '사진첩').map((p) => [p.site, p.block, p.photos]), [['가지점', 1, 1], ['나지점', 2, 1]]);

  const x = await admin('GET', `/api/rounds/${round.id}/form.xlsx?form_id=${forms[0].id}`);
  assert.equal(x.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.data);
  const v = (sheet, ref) => { const c = wb.getWorksheet(sheet).getCell(ref).value; return c && c.richText ? c.richText.map((t) => t.text).join('') : c; };
  assert.equal(new Date(v('표지', 'B3')).toISOString().slice(0, 10), '2026-03-04');
  assert.equal(v('표지', 'A2'), '2026년 1분기');
  assert.equal(v('리스트', 'B3'), excelDate('2026-03-05'));   // 날짜 서식 없는 칸은 날짜 숫자로
  assert.equal(v('점검표', 'D6'), 12.6);                // 숫자는 숫자로
  assert.equal(v('점검표', 'C8'), '- 이상 없음');
  assert.equal(v('점검표', 'E4'), null);                 // 지난번 비고 지움
  assert.equal(v('점검표', 'E15'), '배선 교체');
  assert.equal(v('점검표', 'D14'), '정상 , 이상');       // 원래 글자는 그대로, 동그라미는 도형으로
  assert.equal(v('사진첩', 'A5'), '전경');
  assert.equal(v('사진첩', 'E5'), '전경');
  // 그림: 로고 1 + 새 사진 2 (지난번 사진은 지움)
  assert.equal(wb.getWorksheet('사진첩').getImages().length, 3);
  const zip = await JSZip.loadAsync(x.data);
  const drawings = await Promise.all(Object.keys(zip.files).filter((f) => /^xl\/drawings\/drawing\d+\.xml$/.test(f)).map((f) => zip.file(f).async('string')));
  const ellipses = drawings.join('').match(/prst="ellipse"/g) || [];
  assert.equal(ellipses.length, 4);
  // 사진은 병합된 사진 칸 모서리에 꽉 맞춤 (나지점 E4:G4)
  assert.match(drawings.join(''), /<xdr:from><xdr:col>4<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>3<\/xdr:row><xdr:rowOff>0<\/xdr:rowOff><\/xdr:from><xdr:to><xdr:col>7<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>4<\/xdr:row><xdr:rowOff>0<\/xdr:rowOff><\/xdr:to><xdr:pic>/);                       // 두 지점 × 두 항목
  assert.ok(!zip.file('xl/calcChain.xml'));
  assert.match(await zip.file('xl/workbook.xml').async('string'), /fullCalcOnLoad="1"/);
  // 수식 결과값도 새로 계산해 둠 (다시 계산하지 않는 휴대폰 미리보기용)
  assert.match(await zip.file('xl/worksheets/sheet3.xml').async('string'), /<c r="B18" t="str"><f>[^<]*<\/f><v>지점: 나지점<\/v><\/c>/);
  // 원본에 없던 칸은 건드리지 않음: 수식 유지
  assert.match(await zip.file('xl/worksheets/sheet3.xml').async('string'), /<f>&quot;지점: &quot;&amp;B2<\/f>/);

  // 확인완료만 고르면 아직 없음
  assert.equal((await admin('GET', `/api/rounds/${round.id}/form-check?form_id=${forms[0].id}&include=confirmed`)).data.count, 0);
  assert.equal((await admin('DELETE', `/api/forms/${forms[0].id}`)).status, 200);
});

test('블록이 모자라면 못 넣은 점검으로 알려 준다', async () => {
  const buf = await sampleForm();
  const insp = (site) => ({ site, equipment: '', date: '2026-01-02', template: 'x', items: [], slots: [], vars: {} });
  const { report } = await fillForm(buf, { format: 'maru-form/1', sections: [{ sheet: '점검표', block: { key: 'B2', rows: 10, count: 2 } }] },
    { vars: {}, inspections: [insp('가지점'), insp('다지점'), insp('라지점')] });
  assert.deepEqual(report.placed.map((p) => p.block), [1]);
  assert.deepEqual(report.unplaced.map((p) => p.site), ['다지점', '라지점']);
});
