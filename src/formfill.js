'use strict';
// 회사 원본 엑셀 양식 채우기
// 원본 파일(.xlsx/.xlsm)을 라이브러리로 다시 쓰지 않고, 파일 안의 XML에서 필요한 칸 값과 그림만 바꾼다.
// 그래서 도형·수식·인쇄 설정·매크로·프린터 설정은 그대로 남는다.
//
// 어디에 무엇을 넣을지는 "양식 지도"(maru-form/1 JSON)가 정한다. 형식은 docs/form-map.md 참고.
const JSZip = require('jszip');
const formcalc = require('./formcalc');

const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const REL_DRAWING = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing';
const EMU_PX = 9525;
const EMU_PT = 12700;
const DIGIT = 8;   // 기본 글꼴(맑은 고딕 11) 숫자 폭 px — 원본 양식에서 열 너비 13.625 = 109px로 확인

// ───── 칸 주소 ─────
function colNum(letters) { let n = 0; for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n; }
function colName(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function parseRef(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(String(ref).trim());
  if (!m) throw new Error(`칸 주소가 올바르지 않습니다: ${ref}`);
  return { c: colNum(m[1]), r: Number(m[2]) };
}
function parseRange(rng) {
  const [a, b] = String(rng).split(':');
  const p = parseRef(a); const q = b ? parseRef(b) : p;
  return { c1: Math.min(p.c, q.c), r1: Math.min(p.r, q.r), c2: Math.max(p.c, q.c), r2: Math.max(p.r, q.r) };
}
const refOf = (c, r) => colName(c) + r;
function shiftRef(ref, dc, dr) { const p = parseRef(ref); return refOf(p.c + dc, p.r + dr); }
function shiftRange(rng, dc, dr) { const g = parseRange(rng); return { c1: g.c1 + dc, r1: g.r1 + dr, c2: g.c2 + dc, r2: g.r2 + dr }; }

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unesc(m[1]) : null; };

// 날짜 문자열 → 엑셀 날짜 숫자
function excelDate(s) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(s || ''));
  if (!m) return null;
  return (Date.UTC(+m[1], +m[2] - 1, +(m[3] || 1)) - Date.UTC(1899, 11, 30)) / 86400000;
}

// ───── 패키지(zip) ─────
class Pkg {
  constructor(zip) { this.zip = zip; this.cache = new Map(); this.dirty = new Set(); }
  static async load(buf) { return new Pkg(await JSZip.loadAsync(buf)); }
  has(p) { return this.cache.has(p) || !!this.zip.file(p); }
  async read(p) {
    if (!this.cache.has(p)) { const f = this.zip.file(p); this.cache.set(p, f ? await f.async('string') : null); }
    return this.cache.get(p);
  }
  write(p, s) { this.cache.set(p, s); this.dirty.add(p); }
  remove(p) { this.zip.remove(p); this.cache.delete(p); this.dirty.delete(p); }
  files() { return Object.keys(this.zip.files).filter((p) => !this.zip.files[p].dir); }
  async out() {
    for (const p of this.dirty) this.zip.file(p, this.cache.get(p));
    return this.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
}
const dirOf = (p) => p.slice(0, p.lastIndexOf('/') + 1);
const relsOf = (p) => `${dirOf(p)}_rels/${p.slice(p.lastIndexOf('/') + 1)}.rels`;
function resolve(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dirOf(base) + target).split('/');
  const out = [];
  for (const x of parts) { if (x === '..') out.pop(); else if (x !== '.') out.push(x); }
  return out.join('/');
}
function relList(xml) {
  return [...String(xml || '').matchAll(/<Relationship\b[^>]*\/?>/g)].map((m) => ({ tag: m[0], id: attr(m[0], 'Id'), type: attr(m[0], 'Type'), target: attr(m[0], 'Target'), mode: attr(m[0], 'TargetMode') }));
}
function nextRelId(xml) {
  let n = 0;
  for (const r of relList(xml)) { const m = /^rId(\d+)$/.exec(r.id); if (m) n = Math.max(n, +m[1]); }
  return `rId${n + 1}`;
}
const emptyRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';

// ───── 통합문서: 시트 이름 → 파일, 이름 붙은 칸 ─────
async function workbookInfo(pkg) {
  const wb = await pkg.read('xl/workbook.xml');
  const rels = relList(await pkg.read('xl/_rels/workbook.xml.rels'));
  const sheets = new Map();
  for (const m of wb.matchAll(/<sheet\b[^>]*\/>/g)) {
    const rid = attr(m[0], 'r:id');
    const rel = rels.find((r) => r.id === rid);
    if (rel) sheets.set(attr(m[0], 'name'), resolve('xl/workbook.xml', rel.target));
  }
  const names = new Map();
  for (const m of wb.matchAll(/<definedName\b([^>]*)>([^<]*)<\/definedName>/g)) {
    if (/localSheetId=/.test(m[1])) continue;
    names.set(attr(m[0], 'name'), unesc(m[2]));
  }
  return { sheets, names };
}
// "'시트'!$H$11" → { sheet, ref }
function splitSheetRef(s) {
  const m = /^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/.exec(String(s).trim());
  if (!m) return null;
  return { sheet: (m[1] || m[2]).replace(/''/g, "'"), ref: m[3].replace(/\$/g, '').split(':')[0] };
}

