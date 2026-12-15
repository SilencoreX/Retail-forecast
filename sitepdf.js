/*
 * Stockcast – "whole website as PDF".
 * The page opens a hidden copy of itself at desktop width (index.html?pdf), loaded with the same files and
 * settings. That copy is photographed with html2canvas and cut into A4 pages at section edges, so the PDF
 * looks the same from a phone or a laptop.
 */
(function () {
  'use strict';
  const W = 1200;
  const RATIO = 1754 / 1240; // A4
  const BG = '#f6f5f1';

  /* ---- the parent page: open the hidden copy, wait for it, get the PDF back */
  function make(feed, progress) {
    window.__stockcastFeed = feed;
    const fr = document.createElement('iframe');
    fr.src = 'index.html?pdf';
    fr.setAttribute('aria-hidden', 'true');
    fr.tabIndex = -1;
    fr.style.cssText = 'position:fixed;left:-20000px;top:0;width:' + W + 'px;height:900px;border:0;opacity:0;pointer-events:none';
    document.body.appendChild(fr);
    const t0 = Date.now();
    return new Promise(function (ok, fail) {
      (function wait() {
        if (fr.contentWindow && fr.contentWindow.__pdfReady) return ok();
        if (Date.now() - t0 > 90000) return fail(new Error('The page took too long to get ready.'));
        setTimeout(wait, 200);
      })();
    }).then(function () { return fr.contentWindow.SitePDF.capture(progress); })
      .finally(function () { fr.remove(); delete window.__stockcastFeed; });
  }

  /* ---- inside the hidden copy */
  function loadLib() {
    return new Promise(function (ok, fail) {
      if (window.html2canvas) return ok();
      const s = document.createElement('script');
      s.src = 'html2canvas.min.js';
      s.onload = ok;
      s.onerror = function () { fail(new Error('Could not load the page capture tool. Check your internet and try again.')); };
      document.head.appendChild(s);
    });
  }
  const $ = function (id) { return document.getElementById(id); };

  function tidy(feed) { // this copy is thrown away, so change it freely
    const st = document.createElement('style');
    st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; letter-spacing: normal !important; font-variant-numeric: normal !important; }' +
      '.reveal { opacity: 1 !important; transform: none !important; }' +
      '.top, .controls { position: static !important; backdrop-filter: none !important; }' +
      '.top { background: ' + BG + ' !important; } .hero { min-height: 0 !important; padding-top: 20px; }' +
      '.top .actions, .top nav, #loader, #progress, .cta, .chart-tools, .table-tools, .btn.small, .more, details.table-view, .help, .notice button, .stage-tip, .controls, #dlMainPng, .field select { display: none !important; }' +
      '.pdf-filters { margin: 14px 0 0; color: #5c5f66; font-size: 14px; }' +
      '.shop { display: flex; align-items: center; gap: 12px; font-size: 18px; font-weight: 600; } .shop img { max-height: 40px; max-width: 160px; }';
    document.head.appendChild(st);
    // current settings as one line, in place of the controls
    const v = feed.view, bits = [v.metric === 'units' ? 'Units sold' : 'Revenue', v.H + ' day forecast'];
    if (v.category) bits.push(v.category);
    if (v.store) bits.push(v.store);
    if (v.uplift) bits.push('What-if ' + (v.uplift > 0 ? '+' : '-') + Math.abs(v.uplift) + '% (your assumption)');
    const p = document.createElement('p');
    p.className = 'pdf-filters wrap';
    p.textContent = bits.join('  ·  ');
    $('controls').parentNode.insertBefore(p, $('controls'));
    // the shop, top right
    const shop = feed.shop || {};
    if (shop.name || shop.logo) {
      const d = document.createElement('div');
      d.className = 'shop';
      if (shop.logo) { const im = document.createElement('img'); im.src = shop.logo; im.alt = ''; d.appendChild(im); }
      if (shop.name) d.appendChild(document.createTextNode(shop.name));
      document.querySelector('.top .wrap').appendChild(d);
    }
    // the 3D scene is a WebGL canvas, so swap it for a picture of the finished bars
    const cv = $('scene'), box = cv.parentNode;
    const url = window.Scene.snapshot(box.clientWidth, box.clientHeight);
    if (url) { const im = new Image(); im.src = url; im.alt = ''; im.style.cssText = 'display:block;width:100%;height:100%'; cv.replaceWith(im); }
    Array.prototype.forEach.call(document.querySelectorAll('input[data-stock]'), function (i) {
      const s = document.createElement('span'); s.textContent = i.value; i.replaceWith(s);
    });
  }

  async function capture(progress) {
    const feed = window.parent.__stockcastFeed;
    await loadLib();
    await document.fonts.ready;
    tidy(feed);
    await new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); });
    const H0 = Math.ceil(document.documentElement.scrollHeight);

    // Where a page may end: just above a block, never through one. Measured in the copy html2canvas draws from,
    // because its text can wrap a little differently from this page.
    function measure(doc) {
      const win = doc.defaultView, cand = [0], heads = [];
      Array.prototype.forEach.call(doc.querySelectorAll('.hero, .kpis, .section, .section > h2, .panel, .movers > div, .facts li, tbody tr, footer, .uplift-note, .notice'), function (el) {
        const r = el.getBoundingClientRect();
        if (r.height > 0) cand.push(Math.round(r.top + win.scrollY));
      });
      Array.prototype.forEach.call(doc.querySelectorAll('.section > h2'), function (el) { heads.push(Math.round(el.getBoundingClientRect().top + win.scrollY)); });
      return { H: Math.ceil(doc.body.getBoundingClientRect().bottom + win.scrollY), cand: cand, heads: heads };
    }
    let geo = measure(document);
    const scale = Math.max(1, Math.min(2, Math.sqrt(14.5e6 / (W * (H0 + 200))))); // keeps phones' canvases small enough
    if (progress) progress('Photographing the page');
    const full = await window.html2canvas(document.body, { scale: scale, width: W, height: H0 + 200, windowWidth: W, windowHeight: H0 + 200, backgroundColor: BG, useCORS: true, logging: false, onclone: function (doc) { geo = measure(doc); } });

    const foot = 56, pageH = Math.round(W * RATIO), body = pageH - foot, H = Math.min(geo.H, H0 + 200);
    const cuts = [0];
    while (H - cuts[cuts.length - 1] > body) {
      const y = cuts[cuts.length - 1];
      const ok = geo.cand.filter(function (c) { return c > y + body * 0.25 && c <= y + body; });
      let cut = ok.length ? Math.max.apply(null, ok) : y + body;
      const head = geo.heads.filter(function (t) { return t < cut && cut - t < 180 && t > y + body * 0.25; }).pop();
      cuts.push(head != null ? head : cut); // keep a heading with its panel
    }
    cuts.push(H);

    const pages = [], pw = Math.round(W * scale), ph = Math.round(W * RATIO * scale), n = cuts.length - 1;
    for (let i = 0; i < n; i++) {
      if (progress) progress('Page ' + (i + 1) + ' of ' + n);
      const c = document.createElement('canvas');
      c.width = pw; c.height = ph;
      const x = c.getContext('2d');
      x.fillStyle = BG; x.fillRect(0, 0, pw, ph);
      x.drawImage(full, 0, Math.round(cuts[i] * scale), pw, Math.round((cuts[i + 1] - cuts[i]) * scale), 0, 0, pw, Math.round((cuts[i + 1] - cuts[i]) * scale));
      x.fillStyle = '#5c5f66'; x.font = Math.round(15 * scale) + 'px Geist, system-ui, sans-serif'; x.textBaseline = 'middle';
      const label = ((feed.shop && feed.shop.name) ? feed.shop.name + '  ·  ' : '') + 'Stockcast';
      x.fillText(label, Math.round(48 * scale), ph - Math.round(foot / 2 * scale) + Math.round(8 * scale));
      x.textAlign = 'right'; x.fillText('Page ' + (i + 1) + ' of ' + n, pw - Math.round(48 * scale), ph - Math.round(foot / 2 * scale) + Math.round(8 * scale));
      const bin = atob(c.toDataURL('image/jpeg', 0.9).split(',')[1]);
      pages.push(Uint8Array.from(bin, function (ch) { return ch.charCodeAt(0); }));
    }
    return new Blob(window.Report.makePDF(pages, pw, ph), { type: 'application/pdf' });
  }

  window.SitePDF = { make: make, capture: capture };
})();
