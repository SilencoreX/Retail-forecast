/*
 * Stockcast – Excel (.xlsx) reader and writer, no libraries.
 * toCSV(buffer): the sheet with the most data -> CSV text (dates become 2026-03-15).
 * build(sheets): [{name, rows, widths}] -> bytes of a .xlsx file (header row bold and frozen).
 * Needs DecompressionStream (all current browsers, Node 18+). Old .xls files are not supported.
 */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------------ zip */

  const u16 = function (b, o) { return b[o] | (b[o + 1] << 8); };
  const u32 = function (b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; };

  async function inflate(data) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzip(buf) {
    const b = new Uint8Array(buf);
    let e = b.length - 22;
    while (e >= 0 && u32(b, e) !== 0x06054b50) e--;
    if (e < 0) throw new Error('This is not an Excel (.xlsx) file.');
    const files = {};
    let p = u32(b, e + 16);
    for (let i = 0, n = u16(b, e + 10); i < n && u32(b, p) === 0x02014b50; i++) {
      const nlen = u16(b, p + 28);
      const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen));
      files[name] = { method: u16(b, p + 10), size: u32(b, p + 20), at: u32(b, p + 42) };
      p += 46 + nlen + u16(b, p + 30) + u16(b, p + 32);
    }
    return async function get(name) {
      const f = files[name];
      if (!f) return null;
      const start = f.at + 30 + u16(b, f.at + 26) + u16(b, f.at + 28);
      const raw = b.subarray(start, start + f.size);
      return new TextDecoder().decode(f.method === 0 ? raw : await inflate(raw));
    };
  }

  /* ----------------------------------------------------------------- read */

  function unxml(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, function (m, g) {
      if (g[0] === '#') return String.fromCodePoint(g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : +g.slice(1));
      return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[g.toLowerCase()];
    });
  }
  function textOf(xml) { // joins every <t> of a rich-text string, leaves out phonetic hints
    let out = '';
    xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<t\b[^>]*>([\s\S]*?)<\/t>/g, function (m, t) { out += t; return ''; });
    return unxml(out);
  }
  function attr(s, name) { const m = new RegExp('\\b' + name + '="([^"]*)"').exec(s); return m ? unxml(m[1]) : null; }

  const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  function dateStyles(styles) { // which cell styles show a date
    const custom = {};
    (styles.match(/<numFmt\b[^>]*>/g) || []).forEach(function (t) { custom[attr(t, 'numFmtId')] = attr(t, 'formatCode') || ''; });
    const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles);
    const out = [];
    (block ? block[1].match(/<xf\b[^>]*>/g) || [] : []).forEach(function (t, i) {
      const id = +attr(t, 'numFmtId');
      const code = custom[id] != null ? custom[id].replace(/"[^"]*"|\[[^\]]*\]|\\./g, '') : '';
      out[i] = BUILTIN_DATE.has(id) || (custom[id] != null && /[dmyhs]/i.test(code) && !/general/i.test(code));
    });
    return out;
  }
  function isoDate(serial) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+serial) * 86400000);
    return isNaN(d) ? String(serial) : d.toISOString().slice(0, 10);
  }
  function colIndex(ref) {
    let n = 0;
    for (const ch of /^[A-Z]+/i.exec(ref)[0].toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
    return n - 1;
  }
  function csvField(v) { return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }

  async function toCSV(buf) {
    let get;
    try { get = await unzip(buf); } catch (e) { throw e.message.indexOf('not an Excel') >= 0 ? e : new Error('This file could not be opened. If it has a password, remove it and save again.'); }
    const book = await get('xl/workbook.xml');
    if (!book) throw new Error('This is not an Excel (.xlsx) file.');
    const rels = (await get('xl/_rels/workbook.xml.rels')) || '';
    const shared = [];
    ((await get('xl/sharedStrings.xml')) || '').replace(/<si\b[^>]*>([\s\S]*?)<\/si>/g, function (m, si) { shared.push(textOf(si)); return ''; });
    const dates = dateStyles((await get('xl/styles.xml')) || '');

    const found = [];
    const sheets = (book.match(/<sheet\b[^>]*>/g) || []).map(function (t) { return { name: attr(t, 'name'), id: attr(t, 'r:id') }; });
    for (const sh of sheets) {
      const rel = (rels.match(/<Relationship\b[^>]*>/g) || []).filter(function (t) { return attr(t, 'Id') === sh.id; })[0];
      if (!rel) continue;
      const target = attr(rel, 'Target').replace(/^\//, '');
      const xml = await get(target.indexOf('xl/') === 0 ? target : 'xl/' + target);
      if (!xml) continue;
      const grid = {};
      let width = 0;
      let cells = 0;
      xml.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, function (m, a, inner) {
        const ref = attr(a, 'r');
        if (!ref || inner == null) return '';
        const type = attr(a, 't');
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        let val = '';
        if (type === 'inlineStr') val = textOf(inner);
        else if (v && type === 's') val = shared[+v[1]] || '';
        else if (v && type === 'b') val = v[1] === '1' ? 'TRUE' : 'FALSE';
        else if (v && type === 'e') val = '';
        else if (v && (type === 'str' || type === 'd')) val = unxml(v[1]);
        else if (v) val = dates[+attr(a, 's')] && v[1] !== '' ? isoDate(v[1]) : v[1];
        if (val === '') return '';
        const r = +/\d+/.exec(ref)[0], c = colIndex(ref);
        (grid[r] = grid[r] || {})[c] = val;
        if (c + 1 > width) width = c + 1;
        cells++;
        return '';
      });
      const rows = Object.keys(grid).map(Number).sort(function (x, y) { return x - y; });
      if (!rows.length) continue;
      found.push({ cells: cells, csv: rows.map(function (r) {
        const line = [];
        for (let c = 0; c < width; c++) line.push(csvField(grid[r][c] || ''));
        return line.join(',');
      }).join('\n') });
    }
    if (!found.length) throw new Error('This workbook has no data in it.');
    // the sheet with the most filled cells is the sales sheet, not a small notes or summary sheet
    return found.sort(function (a, b) { return b.cells - a.cells; })[0].csv;
  }

  /* ---------------------------------------------------------------- write */

  const CRC = (function () {
    const t = [];
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }

  function zip(files) { // stored, not compressed: the sheets are small
    const enc = new TextEncoder();
    const out = [], central = [];
    let at = 0;
    function le(n, bytes) { const a = []; for (let i = 0; i < bytes; i++) a.push((n >>> (8 * i)) & 255); return a; }
    files.forEach(function (f) {
      const name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
      const head = [].concat(le(0x04034b50, 4), le(20, 2), le(0x0800, 2), le(0, 2), le(0, 2), le(0x21, 2), le(crc, 4), le(data.length, 4), le(data.length, 4), le(name.length, 2), le(0, 2));
      out.push(Uint8Array.from(head), name, data);
      central.push(Uint8Array.from([].concat(le(0x02014b50, 4), le(20, 2), le(20, 2), le(0x0800, 2), le(0, 2), le(0, 2), le(0x21, 2), le(crc, 4), le(data.length, 4), le(data.length, 4), le(name.length, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(at, 4))), name);
      at += head.length + name.length + data.length;
    });
    const size = central.reduce(function (s, p) { return s + p.length; }, 0);
    const end = Uint8Array.from([].concat(le(0x06054b50, 4), le(0, 2), le(0, 2), le(files.length, 2), le(files.length, 2), le(size, 4), le(at, 4), le(0, 2)));
    return out.concat(central, [end]);
  }

  function esc(s) { return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function colName(i) { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; }

  function sheetXml(sh) {
    let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"' + (sh.head === false ? '' : '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView>') + (sh.head === false ? '/>' : '') + '</sheetViews>';
    if (sh.widths) x += '<cols>' + sh.widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols>';
    x += '<sheetData>';
    sh.rows.forEach(function (row, r) {
      x += '<row r="' + (r + 1) + '">';
      row.forEach(function (v, c) {
        if (v == null || v === '') return;
        const ref = colName(c) + (r + 1);
        if (typeof v === 'number' && isFinite(v)) x += '<c r="' + ref + '" s="' + (Number.isInteger(v) ? 2 : 3) + '"><v>' + v + '</v></c>';
        else x += '<c r="' + ref + '" t="inlineStr"' + (r === 0 && sh.head !== false ? ' s="1"' : '') + '><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
      });
      x += '</row>';
    });
    return x + '</sheetData></worksheet>';
  }

  function build(sheets) {
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const files = [
      { name: '[Content_Types].xml', text: X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>' },
      { name: '_rels/.rels', text: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', text: X + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map(function (s, i) { return '<sheet name="' + esc(s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', text: X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') + '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', text: X + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
    ];
    sheets.forEach(function (s, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', text: sheetXml(s) }); });
    return zip(files);
  }

  root.Xlsx = { toCSV: toCSV, build: build };
  if (typeof module === 'object' && module.exports) module.exports = root.Xlsx;
})(typeof window !== 'undefined' ? window : globalThis);
