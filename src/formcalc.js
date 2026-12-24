'use strict';
// 원본 양식의 간단한 수식을 다시 계산해 "저장된 결과값"을 바꾼다.
// 엑셀은 열 때 다시 계산하지만, 휴대폰 미리보기(아이폰 파일 앱, 메신저 미리보기 등)는 저장된 결과값을 그대로 보여 주기 때문.
// 양식에 흔한 것만 지원한다: 칸·이름 참조, &, 비교, + - * /, TEXT, VLOOKUP, IF, AND, OR, LEFT, RIGHT, MID, LEN, TRIM,
// YEAR, MONTH, DAY, CONCATENATE. 모르는 함수가 있으면 그 칸은 건드리지 않는다.

const KO_DAY = ['일', '월', '화', '수', '목', '금', '토'];
const EN_DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const serialToDate = (n) => new Date(Date.UTC(1899, 11, 30) + Math.round(Number(n) * 86400000));

class Unsupported extends Error {}

function tokenize(src) {
  const out = [];
  let i = 0;
  const s = String(src);
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '"') {
      let j = i + 1; let v = '';
      while (j < s.length) { if (s[j] === '"') { if (s[j + 1] === '"') { v += '"'; j += 2; continue; } break; } v += s[j++]; }
      out.push({ t: 'str', v }); i = j + 1; continue;
    }
    const two = s.slice(i, i + 2);
    if (['<=', '>=', '<>'].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('&=<>+-*/(),'.includes(ch)) { out.push({ t: ch === '(' || ch === ')' || ch === ',' ? ch : 'op', v: ch }); i++; continue; }
    // 시트 이름이 따옴표로 싸인 참조: '1.표지'!$D$9
    let sheet = null;
    if (ch === "'") {
      let j = i + 1; let v = '';
      while (j < s.length) { if (s[j] === "'") { if (s[j + 1] === "'") { v += "'"; j += 2; continue; } break; } v += s[j++]; }
      if (s[j + 1] !== '!') throw new Unsupported('quote');
      sheet = v; i = j + 2;
    }
    const m = /^[^\s&=<>+\-*/(),"'!]+(?:![^\s&=<>+\-*/(),"']+)?/.exec(s.slice(i));
    if (!m) throw new Unsupported(`token at ${i}`);
    let word = m[0]; i += word.length;
    if (!sheet && word.includes('!')) { const k = word.indexOf('!'); sheet = word.slice(0, k); word = word.slice(k + 1); }
    if (/^\d+(\.\d+)?$/.test(word) && !sheet) { out.push({ t: 'num', v: Number(word) }); continue; }
    const ref = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/i.exec(word);
    if (ref) { out.push({ t: 'ref', sheet, a: `${ref[1].toUpperCase()}${ref[2]}`, b: ref[3] ? `${ref[3].toUpperCase()}${ref[4]}` : null }); continue; }
    if (sheet) throw new Unsupported('sheet name');
    if (s[i] === '(') { out.push({ t: 'fn', v: word.toUpperCase() }); continue; }
    if (/^(TRUE|FALSE)$/i.test(word)) { out.push({ t: 'bool', v: word.toUpperCase() === 'TRUE' }); continue; }
    out.push({ t: 'name', v: word });
  }
  return out;
}

// 우선순위: 비교 < & < + - < * / < 단항
function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const PREC = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4 };
  function primary() {
    const t = tokens[p++];
    if (!t) throw new Unsupported('end');
    if (t.t === 'op' && (t.v === '-' || t.v === '+')) return { k: 'neg', sign: t.v, e: expr(5) };
    if (t.t === '(') { const e = expr(0); if (tokens[p++]?.t !== ')') throw new Unsupported(')'); return e; }
    if (t.t === 'fn') {
      p++; // (
      const args = [];
      if (peek()?.t !== ')') { for (;;) { args.push(expr(0)); if (peek()?.t === ',') { p++; continue; } break; } }
      if (tokens[p++]?.t !== ')') throw new Unsupported('fn )');
      return { k: 'fn', name: t.v, args };
    }
    return { k: t.t, ...t };
  }
  function expr(min) {
    let left = primary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op' || PREC[t.v] === undefined || PREC[t.v] < min) break;
      p++;
      left = { k: 'bin', op: t.v, l: left, r: expr(PREC[t.v] + 1) };
    }
    return left;
  }
  const e = expr(0);
  if (p !== tokens.length) throw new Unsupported('trailing');
  return e;
}

