'use strict';
// 점검 사진대지 엑셀 생성
// 점검 1건마다: [점검항목] 요약 시트 1장 + [사진대지] 시트 1장 (사진 2장씩 한 줄)
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { db, UPLOAD_DIR } = require('./db');

const EMU_PER_PX = 9525;
const PHOTO_COL_WIDTH = 48;              // 글자 단위
const GAP_COL_WIDTH = 2;
const PHOTO_ROW_HEIGHT = 200;            // 포인트
const colPx = (w) => Math.trunc(w * 7 + 5);
const rowPx = (pt) => Math.round((pt * 96) / 72);

const thin = { style: 'thin', color: { argb: 'FF808080' } };
const box = { top: thin, left: thin, bottom: thin, right: thin };
const FONT = '맑은 고딕';

function loadInspection(id) {
  const insp = db.prepare(`
    SELECT i.*, s.name AS site_name, s.address AS site_address, s.client AS site_client, u.name AS inspector_name
    FROM inspections i JOIN sites s ON s.id = i.site_id JOIN users u ON u.id = i.inspector_id
    WHERE i.id = ?`).get(id);
  if (!insp) return null;
  insp.items = db.prepare('SELECT * FROM inspection_items WHERE inspection_id = ? ORDER BY sort, id').all(id);
  const photoStmt = db.prepare('SELECT * FROM photos WHERE item_id = ? ORDER BY sort, id');
  for (const it of insp.items) it.photos = photoStmt.all(it.id);
  insp.slots = db.prepare('SELECT * FROM inspection_slots WHERE inspection_id = ? ORDER BY sort, id').all(id);
  const slotStmt = db.prepare('SELECT * FROM photos WHERE slot_id = ? ORDER BY sort, id');
  for (const sl of insp.slots) sl.photos = slotStmt.all(sl.id);
  return insp;
}

// 시트 이름: 엑셀 제한(31자, 특수문자 금지) + 중복 방지
function sheetName(wb, base) {
  let name = base.replace(/[\\/?*\[\]:]/g, ' ').slice(0, 28).trim() || '시트';
  let n = 2;
  let candidate = name;
  while (wb.getWorksheet(candidate)) candidate = `${name.slice(0, 26)}(${n++})`;
  return candidate;
}

function headerBlock(ws, insp, lastCol) {
  ws.mergeCells(1, 1, 1, lastCol);
  const t = ws.getCell(1, 1);
  t.value = '현장점검 사진대지';
  t.font = { name: FONT, size: 18, bold: true };
  t.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 34;

  const info = [
    ['현장명', insp.site_name, '점검일', insp.inspect_date],
    ['주소', insp.site_address || '-', '점검자', insp.inspector_name],
    ['점검양식', insp.template_name, '발주처', insp.site_client || '-'],
  ];
  return info;
}

