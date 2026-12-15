/*
 * Stockcast – downloadable report. Pages are painted on a canvas (A4 at 150 dpi);
 * the summary page is the PNG, all pages together make the PDF. No libraries.
 */
(function () {
  'use strict';

  /** Wraps JPEG page images into a PDF. Returns the file as an array of byte chunks. */
  function makePDF(pages, pxW, pxH) {
    const parts = [], offsets = [];
    let len = 0;
    function push(b) {
      if (typeof b === 'string') b = Uint8Array.from(b, function (c) { return c.charCodeAt(0); });
      parts.push(b);
      len += b.length;
    }
    function obj(n, dict, stream) {
      offsets[n] = len;
      push(n + ' 0 obj\n' + dict + '\n');
      if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
      push('endobj\n');
    }
    push('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map(function (_, i) { return (3 + i * 3) + ' 0 R'; }).join(' ') + '] >>');
    pages.forEach(function (jpg, i) {
      const p = 3 + i * 3;
      const draw = 'q 595.28 0 0 841.89 0 0 cm /Im Do Q';
      obj(p, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im ' + (p + 2) + ' 0 R >> >> /Contents ' + (p + 1) + ' 0 R >>');
      obj(p + 1, '<< /Length ' + draw.length + ' >>', draw);
      obj(p + 2, '<< /Type /XObject /Subtype /Image /Width ' + pxW + ' /Height ' + pxH + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpg.length + ' >>', jpg);
    });
    const xref = len, count = 3 + pages.length * 3;
    push('xref\n0 ' + count + '\n0000000000 65535 f \n');
    for (let i = 1; i < count; i++) push(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
    push('trailer\n<< /Size ' + count + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF');
    return parts;
  }

  if (typeof module === 'object' && module.exports) { module.exports = { makePDF: makePDF }; return; }

  const W = 1240, H = 1754, M = 72, CW = W - M * 2;
  const INK = '#0e0f12', INK2 = '#5c5f66', LINE = '#e2e0d9', BLUE = '#2451e6';
  let canvas, ctx, y, pages, pageNo, footer = 'Stockcast report';

  function font(size, weight) { ctx.font = (weight || 400) + ' ' + size + 'px Geist, system-ui, sans-serif'; }

  function start() {
    canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    ctx = canvas.getContext('2d');
    pages = [];
    pageNo = 0;
    blank();
  }
  function blank() {
    pageNo++;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';
    y = M;
  }
  function keep() {
    font(18);
    ctx.fillStyle = INK2;
    ctx.textAlign = 'left';
    ctx.fillText(footer, M, H - 36);
    ctx.textAlign = 'right';
    ctx.fillText('Page ' + pageNo, W - M, H - 36);
    ctx.textAlign = 'left';
    const bin = atob(canvas.toDataURL('image/jpeg', 0.92).split(',')[1]);
    pages.push(Uint8Array.from(bin, function (c) { return c.charCodeAt(0); }));
  }
  function newPage() { keep(); blank(); }
  function need(h) { if (y + h > H - 80) newPage(); }

  function wrap(str, maxW) {
    const lines = [];
    let line = '';
    String(str).split(/\s+/).forEach(function (word) {
      const next = line ? line + ' ' + word : word;
      if (line && ctx.measureText(next).width > maxW) { lines.push(line); line = word; } else line = next;
    });
    if (line) lines.push(line);
    return lines;
  }
  function fit(str, maxW) {
    str = String(str);
    if (ctx.measureText(str).width <= maxW) return str;
    while (str.length && ctx.measureText(str + '…').width > maxW) str = str.slice(0, -1);
    return str + '…';
  }
  function para(str, size, color, weight) {
    font(size, weight);
    wrap(str, CW).forEach(function (line) {
      need(size * 1.45);
      font(size, weight);
      ctx.fillStyle = color || INK;
      ctx.fillText(line, M, y + size);
      y += size * 1.45;
    });
  }
  function rule() { ctx.fillStyle = LINE; ctx.fillRect(M, y, CW, 2); y += 2; }

  function logo(x, top) {
    ctx.save();
    ctx.translate(x, top);
    ctx.scale(1.35, 1.35);
    ctx.fillStyle = BLUE; ctx.fill(new Path2D('M3 10l13 7v13L3 23z'));
    ctx.fillStyle = INK; ctx.fill(new Path2D('M29 10l-13 7v13l13-7z'));
    ctx.strokeStyle = INK; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.stroke(new Path2D('M16 3l13 7-13 7-13-7z'));
    ctx.restore();
  }
  function image(url) {
    return new Promise(function (ok, fail) {
      const img = new Image();
      img.onload = function () { ok(img); };
      img.onerror = fail;
      img.src = url;
    });
  }

  async function summary(d) {
    await document.fonts.ready;
    start();
    const shop = d.shop || {};
    footer = shop.name ? shop.name + '  ·  Sales forecast' : 'Stockcast report';
    if (shop.logo) {
      const lg = await image(shop.logo);
      const k = Math.min(64 / lg.naturalHeight, 240 / lg.naturalWidth);
      ctx.drawImage(lg, M, y - 6, lg.naturalWidth * k, lg.naturalHeight * k);
      if (shop.name) { font(30, 600); ctx.fillStyle = INK; ctx.fillText(fit(shop.name, W - M * 2 - 240 - lg.naturalWidth * k), M + lg.naturalWidth * k + 22, y + 30); }
    } else if (shop.name) {
      font(34, 600); ctx.fillStyle = INK; ctx.fillText(fit(shop.name, CW - 300), M, y + 30);
    } else {
      logo(M - 4, y - 4);
      font(30, 600); ctx.fillStyle = INK; ctx.fillText('Stockcast', M + 50, y + 28);
    }
    font(20); ctx.fillStyle = INK2; ctx.textAlign = 'right'; ctx.fillText(d.date, W - M, y + 26); ctx.textAlign = 'left';
    y += 72; rule(); y += 36;
    para(d.label, 28, INK2);
    para(d.number, 104, INK, 600);
    y += 8;
    para(d.sub, 24, INK2);
    y += 8;
    para(d.filters, 19, INK);
    font(19); para(fit('Data: ' + d.source, CW), 19, INK2);
    y += 20;

    const url = window.Scene.snapshot(CW, 540);
    if (url) {
      const img = await image(url);
      ctx.strokeStyle = LINE; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.rect(M, y, CW, 580); ctx.stroke();
      ctx.drawImage(img, M, y + 36, CW, 540);
      font(19); ctx.fillStyle = INK; ctx.fillRect(M + 26, y + 26, 14, 14); ctx.fillText(d.stats[0][0], M + 50, y + 40);
      ctx.fillStyle = BLUE; ctx.fillRect(M + 250, y + 26, 14, 14); ctx.fillStyle = INK; ctx.fillText(d.stats[1][0], M + 274, y + 40);
      y += 610;
    }

    const col = CW / d.stats.length;
    d.stats.forEach(function (s, i) {
      font(17); ctx.fillStyle = INK2; ctx.fillText(fit(s[0], col - 12), M + col * i, y + 18);
      let size = 30;
      font(size, 600);
      while (size > 18 && ctx.measureText(s[1]).width > col - 12) font(--size, 600);
      ctx.fillStyle = INK; ctx.fillText(fit(s[1], col - 12), M + col * i, y + 58);
    });
    y += 90; rule(); y += 30;

    para('What your history says', 28, INK, 600);
    y += 6;
    d.insights.forEach(function (t) { need(70); para(t, 21, INK); y += 8; });
  }

  // Draw a chart at a fixed width so the report looks the same from a phone and a laptop
  function chartImage(el) {
    el.style.width = '556px';
    el.__draw();
    const shot = window.Charts.image(el, 2); // copies the SVG right away
    el.style.width = '';
    el.__draw();
    return shot;
  }

  function table(head, rows, widths, leftCols) {
    function row(cells, isHead) {
      font(isHead ? 17 : 19, isHead ? 600 : 400);
      ctx.fillStyle = isHead ? INK2 : INK;
      let x = M;
      cells.forEach(function (c, i) {
        const w = widths[i] * CW;
        const left = leftCols.indexOf(i) >= 0;
        ctx.textAlign = left ? 'left' : 'right';
        ctx.fillText(fit(c, w - 14), left ? x : x + w - 4, y + 26);
        x += w;
      });
      ctx.textAlign = 'left';
      y += 40;
      rule();
    }
    need(130);
    row(head, true);
    rows.forEach(function (r) {
      if (y + 42 > H - 80) { newPage(); row(head, true); }
      row(r, false);
    });
  }

  function save(parts, name, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(parts, { type: type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function png(d) {
    await summary(d);
    const cut = document.createElement('canvas'); // no empty paper under the last line
    cut.width = W;
    cut.height = Math.min(H, Math.ceil(y + M));
    cut.getContext('2d').drawImage(canvas, 0, 0);
    const blob = await new Promise(function (ok) { cut.toBlob(ok, 'image/png'); });
    save([blob], 'stockcast-summary.png', 'image/png');
  }

  async function pdf(d, asBlob) {
    await summary(d);
    newPage();
    para('Sales charts', 40, INK, 600);
    y += 16;
    for (const c of d.charts) {
      const shot = await chartImage(c.el);
      const h = CW * shot.height / shot.width;
      font(20);
      need(60 + wrap(c.note, CW).length * 28 + h);
      para(c.title, 28, INK, 600);
      para(c.note, 19, INK2);
      y += 10;
      need(h);
      ctx.drawImage(shot, M, y, CW, h);
      y += h + 44;
    }
    if (d.compare) {
      need(420);
      para('Compare periods', 40, INK, 600);
      y += 16;
      table(d.compare.head, d.compare.rows, d.compare.widths, d.compare.left);
      y += 30;
    }
    need(130 + d.weeks.length * 42);
    y += 20;
    para('Forecast by week', 40, INK, 600);
    y += 16;
    table(['Week starting', 'Forecast', 'Low', 'High'], d.weeks, [0.34, 0.22, 0.22, 0.22], [0]);
    if (d.products) {
      need(440);
      y += 44;
      para('Products in highest demand', 40, INK, 600);
      y += 16;
      table(d.products.head, d.products.rows, d.products.widths, d.products.left);
    }
    keep();
    const parts = makePDF(pages, W, H);
    if (asBlob) return new Blob(parts, { type: 'application/pdf' });
    save(parts, 'stockcast-report.pdf', 'application/pdf');
  }

  window.Report = { png: png, pdf: pdf, makePDF: makePDF };
})();