// ───── 시트 XML: 칸 읽고 쓰기 ─────
// <name ... key ...> 요소의 시작·끝 (스스로 닫는 태그도 처리)
function findElement(xml, name, key, from, to) {
  const re = new RegExp(`<${name}\\b[^>]*>`, 'g');
  re.lastIndex = from;
  let m;
  while ((m = re.exec(xml)) && m.index < to) {
    if (!new RegExp(`\\s${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(m[0])) continue;
    if (m[0].endsWith('/>')) return { start: m.index, end: m.index + m[0].length, text: m[0] };
    const close = xml.indexOf(`</${name}>`, m.index);
    return { start: m.index, end: close + name.length + 3, text: xml.slice(m.index, close + name.length + 3) };
  }
  return null;
}
class Sheet {
  constructor(pkg, path, xml) { this.pkg = pkg; this.path = path; this.xml = xml; this.changed = false; }
  rowSpan(r) { return findElement(this.xml, 'row', `r="${r}"`, 0, this.xml.length); }
  cellSpan(ref) {
    const { r } = parseRef(ref);
    const row = this.rowSpan(r);
    if (!row) return { row: null };
    const m = findElement(this.xml, 'c', `r="${ref}"`, row.start, row.end);
    return { row, cell: m };
  }
  // 칸의 글자 (공유 문자열·인라인 문자열·숫자). 수식 결과도 캐시된 값으로 읽는다.
  text(ref, shared) {
    const { cell } = this.cellSpan(ref);
    if (!cell) return '';
    const t = attr(cell.text.slice(0, cell.text.indexOf('>') + 1), 't');
    if (t === 'inlineStr') return unesc([...cell.text.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]).join(''));
    const v = /<v>([^<]*)<\/v>/.exec(cell.text);
    if (!v) return '';
    if (t === 's') return shared[Number(v[1])] ?? '';
    return unesc(v[1]);
  }
  // 칸 값 (숫자·글자·참거짓)과 수식
  cellInfo(ref, shared) {
    const { cell } = this.cellSpan(ref);
    if (!cell) return { value: '', formula: null };
    const open = cell.text.slice(0, cell.text.indexOf('>') + 1);
    const t = attr(open, 't');
    const f = /<f\b([^>]*)>([^<]*)<\/f>/.exec(cell.text);
    const fSelf = /<f\b[^>]*\/>/.test(cell.text);
    const formula = f && !/t="(?:array|dataTable)"/.test(f[1]) ? unesc(f[2]) : null;
    let value = '';
    const v = /<v>([^<]*)<\/v>/.exec(cell.text);
    if (t === 'inlineStr') value = unesc([...cell.text.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]).join(''));
    else if (v) value = t === 's' ? shared[Number(v[1])] ?? '' : t === 'str' || t === 'e' ? unesc(v[1]) : t === 'b' ? v[1] === '1' : Number(v[1]);
    return { value, formula, partOfShared: fSelf || (f && /t="shared"/.test(f[1]) && !formula) };
  }
  // 수식은 그대로 두고 저장된 결과값만 바꾼다
  setCached(ref, value) {
    const { cell } = this.cellSpan(ref);
    if (!cell) return;
    const open = cell.text.slice(0, cell.text.indexOf('>') + 1);
    const f = /<f\b[\s\S]*?(?:\/>|<\/f>)/.exec(cell.text);
    if (!f) return;
    const s = attr(open, 's');
    const tAttr = typeof value === 'number' ? '' : typeof value === 'boolean' ? ' t="b"' : ' t="str"';
    const v = typeof value === 'boolean' ? (value ? '1' : '0') : typeof value === 'number' ? String(value) : esc(value);
    const body = `<c r="${ref}"${s ? ` s="${s}"` : ''}${tAttr}>${f[0]}<v>${v}</v></c>`;
    if (body === cell.text) return;
    this.xml = this.xml.slice(0, cell.start) + body + this.xml.slice(cell.end);
    this.changed = true;
  }
  formulaRefs() { return [...this.xml.matchAll(/<c\b[^>]*\sr="([A-Z]+\d+)"[^>]*(?<!\/)>(?:(?!<\/c>)[\s\S])*?<f\b/g)].map((m) => m[1]); }
  hasFormula(ref) { const { cell } = this.cellSpan(ref); return !!(cell && /<f[\s>/]/.test(cell.text)); }
  set(ref, value) {
    const { r, c } = parseRef(ref);
    let { row, cell } = this.cellSpan(ref);
    const style = cell ? attr(cell.text.slice(0, cell.text.indexOf('>') + 1), 's') : null;
    const s = style ? ` s="${style}"` : '';
    let body;
    if (value === null || value === undefined || value === '') body = `<c r="${ref}"${s}/>`;
    else if (typeof value === 'number') body = `<c r="${ref}"${s}><v>${value}</v></c>`;
    else body = `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
    if (cell) {
      this.xml = this.xml.slice(0, cell.start) + body + this.xml.slice(cell.end);
    } else if (row) {
      // 열 순서에 맞춰 끼워 넣기
      let text = row.text;
      if (text.endsWith('/>')) text = text.slice(0, -2) + '></row>';
      let at = text.lastIndexOf('</row>');
      for (const m of text.matchAll(/<c\b[^>]*\sr="([A-Z]+)\d+"/g)) {
        if (colNum(m[1]) > c) { at = m.index; break; }
      }
      text = text.slice(0, at) + body + text.slice(at);
      this.xml = this.xml.slice(0, row.start) + text + this.xml.slice(row.end);
    } else {
      // 행이 없으면 행 순서에 맞춰 새로 만든다
      const sd = this.xml.indexOf('<sheetData');
      const sdEnd = this.xml.indexOf('</sheetData>');
      const rowXml = `<row r="${r}">${body}</row>`;
      if (sdEnd < 0) {
        this.xml = this.xml.replace(/<sheetData\s*\/>/, `<sheetData>${rowXml}</sheetData>`);
      } else {
        let at = sdEnd;
        const re = /<row\b[^>]*\sr="(\d+)"/g; re.lastIndex = sd;
        let m;
        while ((m = re.exec(this.xml)) && m.index < sdEnd) { if (Number(m[1]) > r) { at = m.index; break; } }
        this.xml = this.xml.slice(0, at) + rowXml + this.xml.slice(at);
      }
    }
    this.changed = true;
  }
  // 열 너비·행 높이 (EMU) — 그림을 칸에 맞추는 데 쓴다
  geometry() {
    if (this.geo) return this.geo;
    const fmt = /<sheetFormatPr\b[^>]*>/.exec(this.xml);
    const defH = Number(fmt && attr(fmt[0], 'defaultRowHeight')) || 15;
    const defWchars = Number(fmt && attr(fmt[0], 'defaultColWidth')) || (Number(fmt && attr(fmt[0], 'baseColWidth')) || 8) + 0.71;
    const cols = [...this.xml.matchAll(/<col\b[^>]*\/>/g)].map((m) => ({ min: +attr(m[0], 'min'), max: +attr(m[0], 'max'), width: +attr(m[0], 'width'), hidden: attr(m[0], 'hidden') === '1' }));
    const rows = new Map();
    for (const m of this.xml.matchAll(/<row\b[^>]*>/g)) {
      const ht = attr(m[0], 'ht');
      rows.set(+attr(m[0], 'r'), attr(m[0], 'hidden') === '1' ? 0 : (ht ? +ht : defH));
    }
    const px = (w) => Math.trunc(((256 * w + Math.trunc(128 / DIGIT)) / 256) * DIGIT);
    this.geo = {
      colW: (c) => { const d = cols.find((x) => c >= x.min && c <= x.max); return d ? (d.hidden ? 0 : px(d.width) * EMU_PX) : px(defWchars) * EMU_PX; },
      rowH: (r) => (rows.has(r) ? rows.get(r) : defH) * EMU_PT,
    };
    return this.geo;
  }
}

// ───── 그림 (drawing) ─────
class Drawing {
  constructor(pkg, path, xml, rels) { this.pkg = pkg; this.path = path; this.xml = xml; this.rels = rels; }
  anchors() {
    return [...this.xml.matchAll(/<xdr:(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/xdr:\1>/g)].map((m) => {
      const from = /<xdr:from><xdr:col>(\d+)<\/xdr:col><xdr:colOff>-?\d+<\/xdr:colOff><xdr:row>(\d+)<\/xdr:row>/.exec(m[0]);
      return { text: m[0], start: m.index, isPic: /<xdr:pic\b/.test(m[0]), c: from ? +from[1] + 1 : null, r: from ? +from[2] + 1 : null };
    });
  }
  // 범위 안에서 시작하는 그림을 지운다 (원본에 남아 있던 지난번 사진)
  removePicturesIn(ranges) {
    const drop = this.anchors().filter((a) => a.isPic && a.c && ranges.some((g) => a.c >= g.c1 && a.c <= g.c2 && a.r >= g.r1 && a.r <= g.r2));
    for (const a of drop.reverse()) this.xml = this.xml.slice(0, a.start) + this.xml.slice(a.start + a.text.length);
    // 지운 사진의 자리값(엑셀이 계산해 둔 위치·크기)을 기억해 새 사진에 그대로 쓴다
    this.oldPics = (this.oldPics || []).concat(drop.map((a) => {
      const num = (re) => { const m = re.exec(a.text); return m ? Number(m[1]) : null; };
      const to = /<xdr:to><xdr:col>(\d+)<\/xdr:col><xdr:colOff>(-?\d+)<\/xdr:colOff><xdr:row>(\d+)<\/xdr:row><xdr:rowOff>(-?\d+)<\/xdr:rowOff>/.exec(a.text);
      const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(a.text); const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(a.text);
      return { c: a.c, r: a.r, colOff: num(/<xdr:from><xdr:col>\d+<\/xdr:col><xdr:colOff>(-?\d+)/), toC: to ? +to[1] : null, toR: to ? +to[3] : null,
        x: off ? +off[1] : null, y: off ? +off[2] : null, w: ext ? +ext[1] : null, h: ext ? +ext[2] : null };
    }).filter((o) => o.x !== null && o.w));
    return drop.length;
  }
  nextId() { let n = 1; for (const m of this.xml.matchAll(/<xdr:cNvPr\b[^>]*\sid="(\d+)"/g)) n = Math.max(n, +m[1]); return n + 1; }
  append(anchor) { this.xml = this.xml.replace(/<\/xdr:wsDr>\s*$/, `${anchor}</xdr:wsDr>`); }
}

function anchorXml(geo, box, inner) {
  // box: 칸 기준 EMU 좌표(시트 왼쪽 위에서) → from/to 칸 + 칸 안 위치
  const locate = (x, size) => { let i = 1; while (x >= size(i) && size(i) >= 0 && i < 20000) { x -= size(i); i++; } return [i, Math.max(0, Math.round(x))]; };
  const [fc, fco] = locate(box.x, geo.colW);
  const [fr, fro] = locate(box.y, geo.rowH);
  const [tc, tco] = locate(box.x + box.w, geo.colW);
  const [tr, tro] = locate(box.y + box.h, geo.rowH);
  return `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${fc - 1}</xdr:col><xdr:colOff>${fco}</xdr:colOff><xdr:row>${fr - 1}</xdr:row><xdr:rowOff>${fro}</xdr:rowOff></xdr:from>`
    + `<xdr:to><xdr:col>${tc - 1}</xdr:col><xdr:colOff>${tco}</xdr:colOff><xdr:row>${tr - 1}</xdr:row><xdr:rowOff>${tro}</xdr:rowOff></xdr:to>${inner}<xdr:clientData/></xdr:twoCellAnchor>`;
}
function rangeBox(geo, g) {
  let x = 0; for (let c = 1; c < g.c1; c++) x += geo.colW(c);
  let y = 0; for (let r = 1; r < g.r1; r++) y += geo.rowH(r);
  let w = 0; for (let c = g.c1; c <= g.c2; c++) w += geo.colW(c);
  let h = 0; for (let r = g.r1; r <= g.r2; r++) h += geo.rowH(r);
  return { x, y, w, h };
}

// 그림의 절대 위치·크기 (a:xfrm). 엑셀은 칸 고정(from/to)을 쓰지만 휴대폰 미리보기 등은 이 값을 쓴다.
// 원본에 같은 자리 사진이 있었으면 그 값을 그대로, 없으면 원본 사진들로 맞춘 비율로 계산한다.
function xfrmBox(d, geo, g) {
  const old = d.oldPics || [];
  const same = old.find((o) => o.c === g.c1 && o.r === g.r1 && o.toC === g.c2 && o.toR === g.r2);
  if (same) return { x: same.x, y: same.y, w: same.w, h: same.h };
  const box = rangeBox(geo, g);
  const ratios = (f) => { const v = old.map(f).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 1; };
  const fx = ratios((o) => o.w / rangeBox(geo, { c1: o.c, r1: o.r, c2: o.toC, r2: o.toR }).w);
  const fy = ratios((o) => o.h / rangeBox(geo, { c1: o.c, r1: o.r, c2: o.toC, r2: o.toR }).h);
  return { x: box.x * fx, y: box.y * fy, w: box.w * fx, h: box.h * fy };
}

// 엑셀은 사진을 칸 고정(from/to)으로 그리지만, 아이폰 미리보기는 a:xfrm 절대 위치로 그리고
// 표는 왼쪽에 여백(약 0.11인치)을 두고 열을 약 1.2% 넓게 그린다 (실제 아이폰 화면 두 장에서 잰 값).
// 그래서 a:xfrm만 그만큼 옮겨 둔다. 엑셀·인쇄는 from/to를 쓰므로 영향이 없다.
const PREVIEW_GUTTER = 108000;  // EMU
const PREVIEW_SCALE_X = 1.012;
function previewBox(b) { return { x: Math.round(PREVIEW_GUTTER + b.x * PREVIEW_SCALE_X), y: b.y, w: Math.round(b.w * PREVIEW_SCALE_X), h: b.h }; }

// 사진 비율을 칸 비율에 맞게 가운데를 잘라 쓴다 (늘어나 보이지 않고, 비율을 지키는 보기 앱에서도 칸을 꽉 채움)
function cropRect(photo, box) {
  if (!photo.width || !photo.height || !box.w || !box.h) return '';
  const img = photo.width / photo.height; const cell = box.w / box.h;
  if (Math.abs(img - cell) / cell < 0.005) return '';
  if (img > cell) { const cut = Math.round(((1 - cell / img) / 2) * 100000); return `<a:srcRect l="${cut}" r="${cut}"/>`; }
  const cut = Math.round(((1 - img / cell) / 2) * 100000); return `<a:srcRect t="${cut}" b="${cut}"/>`;
}

// ───── 값 만들기: "{site}", "{item:최신 검정 일자|날짜}" ─────
function koDate(v) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(String(v || ''));
  if (!m) return String(v || '');
  return m[3] ? `${m[1]}년 ${m[2]}월 ${m[3]}일` : `${m[1]}년 ${m[2]}월`;
}
function findItem(insp, key) {
  if (typeof key === 'number') return insp.items[key];
  return insp.items.find((it) => it.name === key) || insp.items.find((it) => it.name.replace(/\s/g, '') === String(key).replace(/\s/g, ''));
}
function itemText(it, marks) {
  if (!it) return '';
  const t = it.result_type || 'ok_bad';
  if (t === 'ok_bad') return it.result ? (marks[it.result] ?? it.result) : '';
  if (t === 'number') return it.value === '' ? '' : `${it.value}`;
  return it.value || '';
}
function render(tpl, ctx) {
  let used = 0; let filled = 0;
  const out = String(tpl).replace(/\{([^}|]+)(?:\|([^}]*))?\}/g, (_, key, filter) => {
    used++;
    let v;
    if (key.startsWith('item:')) v = itemText(findItem(ctx.insp || { items: [] }, key.slice(5)), ctx.marks);
    else v = ctx.vars[key];
    v = v === undefined || v === null ? '' : String(v);
    if (v !== '') filled++;
    if (filter === '날짜' || filter === 'date') v = koDate(v);
    else if (filter === '점' && v) v = v.replace(/-/g, '.');
    else if (filter && filter.startsWith('fmt:') && v) { const n = excelDate(v); if (n !== null) v = formcalc.textFormat(n, filter.slice(4)); }
    else if (filter === '줄' && v) v = v.split(/\n+/)[0];
    else if (filter && filter.startsWith('앞:') && v) v = filter.slice(2) + v;
    return v;
  });
  return { text: out, empty: used > 0 && filled === 0 };
}