function addSummarySheet(wb, insp) {
  const ws = wb.addWorksheet(sheetName(wb, `${insp.inspect_date} ${insp.site_name} 항목`), {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  ws.columns = [{ width: 10 }, { width: 30 }, { width: 10 }, { width: 8 }, { width: 44 }];
  const info = headerBlock(ws, insp, 5);
  ws.getCell(1, 1).value = '현장점검 결과';
  let r = 3;
  for (const [k1, v1, k2, v2] of info) {
    ws.getCell(r, 1).value = k1;
    ws.getCell(r, 2).value = v1;
    ws.getCell(r, 3).value = k2;
    ws.mergeCells(r, 4, r, 5); ws.getCell(r, 4).value = v2;
    for (const c of [1, 3]) { ws.getCell(r, c).font = { name: FONT, bold: true }; ws.getCell(r, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF3F8' } }; }
    for (let c = 1; c <= 5; c++) ws.getCell(r, c).border = box;
    r++;
  }
  if (insp.memo) {
    ws.getCell(r, 1).value = '비고';
    ws.getCell(r, 1).font = { name: FONT, bold: true };
    ws.mergeCells(r, 2, r, 5);
    ws.getCell(r, 2).value = insp.memo;
    ws.getCell(r, 2).alignment = { wrapText: true, vertical: 'top' };
    for (let c = 1; c <= 5; c++) ws.getCell(r, c).border = box;
    r++;
  }
  r++;
  const head = ['번호', '점검항목', '결과', '사진', '점검내용'];
  head.forEach((h, i) => {
    const c = ws.getCell(r, i + 1);
    c.value = h; c.font = { name: FONT, bold: true }; c.border = box;
    c.alignment = { horizontal: 'center' };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDE6F0' } };
  });
  r++;
  insp.items.forEach((it, i) => {
    const shown = it.result_type === 'ok_bad' || !it.result_type ? it.result : (it.value ? `${it.value}${it.unit || ''}` : '');
    const name = it.group_name ? `[${it.group_name}] ${it.name}` : it.name;
    const vals = [i + 1, name, shown || '-', `${it.photos.length}장`, it.note];
    vals.forEach((v, j) => {
      const c = ws.getCell(r, j + 1);
      c.value = v; c.border = box; c.font = { name: FONT, color: it.result === '불량' && j === 2 ? { argb: 'FFC00000' } : undefined };
      c.alignment = { vertical: 'middle', wrapText: j === 4, horizontal: [0, 2, 3].includes(j) ? 'center' : 'left' };
    });
    r++;
  });
}

function addPhotoSheet(wb, insp) {
  const ws = wb.addWorksheet(sheetName(wb, `${insp.inspect_date} ${insp.site_name} 사진`), {
    pageSetup: {
      paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
    },
    headerFooter: { oddFooter: '&C&P / &N' },
  });
  ws.columns = [{ width: PHOTO_COL_WIDTH }, { width: GAP_COL_WIDTH }, { width: PHOTO_COL_WIDTH }];
  const info = headerBlock(ws, insp, 3);
  let r = 2;
  ws.mergeCells(r, 1, r, 3);
  ws.getCell(r, 1).value = info.map(([k1, v1, k2, v2]) => `${k1}: ${v1}    ${k2}: ${v2}`).join('\n');
  ws.getCell(r, 1).alignment = { wrapText: true, vertical: 'middle' };
  ws.getCell(r, 1).font = { name: FONT, size: 10 };
  ws.getRow(r).height = 48;
  r += 2;

  // 사진 목록을 평탄화 (항목 순서 유지)
  const entries = [];
  for (const it of insp.items) {
    for (const p of it.photos) entries.push({ item: it, photo: p });
  }
  // 사진첩 칸 사진: 칸 이름을 제목으로
  for (const sl of insp.slots || []) {
    for (const p of sl.photos) entries.push({ item: { name: sl.caption, result: '', note: '' }, photo: p });
  }
  if (entries.length === 0) {
    ws.mergeCells(r, 1, r, 3);
    ws.getCell(r, 1).value = '등록된 사진이 없습니다.';
    return;
  }

  const boxW = colPx(PHOTO_COL_WIDTH);
  const boxH = rowPx(PHOTO_ROW_HEIGHT);
  const pad = 6;
  const imgIds = new Map();

  for (let i = 0; i < entries.length; i += 2) {
    const pair = [entries[i], entries[i + 1]];
    const titleRow = r, photoRow = r + 1, capRow = r + 2;
    ws.getRow(titleRow).height = 22;
    ws.getRow(photoRow).height = PHOTO_ROW_HEIGHT;
    ws.getRow(capRow).height = 36;
    pair.forEach((e, k) => {
      if (!e) return;
      const col = k === 0 ? 1 : 3;
      const tc = ws.getCell(titleRow, col);
      tc.value = `${e.item.name}${e.item.result ? `  [${e.item.result}]` : ''}`;
      tc.font = { name: FONT, bold: true, size: 11, color: e.item.result === '불량' ? { argb: 'FFC00000' } : undefined };
      tc.alignment = { horizontal: 'center', vertical: 'middle' };
      tc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF3F8' } };
      tc.border = box;
      ws.getCell(photoRow, col).border = box;
      const cc = ws.getCell(capRow, col);
      cc.value = e.photo.caption || e.item.note || '';
      cc.font = { name: FONT, size: 10 };
      cc.alignment = { wrapText: true, vertical: 'top' };
      cc.border = box;

      const filePath = path.join(UPLOAD_DIR, e.photo.file);
      if (!fs.existsSync(filePath)) { ws.getCell(photoRow, col).value = '(사진 파일 없음)'; return; }
      let imageId = imgIds.get(e.photo.file);
      if (imageId === undefined) {
        imageId = wb.addImage({ buffer: fs.readFileSync(filePath), extension: path.extname(e.photo.file) === '.png' ? 'png' : 'jpeg' });
        imgIds.set(e.photo.file, imageId);
      }
      const scale = Math.min((boxW - pad * 2) / e.photo.width, (boxH - pad * 2) / e.photo.height);
      const w = Math.round(e.photo.width * scale);
      const h = Math.round(e.photo.height * scale);
      const offX = Math.round((boxW - w) / 2);
      const offY = Math.round((boxH - h) / 2);
      ws.addImage(imageId, {
        tl: { nativeCol: col - 1, nativeColOff: offX * EMU_PER_PX, nativeRow: photoRow - 1, nativeRowOff: offY * EMU_PER_PX },
        ext: { width: w, height: h },
        editAs: 'oneCell',
      });
    });
    r += 4; // 빈 줄 하나
  }
}

async function buildWorkbook(ids) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'maru 현장점검';
  wb.created = new Date();
  let found = 0;
  for (const id of ids) {
    const insp = loadInspection(id);
    if (!insp) continue;
    found++;
    addSummarySheet(wb, insp);
    addPhotoSheet(wb, insp);
  }
  if (!found) return null;
  return wb;
}

module.exports = { buildWorkbook, loadInspection };