function textFormat(v, fmt) {
  const f = String(fmt);
  if (!/[ymdaYMDA]/.test(f) || typeof v !== 'number') {
    if (typeof v === 'number' && /^0(\.0+)?$/.test(f)) return v.toFixed((f.split('.')[1] || '').length);
    return v === null || v === undefined ? '' : String(v);
  }
  const d = serialToDate(v);
  const Y = d.getUTCFullYear(); const M = d.getUTCMonth() + 1; const D = d.getUTCDate(); const W = d.getUTCDay();
  const pad = (n) => String(n).padStart(2, '0');
  return f.replace(/"([^"]*)"|\\(.)|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|aaaa|aaa/gi, (tok, lit, esc) => {
    if (lit !== undefined) return lit;
    if (esc !== undefined) return esc;
    switch (tok.toLowerCase()) {
      case 'yyyy': return String(Y);
      case 'yy': return pad(Y % 100);
      case 'mm': return pad(M);
      case 'm': return String(M);
      case 'mmm': case 'mmmm': return String(M);
      case 'dd': return pad(D);
      case 'd': return String(D);
      case 'ddd': return EN_DAY[W];
      case 'dddd': return EN_DAY[W] + 'day';
      case 'aaa': return KO_DAY[W];
      case 'aaaa': return `${KO_DAY[W]}요일`;
      default: return tok;
    }
  });
}

const num = (v) => (typeof v === 'number' ? v : v === '' || v === null || v === undefined ? 0 : typeof v === 'boolean' ? (v ? 1 : 0) : Number.isFinite(Number(v)) ? Number(v) : (() => { throw new Unsupported('#VALUE'); })());
const str = (v) => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v));

// book: { get(sheet, ref) → 값, range(sheet, a, b) → 2차원 배열, name(n) → { sheet, a, b } }
function evaluate(node, book, sheet) {
  const ev = (n) => evaluate(n, book, sheet);
  switch (node.k) {
    case 'num': case 'str': case 'bool': return node.v;
    case 'ref': return book.get(node.sheet || sheet, node.a);
    case 'name': { const r = book.name(node.v); if (!r) throw new Unsupported(`name ${node.v}`); return book.get(r.sheet, r.a); }
    case 'neg': { const v = num(ev(node.e)); return node.sign === '-' ? -v : v; }
    case 'bin': {
      const l = ev(node.l); const r = ev(node.r);
      switch (node.op) {
        case '&': return str(l) + str(r);
        case '+': return num(l) + num(r);
        case '-': return num(l) - num(r);
        case '*': return num(l) * num(r);
        case '/': return num(l) / num(r);
        default: {
          const a = typeof l === 'string' && typeof r === 'string' ? l.toLowerCase() : l;
          const b = typeof l === 'string' && typeof r === 'string' ? r.toLowerCase() : r;
          if (typeof a !== typeof b && !(a === '' || b === '')) { if (node.op === '=') return false; if (node.op === '<>') return true; }
          switch (node.op) { case '=': return a === b; case '<>': return a !== b; case '<': return a < b; case '>': return a > b; case '<=': return a <= b; default: return a >= b; }
        }
      }
    }
    case 'fn': {
      const a = node.args;
      switch (node.name) {
        case 'IF': return (num(ev(a[0])) ? ev(a[1]) : a.length > 2 ? ev(a[2]) : false);
        case 'AND': return a.every((x) => !!num(ev(x)));
        case 'OR': return a.some((x) => !!num(ev(x)));
        case 'TEXT': return textFormat(ev(a[0]), str(ev(a[1])));
        case 'LEN': return str(ev(a[0])).length;
        case 'LEFT': return str(ev(a[0])).slice(0, a.length > 1 ? num(ev(a[1])) : 1);
        case 'RIGHT': { const s = str(ev(a[0])); const n = a.length > 1 ? num(ev(a[1])) : 1; return n ? s.slice(-n) : ''; }
        case 'MID': return str(ev(a[0])).substr(num(ev(a[1])) - 1, num(ev(a[2])));
        case 'TRIM': return str(ev(a[0])).trim().replace(/ +/g, ' ');
        case 'CONCATENATE': return a.map((x) => str(ev(x))).join('');
        case 'YEAR': return serialToDate(num(ev(a[0]))).getUTCFullYear();
        case 'MONTH': return serialToDate(num(ev(a[0]))).getUTCMonth() + 1;
        case 'DAY': return serialToDate(num(ev(a[0]))).getUTCDate();
        case 'VLOOKUP': {
          const key = ev(a[0]);
          const rng = a[1];
          if (rng.k !== 'ref' || !rng.b) throw new Unsupported('vlookup range');
          const col = num(ev(a[2]));
          const exact = a.length < 4 || !num(ev(a[3]));
          if (!exact) throw new Unsupported('approx vlookup');
          const rows = book.range(rng.sheet || sheet, rng.a, rng.b);
          const k = str(key).trim().toLowerCase();
          const row = rows.find((r) => str(r[0]).trim().toLowerCase() === k);
          if (!row) throw new Unsupported('#N/A');
          return row[col - 1] ?? '';
        }
        default: throw new Unsupported(`fn ${node.name}`);
      }
    }
    default: throw new Unsupported(node.k);
  }
}

function compile(formula) { return parse(tokenize(formula)); }

module.exports = { compile, evaluate, textFormat, Unsupported };
