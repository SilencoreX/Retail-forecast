/*
 * Stockcast – tiny SVG chart library (no dependencies).
 * Charts: line (with forecast band), vertical bars, horizontal bars, heat map.
 * Everything is drawn with inline attributes so a chart can be exported as PNG.
 */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* ---------------------------------------------------------------- helpers */

  function theme() {
    const cs = getComputedStyle(document.documentElement);
    const g = function (n) { return cs.getPropertyValue(n).trim(); };
    return {
      surface: g('--surface') || '#fff',
      ink: g('--ink') || '#111',
      ink2: g('--ink-2') || '#666',
      grid: g('--grid') || '#e5e5e5',
      actual: g('--actual') || '#0e0f12',
      forecast: g('--forecast') || '#2451e6',
      font: g('--font-body') || 'system-ui, sans-serif',
    };
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }

  function niceScale(min, max, count) {
    if (max <= min) max = min + 1;
    const raw = (max - min) / count;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / pow;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v / step) * step);
    return { min: lo, max: hi, ticks: ticks };
  }

  // Compact numbers. Rupees use lakh / crore, other currencies use K / M.
  function compact(v, cur) {
    const a = Math.abs(v);
    const sign = v < 0 ? '-' : '';
    const sym = cur || '';
    function t(n, d) { return String(+n.toFixed(d)); }
    if (sym === '₹') {
      if (a >= 1e7) return sign + sym + t(a / 1e7, 2) + ' Cr';
      if (a >= 1e5) return sign + sym + t(a / 1e5, 2) + ' L';
      if (a >= 1e3) return sign + sym + t(a / 1e3, 1) + 'K';
      return sign + sym + t(a, 0);
    }
    if (a >= 1e9) return sign + sym + t(a / 1e9, 2) + 'B';
    if (a >= 1e6) return sign + sym + t(a / 1e6, 2) + 'M';
    if (a >= 1e3) return sign + sym + t(a / 1e3, 1) + 'K';
    return sign + sym + t(a, 0);
  }
  function full(v, cur) {
    const loc = cur === '₹' ? 'en-IN' : 'en-US';
    return (cur || '') + Math.round(v).toLocaleString(loc);
  }

  function dayDate(n) { return new Date(n * 86400000); }
  function fmtDay(n, withYear) {
    const d = dayDate(n);
    return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + (withYear ? ' ' + d.getUTCFullYear() : '');
  }

  function dateTicks(x0, x1, maxTicks) {
    const span = x1 - x0;
    const out = [];
    if (span > 150) {
      const d0 = dayDate(x0);
      let y = d0.getUTCFullYear();
      let m = d0.getUTCMonth() + 1;
      const all = [];
      for (;;) {
        if (m > 11) { m = 0; y++; }
        const x = Math.round(Date.UTC(y, m, 1) / 86400000);
        if (x > x1) break;
        all.push({ x: x, label: MONTHS[m] + ' ' + String(y).slice(2) });
        m++;
      }
      const step = Math.max(1, Math.ceil(all.length / maxTicks));
      for (let i = 0; i < all.length; i += step) out.push(all[i]);
    } else {
      const step = span > 70 ? 14 : 7;
      let x = x0 + ((8 - ((x0 + 4) % 7)) % 7); // first Monday on or after x0
      for (; x <= x1; x += step) out.push({ x: x, label: fmtDay(x) });
      while (out.length > maxTicks) out.splice(1, 1);
    }
    return out;
  }

  function mount(el) {
    el.classList.add('chart');
    el.innerHTML = '';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('xmlns', NS);
    el.appendChild(svg);
    const tip = document.createElement('div');
    tip.className = 'tip';
    tip.setAttribute('role', 'status');
    el.appendChild(tip);
    return { svg: svg, tip: tip };
  }

  function showTip(el, tip, html, px, py) {
    tip.innerHTML = html;
    tip.style.display = 'block';
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const cw = el.clientWidth;
    let left = px + 14;
    if (left + w > cw - 4) left = px - w - 14;
    if (left < 4) left = 4;
    let top = py - h / 2;
    if (top < 0) top = 0;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }
  function hideTip(tip) { tip.style.display = 'none'; }

  // Mouse hover and finger slide. A lifted finger keeps the value on screen until a tap elsewhere.
  function scrub(el, target, move, hide) {
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerdown', move);
    target.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') hide(); });
    target.addEventListener('pointercancel', hide); // the page started scrolling
    el.__hide = hide;
  }
  document.addEventListener('pointerdown', function (e) {
    Array.prototype.forEach.call(document.querySelectorAll('.chart'), function (el) { if (el.__hide && !el.contains(e.target)) el.__hide(); });
  });

  function legendDot(color, dashed) {
    return '<i class="sw" style="' + (dashed ? 'border-top:2px dashed ' + color + ';height:0;background:none' : 'background:' + color) + '"></i>';
  }

  /* ------------------------------------------------------------- line chart */

  /**
   * opts: {
   *   series: [{name, color, dash, x:[days], y:[]}],
   *   band: {x:[], lo:[], hi:[], color, name},
   *   divider: day number where the forecast starts,
   *   height, label, yFmt(v), valFmt(v), xLabel(day)
   * }
   */
  function line(el, opts) {
    el.__draw = function () { line(el, opts); };
    const T = theme();
    const parts = mount(el);
    const svg = parts.svg;
    const W = Math.max(280, el.clientWidth);
    const H = opts.height || 320;
    const m = { l: 58, r: 14, t: 12, b: 26 };
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', opts.label || 'Line chart');
    svg.setAttribute('style', 'font-family:' + T.font);

    let x0 = Infinity, x1 = -Infinity, yMax = 0;
    opts.series.forEach(function (s) {
      s.x.forEach(function (v, i) {
        if (v < x0) x0 = v;
        if (v > x1) x1 = v;
        if (s.y[i] > yMax) yMax = s.y[i];
      });
    });
    if (opts.band) opts.band.hi.forEach(function (v) { if (v > yMax) yMax = v; });
    const sc = niceScale(0, yMax * 1.04, 4);
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;
    const X = function (v) { return m.l + ((v - x0) / Math.max(1, x1 - x0)) * pw; };
    const Y = function (v) { return m.t + ph - ((v - sc.min) / (sc.max - sc.min)) * ph; };

    let h = '<rect width="' + W + '" height="' + H + '" fill="' + T.surface + '"/>';
    sc.ticks.forEach(function (t) {
      h += '<line x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + Y(t) + '" y2="' + Y(t) + '" stroke="' + T.grid + '" stroke-width="1"/>';
      h += '<text x="' + (m.l - 8) + '" y="' + (Y(t) + 4) + '" text-anchor="end" font-size="11" fill="' + T.ink2 + '">' + esc(opts.yFmt(t)) + '</text>';
    });
    dateTicks(x0, x1, Math.max(3, Math.floor(W / 95))).forEach(function (t) {
      h += '<text x="' + X(t.x) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="11" fill="' + T.ink2 + '">' + esc(t.label) + '</text>';
    });
    if (opts.band) {
      const b = opts.band;
      let d = '';
      b.x.forEach(function (v, i) { d += (i ? 'L' : 'M') + X(v).toFixed(1) + ' ' + Y(b.hi[i]).toFixed(1); });
      for (let i = b.x.length - 1; i >= 0; i--) d += 'L' + X(b.x[i]).toFixed(1) + ' ' + Y(b.lo[i]).toFixed(1);
      h += '<path d="' + d + 'Z" fill="' + b.color + '" fill-opacity="0.16" class="band"/>';
    }
    if (opts.divider != null) {
      const dx = X(opts.divider);
      h += '<line x1="' + dx + '" x2="' + dx + '" y1="' + m.t + '" y2="' + (m.t + ph) + '" stroke="' + T.ink2 + '" stroke-width="1" stroke-dasharray="2 3"/>';
    }
    opts.series.forEach(function (s) {
      let d = '';
      s.x.forEach(function (v, i) { d += (i ? 'L' : 'M') + X(v).toFixed(1) + ' ' + Y(s.y[i]).toFixed(1); });
      h += '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" class="series"' + (s.dash ? ' stroke-dasharray="' + s.dash + '"' : '') + '/>';
    });
    h += '<g class="hover" style="display:none"><line y1="' + m.t + '" y2="' + (m.t + ph) + '" stroke="' + T.ink2 + '" stroke-width="1"/></g>';
    h += '<rect class="hit" x="' + m.l + '" y="' + m.t + '" width="' + pw + '" height="' + ph + '" fill="transparent"/>';
    svg.innerHTML = h;

    // lookup by x
    const lookup = {};
    opts.series.forEach(function (s, si) {
      s.x.forEach(function (v, i) { (lookup[v] = lookup[v] || {})[si] = s.y[i]; });
    });
    if (opts.band) opts.band.x.forEach(function (v, i) { (lookup[v] = lookup[v] || {}).band = [opts.band.lo[i], opts.band.hi[i]]; });
    const xs = Object.keys(lookup).map(Number).sort(function (a, b) { return a - b; });
    const hover = svg.querySelector('.hover');
    const hit = svg.querySelector('.hit');
    function move(ev) {
      const r = svg.getBoundingClientRect();
      const px = ev.clientX - r.left;
      const target = x0 + ((px - m.l) / pw) * (x1 - x0);
      let lo = 0, hi = xs.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < target) lo = mid; else hi = mid; }
      const xv = Math.abs(xs[lo] - target) <= Math.abs(xs[hi] - target) ? xs[lo] : xs[hi];
      const row = lookup[xv];
      hover.style.display = '';
      hover.querySelector('line').setAttribute('x1', X(xv));
      hover.querySelector('line').setAttribute('x2', X(xv));
      Array.prototype.forEach.call(hover.querySelectorAll('circle'), function (c) { c.remove(); });
      let body = '<b>' + esc(opts.xLabel ? opts.xLabel(xv) : fmtDay(xv, true)) + '</b>';
      opts.series.forEach(function (s, si) {
        if (row[si] == null) return;
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', X(xv)); c.setAttribute('cy', Y(row[si])); c.setAttribute('r', 4);
        c.setAttribute('fill', s.color); c.setAttribute('stroke', T.surface); c.setAttribute('stroke-width', 2);
        hover.appendChild(c);
        body += '<div>' + legendDot(s.color, !!s.dash) + esc(s.name) + '<span>' + esc(opts.valFmt(row[si])) + '</span></div>';
      });
      if (row.band) body += '<div class="muted">Likely range<span>' + esc(opts.valFmt(row.band[0])) + ' to ' + esc(opts.valFmt(row.band[1])) + '</span></div>';
      showTip(el, parts.tip, body, X(xv), m.t + 30);
    }
    scrub(el, hit, move, function () { hover.style.display = 'none'; hideTip(parts.tip); });
  }

  /* ----------------------------------------------------------- vertical bars */

  /** items: [{label, value, note, faded}] */
  function vbars(el, opts) {
    el.__draw = function () { vbars(el, opts); };
    const T = theme();
    const parts = mount(el);
    const svg = parts.svg;
    const items = opts.items;
    const W = Math.max(260, el.clientWidth);
    const H = opts.height || 240;
    const m = { l: 52, r: 8, t: 22, b: 26 };
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', opts.label || 'Bar chart');
    svg.setAttribute('style', 'font-family:' + T.font);
    const max = Math.max.apply(null, items.map(function (i) { return i.value; }).concat([1]));
    const sc = niceScale(0, max * 1.05, 4);
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;
    const Y = function (v) { return m.t + ph - (v / sc.max) * ph; };
    const slot = pw / items.length;
    const bw = Math.max(4, Math.min(40, slot - 2));
    let h = '<rect width="' + W + '" height="' + H + '" fill="' + T.surface + '"/>';
    sc.ticks.forEach(function (t) {
      h += '<line x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + Y(t) + '" y2="' + Y(t) + '" stroke="' + T.grid + '"/>';
      h += '<text x="' + (m.l - 8) + '" y="' + (Y(t) + 4) + '" text-anchor="end" font-size="11" fill="' + T.ink2 + '">' + esc(opts.yFmt(t)) + '</text>';
    });
    const every = Math.max(1, Math.ceil(items.length / Math.max(3, Math.floor(pw / 46))));
    let maxIdx = 0;
    items.forEach(function (it, i) { if (it.value > items[maxIdx].value) maxIdx = i; });
    items.forEach(function (it, i) {
      const cx = m.l + slot * i + slot / 2;
      const top = Y(Math.max(0, it.value));
      const hh = Math.max(0, m.t + ph - top);
      const r = Math.min(4, bw / 2, hh);
      const x = cx - bw / 2;
      const y = top;
      // rounded top, flat base
      const d = 'M' + x + ' ' + (y + hh) + 'V' + (y + r) + 'Q' + x + ' ' + y + ' ' + (x + r) + ' ' + y + 'H' + (x + bw - r) + 'Q' + (x + bw) + ' ' + y + ' ' + (x + bw) + ' ' + (y + r) + 'V' + (y + hh) + 'Z';
      h += '<path d="' + d + '" fill="' + (i === maxIdx ? T.forecast : T.actual) + '"' + (it.faded ? ' fill-opacity="0.3"' : '') + ' data-i="' + i + '" class="bar" style="--i:' + i + '"/>';
      if (i % every === 0 || i === items.length - 1) {
        if (i % every === 0) h += '<text x="' + cx + '" y="' + (H - 7) + '" text-anchor="middle" font-size="11" fill="' + T.ink2 + '">' + esc(it.label) + '</text>';
      }
    });
    if (items.length) {
      const mx = m.l + slot * maxIdx + slot / 2;
      h += '<text x="' + Math.min(W - m.r - 2, Math.max(m.l + 2, mx)) + '" y="' + (Y(items[maxIdx].value) - 6) + '" text-anchor="middle" font-size="11" font-weight="600" fill="' + T.ink + '">' + esc(opts.yFmt(items[maxIdx].value)) + '</text>';
    }
    // hit areas
    items.forEach(function (it, i) {
      h += '<rect class="hit" data-i="' + i + '" x="' + (m.l + slot * i) + '" y="' + m.t + '" width="' + slot + '" height="' + ph + '" fill="transparent"/>';
    });
    svg.innerHTML = h;
    // one listener for the whole chart: a touch stays with the element it started on, so read the bar from x
    scrub(el, svg, function (ev) {
      const i = Math.max(0, Math.min(items.length - 1, Math.floor((ev.clientX - svg.getBoundingClientRect().left - m.l) / slot)));
      const it = items[i];
      if (!it) return;
      showTip(el, parts.tip, '<b>' + esc(it.tipLabel || it.label) + '</b><div>' + legendDot(T.actual) + esc(opts.name || 'Total') + '<span>' + esc(opts.valFmt(it.value)) + '</span></div>' + (it.note ? '<div class="muted">' + esc(it.note) + '</div>' : ''), m.l + slot * i + slot / 2, Y(it.value));
    }, function () { hideTip(parts.tip); });
  }

  /* --------------------------------------------------------- horizontal bars */

  /** items: [{label, value, sub}] */
  function hbars(el, opts) {
    el.__draw = function () { hbars(el, opts); };
    const T = theme();
    const parts = mount(el);
    const svg = parts.svg;
    const items = opts.items;
    const W = Math.max(260, el.clientWidth);
    const rowH = 28;
    const H = items.length * rowH + 8;
    const labelW = Math.min(170, Math.max(96, W * 0.36));
    const valueW = 64;
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', opts.label || 'Bar chart');
    svg.setAttribute('style', 'font-family:' + T.font);
    const max = Math.max.apply(null, items.map(function (i) { return i.value; }).concat([1]));
    const pw = W - labelW - valueW;
    let h = '<rect width="' + W + '" height="' + H + '" fill="' + T.surface + '"/>';
    items.forEach(function (it, i) {
      const y = 4 + i * rowH;
      const bw = Math.max(2, (it.value / max) * pw);
      const maxChars = Math.floor((labelW - 14) / 7.2);
      const lab = it.label.length > maxChars ? it.label.slice(0, maxChars - 1) + '…' : it.label;
      h += '<text x="' + (labelW - 10) + '" y="' + (y + 16) + '" text-anchor="end" font-size="12" fill="' + T.ink + '">' + esc(lab) + '</text>';
      const x = labelW;
      const r = Math.min(4, bw);
      h += '<path d="M' + x + ' ' + (y + 4) + 'H' + (x + bw - r) + 'Q' + (x + bw) + ' ' + (y + 4) + ' ' + (x + bw) + ' ' + (y + 4 + r) + 'V' + (y + 16 - r) + 'Q' + (x + bw) + ' ' + (y + 16) + ' ' + (x + bw - r) + ' ' + (y + 16) + 'H' + x + 'Z" fill="' + (it.value === max ? T.forecast : T.actual) + '" class="hbar" style="--i:' + i + '"/>';
      h += '<text x="' + (x + bw + 6) + '" y="' + (y + 15) + '" font-size="11" fill="' + T.ink2 + '">' + esc(opts.yFmt(it.value)) + '</text>';
      h += '<rect class="hit" data-i="' + i + '" x="0" y="' + y + '" width="' + W + '" height="' + rowH + '" fill="transparent"/>';
    });
    svg.innerHTML = h;
    Array.prototype.forEach.call(svg.querySelectorAll('rect.hit'), function (r) {
      function on(ev) {
        const i = +r.getAttribute('data-i');
        const it = items[i];
        const rect = el.getBoundingClientRect();
        showTip(el, parts.tip, '<b>' + esc(it.label) + '</b><div>' + legendDot(T.actual) + esc(opts.name || 'Total') + '<span>' + esc(opts.valFmt(it.value)) + '</span></div>' + (it.sub ? '<div class="muted">' + esc(it.sub) + '</div>' : ''), ev.clientX - rect.left, 4 + i * rowH + 14);
      }
      scrub(el, r, on, function () { hideTip(parts.tip); });
    });
  }

  /* --------------------------------------------------------------- heat map */

  /** opts: {rows:[label], cols:[label], tips:[title per column], values:[row][col] or null, height} Darker blue = higher. */
  function heat(el, opts) {
    el.__draw = function () { heat(el, opts); };
    const T = theme();
    const parts = mount(el);
    const svg = parts.svg;
    const W = Math.max(280, el.clientWidth);
    const rows = opts.rows, cols = opts.cols, gap = 3;
    const m = { l: 40, t: 4, b: 26, r: 2 };
    const cw = (W - m.l - m.r) / cols.length;
    const ch = Math.max(24, Math.min(34, (W < 500 ? 28 : 34)));
    const H = m.t + rows.length * ch + m.b;
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', opts.label || 'Heat map');
    svg.setAttribute('style', 'font-family:' + T.font);
    let max = 0;
    opts.values.forEach(function (r) { r.forEach(function (v) { if (v != null && v > max) max = v; }); });
    let h = '<rect width="' + W + '" height="' + H + '" fill="' + T.surface + '"/>';
    rows.forEach(function (r, i) {
      h += '<text x="' + (m.l - 8) + '" y="' + (m.t + i * ch + ch / 2 + 4) + '" text-anchor="end" font-size="11" fill="' + T.ink2 + '">' + esc(r) + '</text>';
      cols.forEach(function (c, j) {
        const v = opts.values[i][j];
        h += '<rect x="' + (m.l + j * cw + gap / 2) + '" y="' + (m.t + i * ch + gap / 2) + '" width="' + Math.max(2, cw - gap) + '" height="' + (ch - gap) + '" rx="5" fill="' + (v == null ? T.grid : T.forecast) + '"' + (v == null ? ' fill-opacity="0.6"' : ' fill-opacity="' + (0.08 + 0.92 * (max ? v / max : 0)).toFixed(3) + '"') + '/>';
      });
    });
    const every = Math.max(1, Math.ceil(cols.length / Math.max(3, Math.floor((W - m.l) / 44))));
    cols.forEach(function (c, j) {
      if (j % every === 0) h += '<text x="' + (m.l + j * cw + cw / 2) + '" y="' + (H - 7) + '" text-anchor="middle" font-size="11" fill="' + T.ink2 + '">' + esc(c) + '</text>';
    });
    svg.innerHTML = h;
    scrub(el, svg, function (ev) {
      const r = svg.getBoundingClientRect();
      const j = Math.floor((ev.clientX - r.left - m.l) / cw);
      const i = Math.floor((ev.clientY - r.top - m.t) / ch);
      const v = i >= 0 && i < rows.length && j >= 0 && j < cols.length ? opts.values[i][j] : null;
      if (v == null) { hideTip(parts.tip); return; }
      showTip(el, parts.tip, '<b>' + esc(rows[i] + ', ' + ((opts.tips && opts.tips[j]) || cols[j])) + '</b><div>' + legendDot(T.forecast) + esc(opts.name || 'Average per day') + '<span>' + esc(opts.valFmt(v)) + '</span></div>', m.l + j * cw + cw / 2, m.t + i * ch + ch / 2);
    }, function () { hideTip(parts.tip); });
  }

  /* ------------------------------------------------------------- PNG export */

  // A canvas copy of a chart. The SVG is read at call time, so the chart may change right after.
  function image(el, scale, title) {
    const svg = el.querySelector('svg');
    const T = theme();
    const w = +svg.getAttribute('width');
    const h = +svg.getAttribute('height');
    const pad = title ? 34 : 0;
    const clone = svg.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('.hover'), function (n) { n.remove(); });
    const wrap = '<svg xmlns="' + NS + '" width="' + w + '" height="' + (h + pad) + '" viewBox="0 0 ' + w + ' ' + (h + pad) + '" style="font-family:' + esc(T.font) + '">' +
      '<rect width="' + w + '" height="' + (h + pad) + '" fill="' + T.surface + '"/>' +
      (title ? '<text x="14" y="23" font-size="14" font-weight="600" fill="' + T.ink + '">' + esc(title) + '</text>' : '') +
      '<g transform="translate(0 ' + pad + ')">' + clone.innerHTML + '</g></svg>';
    return new Promise(function (ok, fail) {
      const url = URL.createObjectURL(new Blob([wrap], { type: 'image/svg+xml;charset=utf-8' }));
      const img = new Image();
      img.onload = function () {
        const c = document.createElement('canvas');
        c.width = w * scale; c.height = (h + pad) * scale;
        const ctx = c.getContext('2d');
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        ok(c);
      };
      img.onerror = fail;
      img.src = url;
    });
  }

  function exportPNG(el, filename, title) {
    if (!el.querySelector('svg')) return;
    image(el, 2, title).then(function (c) {
      c.toBlob(function (blob) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, 'image/png');
    });
  }

  function redrawAll() {
    Array.prototype.forEach.call(document.querySelectorAll('.chart'), function (el) { if (el.__draw) el.__draw(); });
  }

  root.Charts = { line: line, vbars: vbars, hbars: hbars, heat: heat, exportPNG: exportPNG, image: image, redrawAll: redrawAll, compact: compact, full: full, fmtDay: fmtDay, theme: theme };
})(window);