// ───── 채우기 ─────
// data: { vars: {...사업·회차 값}, inspections: [{ site, equipment, date, inspector, memo, template, equipment_type, layout, items[], slots[{caption, photo:{buffer, width, height, ext}}] }] }
async function fillForm(buffer, map, data = { vars: {}, inspections: [] }) {
  if (!map || map.format !== 'maru-form/1') throw new Error('양식 지도 형식이 아닙니다 (format: maru-form/1).');
  const pkg = await Pkg.load(buffer);
  const wb = await workbookInfo(pkg);
  const sst = await sharedStrings(pkg);
  const marks = { 양호: 'O', 불량: 'X', 해당없음: '-', ...(map.marks || {}) };
  const report = { placed: [], unplaced: [], warnings: [] };
  const sheets = new Map();
  const drawings = new Map();
  let mediaNo = 0;

  const sheet = async (name) => {
    const path = wb.sheets.get(name);
    if (!path) throw new Error(`'${name}' 시트가 원본 파일에 없습니다.`);
    if (!sheets.has(path)) sheets.set(path, new Sheet(pkg, path, await pkg.read(path)));
    return sheets.get(path);
  };
  const drawingOf = async (sh, create) => {
    if (drawings.has(sh.path)) return drawings.get(sh.path);
    const relsPath = relsOf(sh.path);
    let rels = await pkg.read(relsPath);
    let rel = relList(rels).find((r) => r.type === REL_DRAWING);
    if (!rel) {
      if (!create) return null;
      // 그림이 없던 시트: 그림 파일을 새로 만든다
      let n = 1; while (pkg.has(`xl/drawings/drawing${n}.xml`)) n++;
      const dpath = `xl/drawings/drawing${n}.xml`;
      pkg.write(dpath, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"></xdr:wsDr>');
      await addContentType(pkg, `/${dpath}`, 'application/vnd.openxmlformats-officedocument.drawing+xml');
      rels = rels || emptyRels;
      const id = nextRelId(rels);
      rels = rels.replace('</Relationships>', `<Relationship Id="${id}" Type="${REL_DRAWING}" Target="../drawings/drawing${n}.xml"/></Relationships>`);
      pkg.write(relsPath, rels);
      if (!/xmlns:r=/.test(sh.xml.slice(0, 600))) sh.xml = sh.xml.replace(/<worksheet\b/, `<worksheet xmlns:r="${NS_R}"`);
      const before = /<(legacyDrawing|legacyDrawingHF|drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(sh.xml);
      const tag = `<drawing r:id="${id}"/>`;
      sh.xml = before ? sh.xml.slice(0, before.index) + tag + sh.xml.slice(before.index) : sh.xml.replace('</worksheet>', `${tag}</worksheet>`);
      sh.changed = true;
      rel = { target: `../drawings/drawing${n}.xml` };
    }
    const dpath = resolve(sh.path, rel.target);
    const d = new Drawing(pkg, dpath, await pkg.read(dpath), (await pkg.read(relsOf(dpath))) || emptyRels);
    drawings.set(sh.path, d);
    return d;
  };
  // 사진은 병합된 사진 칸에 꽉 맞춰 넣는다 (원본 문서의 '그림을 병합셀 크기에 맞추기' 매크로와 같은 결과).
  // 칸 모서리에 바로 붙여 고정하므로 열 너비 계산 오차와 상관없이 엑셀에서 칸과 정확히 겹친다.
  const addPicture = async (sh, g, photo, caption) => {
    const d = await drawingOf(sh, true);
    const box = previewBox(xfrmBox(d, sh.geometry(), g));
    const ext = photo.ext === 'png' ? 'png' : 'jpeg';
    const media = `xl/media/maru${++mediaNo}.${ext === 'png' ? 'png' : 'jpg'}`;
    pkg.zip.file(media, photo.buffer);
    await addDefaultType(pkg, ext === 'png' ? 'png' : 'jpg', ext === 'png' ? 'image/png' : 'image/jpeg');
    const rid = nextRelId(d.rels);
    d.rels = d.rels.replace('</Relationships>', `<Relationship Id="${rid}" Type="${REL_IMAGE}" Target="../media/${media.split('/').pop()}"/></Relationships>`);
    const id = d.nextId();
    const inner = `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="사진 ${id}" descr="${esc(caption || '')}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`
      + `<xdr:blipFill><a:blip xmlns:r="${NS_R}" r:embed="${rid}"/>${cropRect(photo, box)}<a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`
      + `<xdr:spPr><a:xfrm><a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${Math.round(box.w)}" cy="${Math.round(box.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`;
    d.append(`<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${g.c1 - 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${g.r1 - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>`
      + `<xdr:to><xdr:col>${g.c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${g.r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>${inner}<xdr:clientData/></xdr:twoCellAnchor>`);
  };
  // "정상 , 이상" 처럼 미리 적힌 글자 위에 동그라미 (왼쪽 단어 / 오른쪽 단어)
  const addCircle = async (sh, g, which, words) => {
    const d = await drawingOf(sh, true);
    const geo = sh.geometry();
    const box = rangeBox(geo, g);
    const word = (words && words[which]) || '';
    const w = Math.max(28, 15 * Math.max(word.length, 2) + 14) * EMU_PT / 1.333;
    const h = Math.min(box.h * 0.85, 22 * EMU_PT);
    const cx = box.x + box.w / 2 + (which === 0 ? -1 : 1) * 24 * EMU_PT;
    const sp = { x: cx - w / 2, y: box.y + (box.h - h) / 2, w: Math.round(w), h: Math.round(h) };
    const id = d.nextId();
    const inner = `<xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="${id}" name="표시 ${id}"/><xdr:cNvSpPr/></xdr:nvSpPr>`
      + `<xdr:spPr><a:xfrm><a:off x="${Math.round(sp.x)}" y="${Math.round(sp.y)}"/><a:ext cx="${sp.w}" cy="${sp.h}"/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:noFill/>`
      + '<a:ln w="15875"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></xdr:spPr></xdr:sp>';
    d.append(anchorXml(geo, sp, inner).replace(' editAs="oneCell"', ''));
  };

  // 머리값 (이름 붙은 칸 또는 '시트'!칸)
  const target = async (spec) => {
    let s = spec.startsWith('named:') ? wb.names.get(spec.slice(6)) : spec;
    if (!s) throw new Error(`이름 붙은 칸 '${spec.slice(6)}'이 원본 파일에 없습니다.`);
    const sr = splitSheetRef(s);
    if (!sr) throw new Error(`칸 위치가 올바르지 않습니다: ${spec}`);
    return { sh: await sheet(sr.sheet), ref: sr.ref };
  };
  const putValue = (sh, ref, text, type) => {
    if (type === 'date') { const n = excelDate(text); sh.set(ref, n === null ? text : n); } else if (type === 'number' && text !== '' && Number.isFinite(Number(text))) sh.set(ref, Number(text));
    else sh.set(ref, text);
  };
  for (const h of map.cells || []) {
    const { sh, ref } = await target(h.cell);
    const v = render(h.value, { vars: data.vars, marks });
    if (!v.empty) putValue(sh, ref, v.text, h.type);
  }

  const inspections = data.inspections || [];
  const matches = (sec, insp) => {
    const m = sec.match || {};
    if (m.template && insp.template !== m.template) return false;
    if (m.equipment_type && insp.equipment_type !== m.equipment_type) return false;
    if (m.layout && insp.layout !== m.layout) return false;
    if (m.kind && (insp.kind || 'regular') !== m.kind) return false;
    return true;
  };
  const used = new Set();

  for (const sec of map.sections || []) {
    const sh = await sheet(sec.sheet);
    const list = inspections.filter((i) => matches(sec, i));
    list.forEach((i) => used.add(i));

    // 표 형식: 키 열에서 지점 이름을 찾아 같은 행의 다른 열에 값 (예: 리스트 시트의 지점별 점검일자)
    if (sec.type === 'table') {
      const key = parseRange(sec.key);
      for (const insp of list) {
        let row = null;
        for (let r = key.r1; r <= key.r2 && !row; r++) if (norm(sh.text(refOf(key.c1, r), sst)) === norm(insp.site)) row = r;
        if (!row) { report.warnings.push(`'${sec.sheet}'에서 '${insp.site}' 줄을 찾지 못했습니다.`); continue; }
        for (const [col, spec] of Object.entries(sec.set || {})) {
          const v = render(spec.value ?? spec, { vars: { ...data.vars, ...insp.vars }, insp, marks });
          if (!v.empty) putValue(sh, `${col}${row}`, v.text, spec.type);
        }
      }
      continue;
    }

    // 반복 블록: 지점(장비)마다 같은 모양의 한 쪽
    const b = sec.block || { count: 1 };
    const count = b.count || 1;
    const dr = b.rows || 0; const dc = b.cols || 0;
    const blockAt = (k) => ({ dr: dr * k, dc: dc * k });
    // 원본에 남은 지난번 사진은 모든 블록에서 지운다
    const photoRanges = [];
    for (let k = 0; k < count; k++) for (const p of sec.photos || []) photoRanges.push(shiftRange(p.range, blockAt(k).dc, blockAt(k).dr));
    if (photoRanges.length) { const d = await drawingOf(sh, false); if (d) d.removePicturesIn(photoRanges); }
    // 지난번 값 지우기 (모든 블록)
    for (let k = 0; k < count; k++) {
      for (const rng of sec.clear || []) {
        const g = shiftRange(rng, blockAt(k).dc, blockAt(k).dr);
        for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) if (sh.cellSpan(refOf(c, r)).cell) sh.set(refOf(c, r), '');
      }
    }

    // 블록 정하기: 키 칸(지점명)이 같은 블록 → 비어 있는 블록 → 차례로
    const taken = new Set();
    const keyText = (k) => (b.key ? norm(sh.text(shiftRef(b.key, blockAt(k).dc, blockAt(k).dr), sst)) : '');
    const assign = [];
    const byOrder = b.assign === 'order' || !b.key;
    for (const insp of list) {
      let k = -1;
      if (!byOrder) for (let i = 0; i < count && k < 0; i++) if (!taken.has(i) && keyText(i) === norm(insp.site)) k = i;
      if (k < 0 && !byOrder) for (let i = 0; i < count && k < 0; i++) if (!taken.has(i) && !keyText(i)) k = i;
      if (k < 0 && byOrder) for (let i = 0; i < count && k < 0; i++) if (!taken.has(i)) k = i;
      if (k < 0) { report.unplaced.push({ sheet: sec.sheet, site: insp.site, equipment: insp.equipment, reason: byOrder ? '남은 빈 쪽이 없음' : '원본에 이 지점 쪽이 없음' }); continue; }
      taken.add(k); assign.push([insp, k]);
    }
    for (const [insp, k] of assign) {
      const { dr: rr, dc: cc } = blockAt(k);
      const vars = { ...data.vars, ...insp.vars };
      if (b.key && (byOrder || !keyText(k))) sh.set(shiftRef(b.key, cc, rr), insp.site);
      for (const it of sec.items || []) {
        const item = findItem(insp, it.item);
        if (!item) { report.warnings.push(`'${insp.site}' 점검에 '${it.item}' 항목이 없습니다.`); continue; }
        if (it.result) { const v = itemText(item, marks); if (v !== '') putValue(sh, shiftRef(it.result, cc, rr), v, item.result_type === 'number' ? 'number' : null); }
        if (it.circle && item.result) {
          const words = it.words || ['정상', '이상'];
          const which = item.result === '양호' ? 0 : item.result === '불량' ? 1 : -1;
          if (which >= 0) await addCircle(sh, shiftRange(it.circle, cc, rr), which, words);
        }
        if (it.note && item.note) sh.set(shiftRef(it.note, cc, rr), item.note);
      }
      for (const v of sec.values || []) {
        const out = render(v.value, { vars, insp, marks });
        if (!out.empty) putValue(sh, shiftRef(v.cell, cc, rr), out.text, v.type);
        else if (v.empty !== undefined) sh.set(shiftRef(v.cell, cc, rr), v.empty);
      }
      let placedPhotos = 0;
      for (const p of sec.photos || []) {
        const slot = typeof p.slot === 'number' ? insp.slots[p.slot] : insp.slots.find((s) => s.caption === p.slot);
        if (!slot) continue;
        if (p.caption && (sec.write_captions !== false) && slot.caption) sh.set(shiftRef(p.caption, cc, rr), slot.caption);
        if (slot.photo) { if (slot.photo.buffer) await addPicture(sh, shiftRange(p.range, cc, rr), slot.photo, slot.caption); placedPhotos++; }
      }
      report.placed.push({ sheet: sec.sheet, block: k + 1, site: insp.site, equipment: insp.equipment, photos: placedPhotos });
    }
  }
  for (const i of inspections) if (!used.has(i)) report.unplaced.push({ sheet: '', site: i.site, equipment: i.equipment, reason: '이 점검 양식을 넣을 시트가 양식 지도에 없음' });

  // 수식 결과값 다시 계산 (휴대폰 미리보기처럼 다시 계산하지 않는 프로그램을 위해)
  report.recalc = await recalcAll(pkg, wb, sst, sheet, sheets);

  // 저장: 바뀐 시트·그림, 쓰이지 않는 그림 파일 정리, 열 때 다시 계산
  for (const sh of sheets.values()) if (sh.changed) pkg.write(sh.path, sh.xml);
  for (const d of drawings.values()) {
    const usedIds = new Set([...d.xml.matchAll(/r:(?:embed|link|id)="([^"]+)"/g)].map((m) => m[1]));
    d.rels = d.rels.replace(/<Relationship\b[^>]*\/>/g, (tag) => (attr(tag, 'Type') === REL_IMAGE && !usedIds.has(attr(tag, 'Id')) ? '' : tag));
    pkg.write(d.path, d.xml);
    pkg.write(relsOf(d.path), d.rels);
  }
  await dropUnusedMedia(pkg);
  await dropCalcChain(pkg);
  const wbXml = await pkg.read('xl/workbook.xml');
  if (/<calcPr\b/.test(wbXml)) pkg.write('xl/workbook.xml', wbXml.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, a, slash) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${slash}>`));
  else pkg.write('xl/workbook.xml', wbXml.replace(/(<\/sheets>(?:\s*<definedNames>[\s\S]*?<\/definedNames>)?)/, '$1<calcPr fullCalcOnLoad="1"/>'));
  return { buffer: await pkg.out(), report };
}

async function recalcAll(pkg, wb, sst, sheet, sheets) {
  for (const name of wb.sheets.keys()) await sheet(name);
  const byName = new Map([...wb.sheets.entries()].map(([n, p]) => [n, sheets.get(p)]));
  const memo = new Map(); const busy = new Set();
  let done = 0; let skipped = 0;
  const book = {
    get(sh, ref) {
      const key = `${sh}!${ref}`;
      if (memo.has(key)) return memo.get(key);
      const ws = byName.get(sh);
      if (!ws) throw new formcalc.Unsupported(`sheet ${sh}`);
      const info = ws.cellInfo(ref, sst);
      let v = info.value;
      if (info.formula && !busy.has(key)) {
        busy.add(key);
        try { v = formcalc.evaluate(formcalc.compile(info.formula), book, sh); } finally { busy.delete(key); }
      }
      memo.set(key, v);
      return v;
    },
    range(sh, a, b) {
      const g = parseRange(`${a}:${b}`);
      const rows = [];
      for (let r = g.r1; r <= g.r2; r++) { const row = []; for (let c = g.c1; c <= g.c2; c++) row.push(book.get(sh, refOf(c, r))); rows.push(row); }
      return rows;
    },
    name(n) { const s = wb.names.get(n); const sr = s && splitSheetRef(s); return sr ? { sheet: sr.sheet, a: sr.ref } : null; },
  };
  for (const [name, ws] of byName) {
    for (const ref of ws.formulaRefs()) {
      const info = ws.cellInfo(ref, sst);
      if (!info.formula) { skipped++; continue; }
      try { const v = book.get(name, ref); ws.setCached(ref, v); done++; } catch (e) { if (e instanceof formcalc.Unsupported) skipped++; else throw e; }
    }
  }
  return { done, skipped };
}

const norm = (s) => String(s || '').replace(/\s+/g, '');

async function sharedStrings(pkg) {
  const xml = await pkg.read('xl/sharedStrings.xml');
  if (!xml) return [];
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => unesc([...m[1].matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]).join('')));
}
async function addDefaultType(pkg, ext, type) {
  const p = '[Content_Types].xml';
  const xml = await pkg.read(p);
  if (new RegExp(`<Default\\b[^>]*Extension="${ext}"`, 'i').test(xml)) return;
  pkg.write(p, xml.replace('</Types>', `<Default Extension="${ext}" ContentType="${type}"/></Types>`));
}
async function addContentType(pkg, part, type) {
  const p = '[Content_Types].xml';
  const xml = await pkg.read(p);
  if (xml.includes(`PartName="${part}"`)) return;
  pkg.write(p, xml.replace('</Types>', `<Override PartName="${part}" ContentType="${type}"/></Types>`));
}
// 어떤 관계에서도 가리키지 않는 xl/media 파일 삭제 (지운 지난번 사진)
async function dropUnusedMedia(pkg) {
  const referenced = new Set();
  for (const f of pkg.files().filter((x) => x.endsWith('.rels'))) {
    const owner = f.replace(/_rels\/([^/]+)\.rels$/, '$1');
    for (const r of relList(await pkg.read(f))) if (r.mode !== 'External' && r.target) referenced.add(resolve(owner, r.target));
  }
  for (const f of pkg.files()) if (f.startsWith('xl/media/') && !referenced.has(f)) pkg.remove(f);
}
// 계산 순서 파일은 지우면 엑셀이 다시 만든다 (칸 값을 바꿨으므로 안전하게)
async function dropCalcChain(pkg) {
  if (!pkg.has('xl/calcChain.xml')) return;
  pkg.remove('xl/calcChain.xml');
  const rp = 'xl/_rels/workbook.xml.rels';
  pkg.write(rp, (await pkg.read(rp)).replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ''));
  const ct = '[Content_Types].xml';
  pkg.write(ct, (await pkg.read(ct)).replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ''));
}

// 지도 검사: 시트·칸 주소가 맞는지 원본 파일과 대조
async function checkMap(buffer, map) {
  const errors = [];
  if (!map || map.format !== 'maru-form/1') return ['format이 maru-form/1이 아닙니다.'];
  const pkg = await Pkg.load(buffer);
  const wb = await workbookInfo(pkg);
  for (const h of map.cells || []) {
    if (!h.cell) { errors.push('cells 항목에 cell이 없습니다.'); continue; }
    if (h.cell.startsWith('named:') && !wb.names.has(h.cell.slice(6))) errors.push(`이름 붙은 칸 '${h.cell.slice(6)}'이 없습니다.`);
    if (!h.cell.startsWith('named:') && !splitSheetRef(h.cell)) errors.push(`칸 위치가 올바르지 않습니다: ${h.cell}`);
  }
  for (const s of map.sections || []) {
    if (!s.sheet) { errors.push('sections 항목에 sheet가 없습니다.'); continue; }
    if (!wb.sheets.has(s.sheet)) { errors.push(`'${s.sheet}' 시트가 없습니다.`); continue; }
    try {
      if (s.key) parseRange(s.key);
      if (s.block && s.block.key) parseRef(s.block.key);
      for (const it of s.items || []) { if (it.result) parseRef(it.result); if (it.note) parseRef(it.note); if (it.circle) parseRange(it.circle); }
      for (const v of s.values || []) parseRef(v.cell);
      for (const p of s.photos || []) { parseRange(p.range); if (p.caption) parseRef(p.caption); }
    } catch (e) { errors.push(`'${s.sheet}': ${e.message}`); }
  }
  return errors;
}

module.exports = { fillForm, checkMap, excelDate, koDate, colName, colNum };
