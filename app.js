/* Stockcast – page logic: load data, run the forecast, draw everything. */
(function () {
  'use strict';
  const F = window.Forecast;
  const C = window.Charts;
  const $ = function (id) { return document.getElementById(id); };
  const Z80 = 1.2816;

  const state = {
    ds: null,
    metric: 'revenue',
    H: 30,
    category: '',
    store: '',
    cur: '₹',
    gran: 'weekly',
    hist: 365,
    sort: { key: 'next', dir: -1 },
    query: '',
    showAll: false,
    files: [], // uploaded files: {name, text, ds}; empty while the sample is shown
    uplift: 0, // the what-if, in percent
    stock: {}, // stock in hand by product name, kept in this browser
    shop: { name: '', logo: '' }, // shown at the top of reports
  };
  let last = null; // latest computed results (for downloads)
  // The hidden copy that makes the website PDF is handed the files and settings of the page that opened it
  const feed = (function () { try { return window.frameElement && window.parent.__stockcastFeed; } catch (e) { return null; } })();
  if (feed) document.documentElement.classList.add('pdf');

  function stored(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } // storage can be blocked
  }
  function keep(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* full or blocked */ } }
  try {
    const c = localStorage.getItem('stockcast.currency');
    if (c !== null) state.cur = c;
  } catch (e) { /* storage can be blocked */ }
  state.stock = stored('stockcast.stock', {});
  state.shop = Object.assign(state.shop, stored('stockcast.shop', {}));

  /* ---------------------------------------------------------------- helpers */

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }
  function mean(a) { return a.length ? sum(a) / a.length : 0; }
  function pct(x, d) { return (Math.abs(x) * 100).toFixed(d == null ? 0 : d) + '%'; }
  const isRev = function () { return state.metric === 'revenue'; };
  const unitWord = function () { return isRev() ? 'revenue' : 'units sold'; };
  // Short form for headlines, tables and axes
  function short(v) { return isRev() ? C.compact(v, state.cur) : Math.round(v).toLocaleString(state.cur === '₹' ? 'en-IN' : 'en-US') + ' units'; }
  function cell(v) { return isRev() ? C.compact(v, state.cur) : Math.round(v).toLocaleString(state.cur === '₹' ? 'en-IN' : 'en-US'); }
  function exact(v) { return isRev() ? C.full(v, state.cur) : C.full(v, '') + ' units'; }
  function axis(v) { return isRev() ? C.compact(v, state.cur) : C.compact(v, ''); }
  function fullDate(day) { return F.WEEKDAYS[F.dow(day)].slice(0, 3) + ' ' + C.fmtDay(day, true); }
  function monthName(m) { return F.MONTHS[m.month] + ' ' + m.year; }

  function setPressed(groupId, value) {
    Array.prototype.forEach.call($(groupId).querySelectorAll('button'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-v') === String(value)));
    });
  }

  function notice(kind, html) {
    const n = $('notice');
    n.hidden = !html;
    n.className = 'notice' + (kind === 'error' ? ' error' : '');
    n.innerHTML = html || '';
  }

  /* ------------------------------------------------------------ data loading */

  function problemList(problems) {
    return problems.length ? '<ul>' + problems.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '';
  }


  // longest stretch without a single sale, often a month whose file was not added
  function longestGap(ds) {
    const days = Array.from(new Set(ds.records.map(function (r) { return r.d; }))).sort(function (a, b) { return a - b; });
    let gap = null;
    for (let i = 1; i < days.length; i++) {
      if (days[i] - days[i - 1] > 7 && (!gap || days[i] - days[i - 1] > gap[1] - gap[0] + 2)) gap = [days[i - 1] + 1, days[i] - 1];
    }
    return gap;
  }

  function rowsAndRange(ds) {
    return ds.records.length.toLocaleString() + ' rows, ' + C.fmtDay(ds.minDay, true) + ' to ' + C.fmtDay(ds.maxDay, true) + ', ' + ds.products.length + ' products.';
  }

  function loadSample() {
    const ds = F.buildDataset(F.parseCSV(window.SampleData.generate()));
    state.files = [];
    show(ds);
    notice('info', '<strong>Sample data.</strong> ' + rowsAndRange(ds) + ' Upload your own files to replace it.');
  }

  /** items: [{name, text}] or [{name, error}]. With add, they join the files already loaded. */
  function loadItems(items, add) {
    const kept = add ? state.files.slice() : [];
    const problems = [];
    items.forEach(function (it) {
      if (it.error) { problems.push(it.name + ': ' + it.error); return; }
      if (kept.some(function (k) { return k.text === it.text; })) { problems.push(it.name + ': same content as another file, so it is counted once.'); return; }
      try {
        kept.push({ name: it.name, text: it.text, ds: F.buildDataset(F.parseCSV(it.text)) });
      } catch (e) {
        problems.push(it.name + ': ' + e.message);
      }
    });
    let ds;
    try {
      if (!kept.length) throw new Error('');
      ds = F.mergeDatasets(kept.map(function (k) { return k.ds; }));
    } catch (e) {
      notice('error', '<strong>Could not load ' + esc(items.length > 1 ? 'these files' : items[0].name) + '.</strong> ' + esc(e.message) + problemList(problems));
      $('notice').scrollIntoView({ block: 'center' });
      return false;
    }
    state.files = kept;
    show(ds);

    const gap = longestGap(ds);
    let html = '<strong>' + (kept.length > 1 ? kept.length + ' files loaded.' : esc(kept[0].name) + ' loaded.') + '</strong> ' + rowsAndRange(ds);
    if (ds.nDays < 21) html += ' <strong>Only ' + ds.nDays + ' days of history,</strong> so the forecast is a rough average. Add more days for a better one.';
    if (kept.some(function (k) { return k.ds.guessed && k.ds.guessed.length; })) html += ' Some columns were recognised from their values, not their names, so please check "Files and columns used".';
    if (ds.skipped) html += ' ' + ds.skipped + ' rows skipped because the date or sales value could not be read.';
    if (!ds.hasProduct && kept.some(function (k) { return k.ds.hasProduct; })) html += ' Product rankings are hidden because some files have no product column.';
    if (gap) html += ' No sales found from ' + C.fmtDay(gap[0], true) + ' to ' + C.fmtDay(gap[1], true) + '. If a file is missing, add it.';
    if (problems.length) html += ' <strong>Not included:</strong>' + problemList(problems);
    html += '<details><summary>Files and columns used</summary><ul>' + kept.map(function (k) {
      const used = [];
      ['date', 'product', 'category', 'store', 'quantity', 'revenue', 'price'].forEach(function (key) {
        if (k.ds.mapping[key] >= 0) used.push(k.ds.headers[k.ds.mapping[key]]);
      });
      return '<li><b>' + esc(k.name) + '</b>: ' + k.ds.records.length.toLocaleString() + ' rows (' + esc(used.join(', ')) + ')</li>';
    }).join('') + '</ul></details><button class="btn small" type="button" data-add>Add more files</button>';
    notice(problems.length ? 'error' : 'info', html);
    if (problems.length) $('notice').scrollIntoView({ block: 'center' });
    else window.scrollTo(0, 0);
    return true;
  }

  function show(ds) {
    state.ds = ds;
    state.category = '';
    state.store = '';
    state.query = '';
    state.showAll = false;
    if (ds.nDays < 56 && !feed) { state.gran = 'daily'; setPressed('granSeg', 'daily'); }
    $('search').value = '';
    if (!ds.hasRevenue) state.metric = 'units';
    else if (!ds.hasUnits) state.metric = 'revenue';
    Array.prototype.forEach.call($('measureSeg').querySelectorAll('button'), function (b) {
      b.disabled = (b.getAttribute('data-v') === 'units' && !ds.hasUnits) || (b.getAttribute('data-v') === 'revenue' && !ds.hasRevenue);
    });
    setPressed('measureSeg', state.metric);
    fillSelect('category', 'catField', ds.categories, 'All categories');
    fillSelect('store', 'storeField', ds.stores, 'All stores');
    if (feed) { // same view as the page that asked
      Object.assign(state, feed.view);
      $('category').value = state.category;
      $('store').value = state.store;
      setPressed('measureSeg', state.metric); setPressed('horizonSeg', state.H); setPressed('granSeg', state.gran); setPressed('histSeg', state.hist);
    }
    render();
  }

  function fillSelect(id, fieldId, values, allLabel) {
    const sel = $(id);
    $(fieldId).hidden = values.length < 2;
    sel.innerHTML = '<option value="">' + allLabel + '</option>' + values.slice().sort().map(function (v) {
      return '<option value="' + esc(v) + '">' + esc(v) + '</option>';
    }).join('');
  }

  /** Bytes to text: UTF-16 and UTF-8 with or without BOM, else Windows-1252 (Excel's "CSV" on Windows). */
  function decode(buf) {
    const b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (e) { return new TextDecoder('windows-1252').decode(b); }
  }

  // an .xls saved by "export" is often an HTML table: take the biggest one
  function htmlTable(text) {
    const tables = Array.from(new DOMParser().parseFromString(text, 'text/html').querySelectorAll('table'));
    tables.sort(function (x, y) { return y.rows.length - x.rows.length; });
    if (!tables.length) return null;
    return Array.from(tables[0].rows).map(function (r) {
      return Array.from(r.cells).map(function (c) { return '"' + c.textContent.trim().replace(/"/g, '""') + '"'; }).join(',');
    }).join('\n');
  }

  function readOne(f) {
    const fail = function (m) { return { name: f.name, error: m }; };
    const ext = (/\.([a-z0-9]+)$/i.exec(f.name) || [, ''])[1].toLowerCase();
    if (/^(pdf|docx?|pptx?|png|jpe?g|gif|webp|heic|zip|rar|7z|mp4|mov)$/.test(ext)) return Promise.resolve(fail('This is a ' + ext.toUpperCase() + ' file. Upload the sales sheet itself, as CSV or Excel (.xlsx).'));
    return f.arrayBuffer().then(function (buf) {
      const b = new Uint8Array(buf);
      if (!b.length) return fail('The file is empty.');
      const zip = b[0] === 0x50 && b[1] === 0x4b;
      const ole = b[0] === 0xd0 && b[1] === 0xcf;
      if (ole) return fail('This is an old Excel file (.xls). In Excel use Save As and choose .xlsx or CSV, then upload again.');
      if (zip) return window.Xlsx.toCSV(buf).then(function (t) { return { name: f.name, text: t }; }, function (e) { return fail(e.message || 'Could not be opened.'); });
      let text = decode(buf);
      if (/<table[\s>]/i.test(text.slice(0, 5000)) || /<html[\s>]/i.test(text.slice(0, 500))) text = htmlTable(text) || '';
      if (text.indexOf('\u0000') >= 0 || !text.trim()) return fail('This file does not look like a sales sheet. Upload a CSV or Excel (.xlsx) file.');
      return { name: f.name, text: text };
    }, function () { return fail('Could not be opened.'); });
  }

  function readFiles(list, add) {
    const files = Array.from(list || []);
    if (!files.length) return;
    window.UI.busy(files.length > 1 ? 'Reading ' + files.length + ' files' : 'Reading ' + files[0].name);
    Promise.all(files.map(readOne)).then(function (items) {
      setTimeout(function () { // let the loader paint before the heavy work
        let ok = false;
        try { ok = loadItems(items, add); } finally { window.UI.done(); }
        if (ok) window.Scene.replay();
      }, 300);
    });
  }

  /* ----------------------------------------------------------------- render */

  function render() {
    const ds = state.ds;
    if (!ds) return;
    const filt = { category: state.category || undefined, store: state.store || undefined };
    const recs = F.filterRecords(ds, filt);
    const y = F.dailySeries(recs, state.metric, ds.minDay, ds.maxDay);
    if (!recs.length || sum(y) === 0) {
      $('headline').textContent = 'No sales for this selection';
      $('subline').textContent = 'Choose a different category, store or measure.';
      last = null; // nothing to download for this selection
      return;
    }
    const fc = F.forecastSeries(y, ds.minDay, state.H);
    const n = y.length;
    const H = state.H;
    const tbl = ds.hasProduct && ds.products.length > 1 ? F.productTable(ds, H, fc.model, state.metric, filt) : null;
    applyUplift(fc, tbl);
    last = { y: y, fc: fc, tbl: tbl, filt: filt };
    const un = $('upliftNote');
    un.hidden = !state.uplift;
    un.innerHTML = state.uplift ? 'The forecast, totals and stock below include <b>' + (state.uplift > 0 ? '+' : '-') + Math.abs(state.uplift) + '%</b>, your what-if. The model did not predict this change.' : '';

    // Headline
    const hh = Math.min(H, n);
    const lastSum = sum(y.slice(n - hh));
    const nextSum = sum(fc.forecast);
    const range = totalRange(fc, nextSum, fc.backtest && fc.backtest.wapeWeekly);
    const chg = lastSum > 0 && !fc.short ? nextSum / lastSum - 1 : null; // a 30-day total against 3 days of history means nothing
    $('headline').textContent = 'Next ' + H + ' days: ' + short(nextSum) + ' expected';
    let sub = '';
    if (chg != null) {
      sub += Math.abs(chg) < 0.01 ? 'About the same as the last ' + hh + ' days (' + short(lastSum) + '). '
        : 'That is ' + pct(chg) + (chg > 0 ? ' more' : ' less') + ' than the last ' + hh + ' days (' + short(lastSum) + '). ';
    }
    sub += 'Likely range ' + short(range.lo) + ' to ' + short(range.hi) + '.';
    $('subline').textContent = sub;

    drawHero(nextSum, chg, fc, tbl);
    drawMain(y, fc, ds);
    drawNote(fc, ds);
    drawForecastTable(fc);
    drawInsights(y, ds, fc, tbl);
    drawMonths(y, ds);
    drawWeekdays(y, ds);
    drawProducts(tbl);
    drawCategories(recs, ds);
    drawBacktest(fc);
    drawHeat(y, ds);
    drawCompare(y, ds, fc);
    drawMovers(tbl);
    drawProductTable(tbl);
    window.Scene.set({ y: y, minDay: ds.minDay, forecast: fc.forecast, date: fullDate, value: exact });
    window.UI.reveal();
  }

  // Your what-if: every forecast number is multiplied. Last-period numbers stay real.
  function applyUplift(fc, tbl) {
    const k = 1 + state.uplift / 100;
    if (tbl) tbl.rows.forEach(function (r) { ['revenue', 'units'].forEach(function (m) { if (r[m]) r[m].base = r[m].next; }); });
    if (k === 1) return;
    ['forecast', 'lo', 'hi'].forEach(function (key) { fc[key] = fc[key].map(function (v) { return v * k; }); });
    if (!tbl) return;
    tbl.rows.forEach(function (r) {
      ['revenue', 'units'].forEach(function (m) {
        const v = r[m];
        if (!v) return;
        v.next *= k;
        v.safety *= k;
        v.change = v.last > 0 ? v.next / v.last - 1 : null;
      });
      if (r.units) r.suggestedStock = Math.ceil(r.units.next + r.units.safety);
      const c = r[tbl.measure].change;
      r.trend = c == null ? 'New' : c >= 0.1 ? 'Rising' : c <= -0.1 ? 'Falling' : 'Steady';
    });
  }

  /* ------------------------------------------------------------------ hero */

  function drawHero(nextSum, chg, fc, tbl) {
    // same text as before for screen readers and the PNG title; the number is styled big
    $('headline').innerHTML = '<span>Expected sales, next ' + state.H + ' days </span><strong></strong>';
    $('headline').querySelector('strong').textContent = short(nextSum);
    const hh = Math.min(state.H, last.y.length);
    $('kPastL').lastChild.textContent = 'Last ' + hh + ' days';
    $('kNextL').lastChild.textContent = 'Next ' + state.H + ' days';
    $('kPast').textContent = short(sum(last.y.slice(-hh)));
    $('kNext').textContent = short(nextSum);
    const ch = $('kChange');
    ch.textContent = chg == null ? '–' : (chg >= 0 ? '▲ ' : '▼ ') + pct(chg, 1);
    ch.className = chg != null && chg >= 0 ? 'up' : '';
    const w = fc.backtest && fc.backtest.wapeWeekly;
    $('kErr').textContent = w == null ? '–' : pct(w, 1);
    $('kTop').textContent = tbl && tbl.rows.length ? tbl.rows[0].name : '–';
  }

  function totalRange(fc, total, wapeW) {
    let v = 0;
    for (let i = 0; i < fc.forecast.length; i++) { const s = (fc.hi[i] - fc.forecast[i]) / Z80; v += s * s; }
    let half = Z80 * Math.sqrt(v);
    if (wapeW != null) half = Math.max(half, 1.5 * wapeW * total);
    return { lo: Math.max(0, total - half), hi: total + half };
  }

  /* ------------------------------------------------------------- main chart */

  function forecastWeeks(fc) {
    const wapeW = fc.backtest && fc.backtest.wapeWeekly;
    const out = [];
    let cur = null;
    for (let i = 0; i < fc.forecast.length; i++) {
      const d = fc.startDay + i;
      const mon = d - ((F.dow(d) + 6) % 7);
      if (!cur || cur.start !== mon) { cur = { start: mon, value: 0, v: 0, days: 0 }; out.push(cur); }
      const s = (fc.hi[i] - fc.forecast[i]) / Z80;
      cur.value += fc.forecast[i];
      cur.v += s * s;
      cur.days++;
    }
    return out.filter(function (w) { return w.days === 7; }).map(function (w) {
      let half = Z80 * Math.sqrt(w.v);
      if (wapeW != null) half = Math.max(half, 1.5 * wapeW * w.value);
      return { start: w.start, value: w.value, lo: Math.max(0, w.value - half), hi: w.value + half };
    });
  }

  function drawMain(y, fc, ds) {
    const T = C.theme();
    const n = y.length;
    const from = state.hist ? Math.max(0, n - state.hist) : 0;
    let series, band;
    if (state.gran === 'daily') {
      const ax = [], ay = [], fx = [];
      for (let i = from; i < n; i++) { ax.push(ds.minDay + i); ay.push(y[i]); }
      for (let i = 0; i < fc.forecast.length; i++) fx.push(fc.startDay + i);
      series = [
        { name: 'Actual', color: T.actual, x: ax, y: ay },
        { name: 'Forecast', color: T.forecast, dash: '6 4', x: fx, y: fc.forecast },
      ];
      band = { x: fx, lo: fc.lo, hi: fc.hi, color: T.forecast };
    } else {
      const wa = F.weeklyTotals(y.slice(from), ds.minDay + from).filter(function (w) { return w.days === 7; });
      const wf = forecastWeeks(fc);
      series = [
        { name: 'Actual', color: T.actual, x: wa.map(function (w) { return w.start; }), y: wa.map(function (w) { return w.value; }) },
        { name: 'Forecast', color: T.forecast, dash: '6 4', x: wf.map(function (w) { return w.start; }), y: wf.map(function (w) { return w.value; }) },
      ];
      band = { x: wf.map(function (w) { return w.start; }), lo: wf.map(function (w) { return w.lo; }), hi: wf.map(function (w) { return w.hi; }), color: T.forecast };
    }
    $('mainChart').setAttribute('data-title', $('headline').textContent);
    C.line($('mainChart'), {
      series: series, band: band, divider: fc.startDay, height: window.innerWidth < 600 ? 280 : 360,
      label: 'Sales history and forecast. ' + $('headline').textContent + '. ' + $('subline').textContent,
      yFmt: axis, valFmt: exact,
      xLabel: function (x) {
        const base = state.gran === 'daily' ? fullDate(x) : 'Week of ' + C.fmtDay(x, true);
        return base + (x >= fc.startDay ? ' (forecast)' : '');
      },
    });
  }

  function drawNote(fc, ds) {
    const bt = fc.backtest;
    let t = 'Method: ' + fc.modelName + ', learned from ' + fc.trainDays + ' days of history.';
    if (bt) {
      t += ' To test it, we hid the last ' + bt.days + ' days and predicted them: the typical error was ' + pct(bt.wapeDaily, 1) + ' per day' +
        (bt.wapeWeekly != null ? ' and ' + pct(bt.wapeWeekly, 1) + ' per week' : '') + '.';
    }
    if (!fc.available.yoy) t += ' With 14 months or more of history, the forecast can also learn festival and seasonal peaks.';
    if (state.gran === 'weekly') t += ' Weekly view shows full Monday to Sunday weeks only.';
    $('modelNote').textContent = t;
  }

  function drawForecastTable(fc) {
    const weeks = forecastWeeks(fc);
    let h = '<table><thead><tr><th>Week starting</th><th class="num">Forecast</th><th class="num">Low</th><th class="num">High</th></tr></thead><tbody>';
    weeks.forEach(function (w) {
      h += '<tr><td>' + C.fmtDay(w.start, true) + '</td><td class="num">' + exact(w.value) + '</td><td class="num">' + exact(w.lo) + '</td><td class="num">' + exact(w.hi) + '</td></tr>';
    });
    $('forecastTable').innerHTML = h + '</tbody></table>';
  }

  /* --------------------------------------------------------------- insights */

  function drawInsights(y, ds, fc, tbl) {
    const out = [];
    const n = y.length;
    const prof = F.weekdayProfile(y, ds.minDay);
    const avg = mean(prof);
    if (avg > 0) {
      let b = 0, w = 0;
      prof.forEach(function (v, i) { if (v > prof[b]) b = i; if (v < prof[w]) w = i; });
      out.push(F.WEEKDAYS[b] + ' is the strongest day, selling ' + pct(prof[b] / avg - 1) + ' above the daily average. ' + F.WEEKDAYS[w] + ' is the slowest, ' + pct(1 - prof[w] / avg) + ' below.');
    }
    const months = F.groupMonths(y, ds.minDay).filter(function (m) { return m.full; });
    if (months.length >= 3) {
      let b = months[0];
      months.forEach(function (m) { if (m.value > b.value) b = m; });
      out.push(monthName(b) + ' was the strongest full month at ' + short(b.value) + '.');
    }
    if (n >= 364 + 90) {
      const a = sum(y.slice(n - 90));
      const p = sum(y.slice(n - 90 - 364, n - 364));
      if (p > 0) out.push('The last 90 days are ' + pct(a / p - 1) + (a >= p ? ' higher' : ' lower') + ' than the same 90 days a year ago.');
    } else if (n >= 180) {
      const a = sum(y.slice(n - 90));
      const p = sum(y.slice(n - 180, n - 90));
      if (p > 0) out.push('The last 90 days are ' + pct(a / p - 1) + (a >= p ? ' higher' : ' lower') + ' than the 90 days before them.');
    }
    if (tbl && tbl.rows.length >= 3) {
      const m = tbl.measure;
      const top = tbl.rows.slice(0, 3);
      const tot = sum(tbl.rows.map(function (r) { return r[m].next; }));
      if (tot > 0) out.push(top[0].name + ', ' + top[1].name + ' and ' + top[2].name + ' should bring in ' + pct(sum(top.map(function (r) { return r[m].next; })) / tot) + ' of the next ' + state.H + ' days of ' + unitWord() + '.');
      let riser = null;
      tbl.rows.forEach(function (r) {
        const v = r[m];
        if (v.change != null && v.last > 0 && r.demand !== 'Low' && (!riser || v.change > riser[m].change)) riser = r;
      });
      if (riser && riser[m].change >= 0.1) out.push(riser.name + ' is climbing fastest: its forecast is ' + pct(riser[m].change) + ' above its last ' + state.H + ' days.');
    }
    let bi = 0;
    fc.forecast.forEach(function (v, i) { if (v > fc.forecast[bi]) bi = i; });
    out.push('The busiest day ahead should be ' + fullDate(fc.startDay + bi) + ', at around ' + short(fc.forecast[bi]) + '.');
    $('insights').innerHTML = out.slice(0, 6).map(function (t) { return '<li class="reveal">' + esc(t) + '</li>'; }).join('');
    Array.prototype.forEach.call($('insights').children, function (li, i) { li.style.setProperty('--d', (i % 3) * 110 + 'ms'); });
  }

  /* ----------------------------------------------------------- small charts */

  function drawMonths(y, ds) {
    const months = F.groupMonths(y, ds.minDay);
    const items = months.map(function (m) {
      return { label: m.label, tipLabel: monthName(m), value: m.value, faded: !m.full, note: m.full ? '' : 'Month still in progress (' + m.days + ' days)' };
    });
    const full = months.filter(function (m) { return m.full; });
    let best = full.length ? full[0] : months[0];
    full.forEach(function (m) { if (m.value > best.value) best = m; });
    $('monthTitle').textContent = (isRev() ? 'Revenue' : 'Units sold') + ' by month';
    $('monthNote').textContent = monthName(best) + ' was the peak at ' + short(best.value) + '.' + (months.some(function (m) { return !m.full; }) ? ' Lighter bars are months that are not complete.' : '');
    C.vbars($('monthChart'), { items: items, yFmt: axis, valFmt: exact, name: isRev() ? 'Revenue' : 'Units', height: 250, label: 'Bar chart of ' + unitWord() + ' by month' });
  }

  function drawWeekdays(y, ds) {
    const prof = F.weekdayProfile(y, ds.minDay);
    const order = [1, 2, 3, 4, 5, 6, 0];
    const items = order.map(function (d) { return { label: F.WEEKDAYS[d].slice(0, 3), tipLabel: F.WEEKDAYS[d], value: prof[d] }; });
    let b = items[0], w = items[0];
    items.forEach(function (i) { if (i.value > b.value) b = i; if (i.value < w.value) w = i; });
    $('dowTitle').textContent = 'Average ' + unitWord() + ' by weekday';
    $('dowNote').textContent = b.tipLabel + ' is the busiest day (' + short(b.value) + ' on average) and ' + w.tipLabel + ' the slowest (' + short(w.value) + ').';
    C.vbars($('dowChart'), { items: items, yFmt: axis, valFmt: exact, name: 'Daily average', height: 250, label: 'Bar chart of average ' + unitWord() + ' by weekday' });
  }

  function drawProducts(tbl) {
    $('prodPanel').hidden = !tbl;
    if (!tbl) return;
    const m = tbl.measure;
    const rows = tbl.rows.slice().sort(function (a, b) { return b[m].total - a[m].total; }).slice(0, 10);
    $('prodTitle').textContent = 'Top ' + rows.length + ' products by ' + (m === 'revenue' ? 'revenue' : 'units sold');
    $('prodNote').textContent = 'Total over the full history in the file.';
    C.hbars($('prodChart'), {
      items: rows.map(function (r) { return { label: r.name, value: r[m].total, sub: r.category }; }),
      yFmt: axis, valFmt: exact, name: m === 'revenue' ? 'Revenue' : 'Units', label: 'Bar chart of top products',
    });
  }

  function drawCategories(recs, ds) {
    const show = ds.categories.length > 1 && !state.category;
    $('catPanel').hidden = !show;
    if (!show) return;
    const totals = {};
    recs.forEach(function (r) { if (r.c) totals[r.c] = (totals[r.c] || 0) + (isRev() ? r.r : r.q); });
    const rows = Object.keys(totals).map(function (k) { return { label: k, value: totals[k] }; }).sort(function (a, b) { return b.value - a.value; });
    const tot = sum(rows.map(function (r) { return r.value; }));
    $('catTitle').textContent = (isRev() ? 'Revenue' : 'Units sold') + ' by category';
    $('catNote').textContent = rows[0].label + ' leads with ' + pct(rows[0].value / tot) + ' of the total.';
    rows.forEach(function (r) { r.sub = pct(r.value / tot) + ' of total'; });
    C.hbars($('catChart'), { items: rows.slice(0, 10), yFmt: axis, valFmt: exact, name: isRev() ? 'Revenue' : 'Units', label: 'Bar chart by category' });
  }

  function drawBacktest(fc) {
    const bt = fc.backtest;
    $('btPanel').hidden = !bt;
    if (!bt) return;
    const T = C.theme();
    const x = [];
    for (let i = 0; i < bt.days; i++) x.push(bt.startDay + i);
    let t = 'We hid the last ' + bt.days + ' days, predicted them from the earlier history, then compared. Typical error: ' + pct(bt.wapeDaily, 1) + ' per day' +
      (bt.wapeWeekly != null ? ', ' + pct(bt.wapeWeekly, 1) + ' per week' : '') + ' (lower is better).';
    const names = { hw: 'Holt-Winters', yoy: 'Last year pattern', blend: 'Blend' };
    const tried = Object.keys(bt.candidates).map(function (k) { return names[k] + ' ' + pct(bt.candidates[k], 1); });
    if (tried.length > 1) t += ' Daily error by method: ' + tried.join(', ') + '. The most accurate one is used.';
    $('btNote').textContent = t;
    $('btChart').setAttribute('data-title', 'Forecast accuracy test');
    C.line($('btChart'), {
      series: [
        { name: 'Actual', color: T.actual, x: x, y: bt.actual },
        { name: 'Predicted', color: T.forecast, dash: '6 4', x: x, y: bt.predicted },
      ],
      height: 260, yFmt: axis, valFmt: exact, label: 'Line chart comparing actual and predicted sales for the last ' + bt.days + ' days',
      xLabel: function (d) { return fullDate(d); },
    });
  }

  function drawHeat(y, ds) {
    let idx = 0;
    const spans = F.groupMonths(y, ds.minDay).map(function (m) { const s = idx; idx += m.days; return { m: m, s: s, e: idx }; }).slice(-12);
    $('heatPanel').hidden = spans.length < 2;
    if (spans.length < 2) return;
    const order = [1, 2, 3, 4, 5, 6, 0];
    const values = order.map(function (d) {
      return spans.map(function (sp) {
        let t = 0, c = 0;
        for (let i = sp.s; i < sp.e; i++) if (F.dow(ds.minDay + i) === d) { t += y[i]; c++; }
        return c ? t / c : null;
      });
    });
    let best = [0, 0];
    values.forEach(function (r, i) { r.forEach(function (v, j) { if (v != null && v > values[best[0]][best[1]]) best = [i, j]; }); });
    $('heatTitle').textContent = 'Busiest days by month';
    $('heatNote').textContent = 'Average ' + unitWord() + ' per day, for each weekday in each month. Darker is higher. The strongest was ' + F.WEEKDAYS[order[best[0]]] + 's in ' + monthName(spans[best[1]].m) + ' (' + short(values[best[0]][best[1]]) + ' a day).';
    C.heat($('heatChart'), {
      rows: order.map(function (d) { return F.WEEKDAYS[d].slice(0, 3); }),
      cols: spans.map(function (sp) { return sp.m.label; }),
      tips: spans.map(function (sp) { return monthName(sp.m); }),
      values: values, valFmt: exact, name: 'Average per day', label: 'Heat map of average ' + unitWord() + ' by weekday and month',
    });
  }

  function rel(a, b) { return b > 0 ? pct(a / b - 1) + (a >= b ? ' higher' : ' lower') : ''; }

  function drawCompare(y, ds, fc) {
    const n = y.length, H = state.H;
    const win = function (a, b) { return sum(y.slice(a, b)); };
    const now = win(n - H, n);
    const next = sum(fc.forecast);
    const rows = [];
    const day = function (i) { return C.fmtDay(ds.minDay + i, true); };
    if (n >= 364 + H) { const p = win(n - 364 - H, n - 364); rows.push(['Same ' + H + ' days a year ago', day(n - 364 - H) + ' to ' + day(n - 365), p, rel(now, p) && 'Latest is ' + rel(now, p)]); }
    if (n >= 2 * H) { const p = win(n - 2 * H, n - H); rows.push(['Previous ' + H + ' days', day(n - 2 * H) + ' to ' + day(n - H - 1), p, rel(now, p) && 'Latest is ' + rel(now, p)]); }
    rows.push(['Last ' + H + ' days', day(n - H) + ' to ' + day(n - 1), now, 'Latest period']);
    rows.push(['Next ' + H + ' days (forecast)', C.fmtDay(fc.startDay, true) + ' to ' + C.fmtDay(fc.startDay + H - 1, true), next, rel(next, now) && rel(next, now) + ' than the latest']);
    $('cmpTitle').textContent = 'Compare periods';
    $('cmpNote').textContent = 'The same length of time, side by side. Change the forecast length above to compare 30, 60 or 90 days.';
    let h = '<table><thead><tr><th>Period</th><th class="num">' + (isRev() ? 'Revenue' : 'Units') + ' and comparison</th></tr></thead><tbody>';
    rows.forEach(function (r) { h += '<tr><td class="name">' + esc(r[0]) + '<small>' + esc(r[1]) + '</small></td><td class="num">' + exact(r[2]) + '<small>' + esc(r[3]) + '</small></td></tr>'; });
    $('cmpTable').innerHTML = h + '</tbody></table>';
    last.compare = { head: ['Period', 'Dates', isRev() ? 'Revenue' : 'Units', '', 'Compared with the latest'], widths: [0.27, 0.3, 0.16, 0.03, 0.24], left: [0, 1, 4], rows: rows.map(function (r) { return [r[0], r[1], exact(r[2]), '', r[3]]; }) };

    // store against store
    const box = $('storeTable');
    box.innerHTML = '';
    if (ds.stores.length < 2 || state.store || n < 2 * H) return;
    const list = ds.stores.map(function (s) {
      const ys = F.dailySeries(F.filterRecords(ds, { category: state.category || undefined, store: s }), state.metric, ds.minDay, ds.maxDay);
      return { name: s, a: sum(ys.slice(n - H)), b: sum(ys.slice(n - 2 * H, n - H)) };
    }).sort(function (p, q) { return q.a - p.a; }).slice(0, 15);
    let t = '<table><thead><tr><th>Store</th><th class="num">Last ' + H + ' days</th><th class="num">Previous ' + H + ' days</th><th class="num">Change</th></tr></thead><tbody>';
    list.forEach(function (s) { t += '<tr><td class="name">' + esc(s.name) + '</td><td class="num">' + exact(s.a) + '</td><td class="num">' + exact(s.b) + '</td><td class="num">' + (s.b > 0 ? (s.a >= s.b ? '▲ ' : '▼ ') + pct(s.a / s.b - 1) : '–') + '</td></tr>'; });
    box.innerHTML = t + '</tbody></table>';
  }

  // who is rising, falling or has stopped selling (not affected by the what-if)
  function drawMovers(tbl) {
    const box = $('movers');
    box.innerHTML = '';
    if (!tbl) return;
    const m = tbl.measure;
    const rise = function (r) { return r[m].last > 0 ? (r[m].base == null ? r[m].next : r[m].base) / r[m].last - 1 : null; };
    const list = function (title, rows, fmt) {
      return '<div><h3>' + title + '</h3>' + (rows.length ? '<ol>' + rows.slice(0, 5).map(function (r) { return '<li><span title="' + esc(r.name) + '">' + esc(r.name) + '</span><span>' + fmt(r) + '</span></li>'; }).join('') + '</ol>' : '<p class="none">None right now.</p>') + '</div>';
    };
    const up = tbl.rows.filter(function (r) { const c = rise(r); return c != null && c >= 0.1; }).sort(function (a, b) { return rise(b) - rise(a); });
    const down = tbl.rows.filter(function (r) { const c = rise(r); return c != null && c <= -0.1; }).sort(function (a, b) { return rise(a) - rise(b); });
    const gone = tbl.rows.filter(function (r) { return r[m].last === 0 && r[m].total > 0; }).sort(function (a, b) { return b[m].total - a[m].total; });
    box.innerHTML = list('Rising fast', up, function (r) { return '▲ ' + pct(rise(r)); }) + list('Falling', down, function (r) { return '▼ ' + pct(rise(r)); }) + list('Not sold in ' + state.H + ' days', gone, function (r) { return 'earlier ' + cell(r[m].total); });
  }

  /* ---------------------------------------------------------- product table */

  // Stock in hand typed by the user: days it lasts and how much to order
  function stockInfo(r) {
    const have = state.stock[r.name];
    if (have == null || have === '' || !r.units) return null;
    const perDay = r.units.next / state.H;
    return { have: +have, days: perDay > 0 ? +have / perDay : Infinity, order: Math.max(0, (r.suggestedStock || 0) - have) };
  }
  function stockCells(r) {
    const s = stockInfo(r);
    const fmt = function (v) { return Math.round(v).toLocaleString(state.cur === '₹' ? 'en-IN' : 'en-US'); };
    return {
      days: s ? (s.days > 365 ? '365+' : s.days < 10 ? (Math.round(s.days * 10) / 10) : Math.round(s.days)) : '–',
      low: !!s && s.days < 7,
      order: s ? (s.order > 0 ? fmt(s.order) : 'Enough') : '–',
      go: !!s && s.order > 0,
    };
  }

  function demandOrder(d) { return d === 'High' ? 0 : d === 'Medium' ? 1 : 2; }

  function drawProductTable(tbl) {
    $('productsSection').hidden = !tbl;
    if (!tbl) return;
    const m = tbl.measure;
    const H = state.H;
    const hasCat = state.ds.categories.length > 0;
    const hasStock = state.ds.hasUnits;
    $('prodLede').textContent = 'Ranked by expected ' + unitWord() + ' over the next ' + H + ' days. High demand means the top fifth of products.' +
      (hasStock ? ' Suggested stock is expected units plus a buffer, so you run short about 1 time in 20. Type what you have in stock to see how many days it lasts and what to order. It is saved in this browser.' : '') +
      (feed && tbl.rows.length > 60 ? ' Showing the top 60 of ' + tbl.rows.length + ' products. The full list is in the Excel and CSV downloads.' : '');
    const val = {
      rank: function (r) { return r.rank; },
      name: function (r) { return r.name.toLowerCase(); },
      category: function (r) { return (r.category || '').toLowerCase(); },
      last: function (r) { return r[m].last; },
      next: function (r) { return r[m].next; },
      change: function (r) { return r[m].change == null ? -Infinity : r[m].change; },
      demand: function (r) { return demandOrder(r.demand); },
      stock: function (r) { return r.suggestedStock || 0; },
      have: function (r) { const s = stockInfo(r); return s ? s.have : -1; },
      days: function (r) { const s = stockInfo(r); return s ? s.days : Infinity; },
      order: function (r) { const s = stockInfo(r); return s ? s.order : -1; },
    };
    let rows = tbl.rows.slice();
    const q = state.query.trim().toLowerCase();
    if (q) rows = rows.filter(function (r) { return r.name.toLowerCase().indexOf(q) >= 0 || (r.category || '').toLowerCase().indexOf(q) >= 0; });
    const k = state.sort.key;
    rows.sort(function (a, b) {
      const x = val[k](a), y = val[k](b);
      return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir * (k === 'demand' ? -1 : 1);
    });
    const LIMIT = feed ? 60 : 12;
    const shown = state.showAll || q || feed ? rows.slice(0, feed ? LIMIT : rows.length) : rows.slice(0, LIMIT);

    const cols = [
      { k: 'rank', t: '#', num: true },
      { k: 'name', t: 'Product' },
    ];
    if (hasCat) cols.push({ k: 'category', t: 'Category' });
    cols.push({ k: 'last', t: 'Last ' + H + ' days', num: true }, { k: 'next', t: 'Next ' + H + ' days', num: true }, { k: 'change', t: 'Change', num: true }, { k: 'demand', t: 'Demand' });
    if (hasStock) cols.push({ k: 'stock', t: 'Suggested stock', num: true }, { k: 'have', t: 'In stock now', num: true }, { k: 'days', t: 'Days left', num: true }, { k: 'order', t: 'Order now', num: true });

    let h = '<table><thead><tr>';
    cols.forEach(function (c) {
      const active = state.sort.key === c.k;
      h += '<th class="' + (c.num ? 'num' : '') + '" aria-sort="' + (active ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none') + '"><button type="button" data-sort="' + c.k + '">' + esc(c.t) + (active ? (state.sort.dir === 1 ? ' ▲' : ' ▼') : '') + '</button></th>';
    });
    h += '</tr></thead><tbody>';
    shown.forEach(function (r) {
      const v = r[m];
      const ch = v.change == null ? '–' : (v.change >= 0 ? '▲ ' : '▼ ') + pct(v.change);
      const sc = stockCells(r);
      h += '<tr data-name="' + esc(r.name) + '"><td class="num">' + r.rank + '</td><td class="name">' + esc(r.name) + '</td>' +
        (hasCat ? '<td>' + esc(r.category) + '</td>' : '') +
        '<td class="num">' + cell(v.last) + '</td><td class="num">' + cell(v.next) + '</td><td class="num">' + ch + '</td>' +
        '<td><span class="tag ' + r.demand.toLowerCase() + '"><i></i>' + r.demand + '</span></td>' +
        (hasStock ? '<td class="num">' + (r.suggestedStock || 0).toLocaleString(state.cur === '₹' ? 'en-IN' : 'en-US') + '</td>' +
          '<td class="num"><input class="stock-in" type="number" inputmode="numeric" min="0" step="1" data-stock="' + esc(r.name) + '" value="' + (state.stock[r.name] == null ? '' : esc(state.stock[r.name])) + '" aria-label="Stock in hand for ' + esc(r.name) + '"></td>' +
          '<td class="num days' + (sc.low ? ' low' : '') + '">' + sc.days + '</td><td class="num order' + (sc.go ? ' go' : '') + '">' + sc.order + '</td>' : '') + '</tr>';
    });
    if (!shown.length) h += '<tr><td colspan="' + cols.length + '">No products match your search.</td></tr>';
    $('productTable').innerHTML = h + '</tbody></table>';
    const more = $('moreBtn');
    more.hidden = q || rows.length <= LIMIT;
    more.textContent = state.showAll ? 'Show top ' + LIMIT + ' only' : 'Show all ' + rows.length + ' products';
  }

  /* -------------------------------------------------------------- downloads */

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/csv;charset=utf-8' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  function csvCell(v) { const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

  function downloadForecast() {
    if (!last) return;
    const fc = last.fc;
    let t = 'date,forecast_' + state.metric + ',low,high\n';
    fc.forecast.forEach(function (v, i) {
      t += F.dayToISO(fc.startDay + i) + ',' + v.toFixed(2) + ',' + fc.lo[i].toFixed(2) + ',' + fc.hi[i].toFixed(2) + '\n';
    });
    download('forecast_' + state.metric + '_' + state.H + 'days.csv', t);
  }

  function stockCsv(r) {
    const s = stockInfo(r);
    return s ? ',' + s.have + ',' + (isFinite(s.days) ? s.days.toFixed(1) : '') + ',' + s.order : ',,,';
  }

  function downloadXlsx() {
    const fc = last.fc;
    const d = reportData();
    const w = isRev() ? 'revenue' : 'units';
    const r2 = function (v) { return Math.round(v * 100) / 100; };
    const sheets = [
      { name: 'Summary', head: false, widths: [28, 60], rows: [[(state.shop.name || 'Stockcast') + ' sales forecast'], [d.date], [d.label, d.number], [d.sub], [d.filters], ['Data', d.source], [''], ['What your history says']].concat(d.insights.map(function (t) { return [t]; })) },
      { name: 'Forecast', widths: [14, 20, 14, 14], rows: [['Date', 'Forecast ' + w, 'Low', 'High']].concat(fc.forecast.map(function (v, i) { return [F.dayToISO(fc.startDay + i), r2(v), r2(fc.lo[i]), r2(fc.hi[i])]; })) },
      { name: 'Weeks', widths: [16, 18, 14, 14], rows: [['Week starting', 'Forecast ' + w, 'Low', 'High']].concat(forecastWeeks(fc).map(function (x) { return [C.fmtDay(x.start, true), r2(x.value), r2(x.lo), r2(x.hi)]; })) },
    ];
    if (last.tbl) {
      const m = last.tbl.measure, u = state.ds.hasUnits;
      const head = ['Rank', 'Product', 'Category', 'Last ' + state.H + ' days', 'Next ' + state.H + ' days', 'Change %', 'Demand', 'Trend'].concat(u ? ['Suggested stock', 'In stock now', 'Days left', 'Order now'] : []);
      const line = function (r) {
        const v = r[m], s = stockInfo(r);
        return [r.rank, r.name, r.category, r2(v.last), r2(v.next), v.change == null ? '' : Math.round(v.change * 1000) / 10, r.demand, r.trend].concat(u ? [r.suggestedStock || 0, s ? s.have : '', s && isFinite(s.days) ? Math.round(s.days * 10) / 10 : '', s ? s.order : ''] : []);
      };
      sheets.push({ name: 'Products', widths: [7, 34, 18, 16, 16, 11, 10, 10, 16, 14, 11, 12], rows: [head].concat(last.tbl.rows.map(line)) });
      const need = last.tbl.rows.filter(function (r) { const s = stockInfo(r); return s && s.order > 0; }).sort(function (a, b) { return stockInfo(b).order - stockInfo(a).order; });
      if (need.length) sheets.push({ name: 'Order list', widths: [34, 16, 14, 12, 12], rows: [['Product', 'Suggested stock', 'In stock now', 'Days left', 'Order now']].concat(need.map(function (r) { const s = stockInfo(r); return [r.name, r.suggestedStock || 0, s.have, isFinite(s.days) ? Math.round(s.days * 10) / 10 : '', s.order]; })) });
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(window.Xlsx.build(sheets), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = 'stockcast-forecast.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadProducts() {
    if (!last || !last.tbl) return;
    const m = last.tbl.measure;
    let t = 'rank,product,category,last_' + state.H + '_days,next_' + state.H + '_days,change_percent,demand,trend' + (state.ds.hasUnits ? ',suggested_stock_units,in_stock,days_left,order_quantity' : '') + '\n';
    last.tbl.rows.forEach(function (r) {
      const v = r[m];
      t += [r.rank, csvCell(r.name), csvCell(r.category), v.last.toFixed(2), v.next.toFixed(2), v.change == null ? '' : (v.change * 100).toFixed(1), r.demand, r.trend].join(',') +
        (state.ds.hasUnits ? ',' + (r.suggestedStock || 0) + stockCsv(r) : '') + '\n';
    });
    download('product_demand_' + state.H + 'days.csv', t);
  }

  function websitePdf() {
    window.UI.busy('Making your website PDF');
    const view = { metric: state.metric, H: state.H, category: state.category, store: state.store, cur: state.cur, gran: state.gran, hist: state.hist, uplift: state.uplift, sort: state.sort, query: '' };
    window.SitePDF.make({ files: state.files.map(function (f) { return { name: f.name, text: f.text }; }), view: view, shop: state.shop }, function (t) { window.UI.busy(t); })
      .then(function (blob) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'stockcast-website.pdf';
        document.body.appendChild(a);
        a.click();
        a.remove();
      })
      .catch(function (e) { notice('error', '<strong>Could not make the website PDF.</strong> ' + esc(e.message || 'Please try again.') + ' The Report (PDF) option still works.'); })
      .finally(window.UI.done);
  }

  function reportData() {
    const tbl = last.tbl;
    const stats = [
      [$('kPastL').textContent, $('kPast').textContent],
      [$('kNextL').textContent, $('kNext').textContent],
      ['Change', $('kChange').textContent],
      ['Weekly error', $('kErr').textContent],
      ['Highest demand', $('kTop').textContent],
    ];
    const filters = [isRev() ? 'Revenue' : 'Units sold', state.H + ' day forecast'];
    if (state.uplift) filters.push('What-if ' + (state.uplift > 0 ? '+' : '-') + Math.abs(state.uplift) + '% (your assumption)');
    if (state.ds.categories.length > 1) filters.push(state.category || 'All categories');
    if (state.ds.stores.length > 1) filters.push(state.store || 'All stores');
    const chart = function (id, title, note) { return { el: $(id), title: title || $(id.replace('Chart', 'Title')).textContent, note: $(note).textContent }; };
    const charts = [chart('mainChart', 'Sales forecast', 'modelNote'), chart('monthChart', '', 'monthNote'), chart('dowChart', '', 'dowNote')];
    if (!$('prodPanel').hidden) charts.push(chart('prodChart', '', 'prodNote'));
    if (!$('catPanel').hidden) charts.push(chart('catChart', '', 'catNote'));
    if (!$('heatPanel').hidden) charts.push(chart('heatChart', '', 'heatNote'));
    if (!$('btPanel').hidden) charts.push(chart('btChart', 'How accurate was the forecast?', 'btNote'));
    let products = null;
    if (tbl) {
      const m = tbl.measure;
      const units = state.ds.hasUnits;
      products = {
        head: ['#', 'Product', 'Last ' + state.H + ' days', 'Next ' + state.H + ' days', 'Change', 'Demand'].concat(units ? ['Stock', 'Have', 'Order'] : []),
        widths: units ? [0.05, 0.25, 0.13, 0.13, 0.1, 0.1, 0.08, 0.08, 0.08] : [0.05, 0.39, 0.17, 0.17, 0.11, 0.11],
        left: [1],
        rows: tbl.rows.map(function (r) {
          const v = r[m];
          const row = [String(r.rank), r.name, cell(v.last), cell(v.next), v.change == null ? '–' : (v.change >= 0 ? '+' : '-') + pct(v.change), r.demand];
          if (units) { const sc = stockCells(r), si = stockInfo(r); row.push((r.suggestedStock || 0).toLocaleString(state.cur === '₹' ? 'en-IN' : 'en-US'), si ? String(si.have) : '–', sc.order); }
          return row;
        }),
      };
    }
    return {
      date: fullDate(Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000)),
      label: 'Expected sales, next ' + state.H + ' days',
      number: short(sum(last.fc.forecast)),
      sub: $('subline').textContent,
      filters: filters.join('  ·  '),
      source: state.files.length ? state.files.map(function (f) { return f.name; }).join(', ') : 'Sample data',
      stats: stats,
      insights: Array.from($('insights').children, function (li) { return li.textContent; }),
      weeks: forecastWeeks(last.fc).map(function (w) { return [C.fmtDay(w.start, true), exact(w.value), exact(w.lo), exact(w.hi)]; }),
      charts: charts,
      compare: last.compare,
      shop: state.shop,
      products: products,
    };
  }

  function downloadAs(kind) {
    if (!last) { notice('error', '<strong>Nothing to download.</strong> This selection has no sales.'); $('notice').scrollIntoView({ block: 'center' }); return; }
    if (kind === 'forecast') { downloadForecast(); return; }
    if (kind === 'xlsx') { downloadXlsx(); return; }
    if (kind === 'site') { websitePdf(); return; }
    if (kind === 'products') {
      if (last.tbl) downloadProducts();
      else { notice('error', '<strong>No product list.</strong> The data has no product column.'); $('notice').scrollIntoView({ block: 'center' }); }
      return;
    }
    window.UI.busy(kind === 'png' ? 'Making your picture' : 'Making your PDF report');
    setTimeout(function () {
      (kind === 'share' ? window.Report.pdf(reportData(), true).then(share) : window.Report[kind](reportData())).catch(function (e) {
        notice('error', '<strong>Could not make the download.</strong> ' + esc(e.message || 'Please try again.'));
      }).finally(window.UI.done);
    }, 60);
  }

  // Share sheet (WhatsApp, email...). Browsers want a fresh tap for it, so if the report took too long, ask for one.
  let pendingShare = null;
  function share(blob) {
    pendingShare = new File([blob], 'stockcast-report.pdf', { type: 'application/pdf' });
    return sendShare(false);
  }
  function sendShare(fresh) {
    return navigator.share({ files: [pendingShare], title: (state.shop.name || 'Stockcast') + ' sales forecast' }).catch(function (e) {
      if (e && e.name === 'AbortError') return;
      if (fresh) throw e;
      notice('info', '<strong>The report is ready.</strong> <button class="btn small" type="button" data-share>Share it now</button>');
      $('notice').scrollIntoView({ block: 'center' });
    });
  }
  (function () {
    const ok = navigator.canShare && navigator.canShare({ files: [new File([''], 'a.pdf', { type: 'application/pdf' })] });
    $('shareItem').hidden = !ok;
  })();

  // shop name and logo
  function shopButton() { $('shopSub').textContent = state.shop.name || (state.shop.logo ? 'Logo added' : 'Shown at the top of reports'); }
  let draftLogo = '';
  function logoPreview(url) { $('logoPrev').innerHTML = url ? '<img alt="Logo preview" src="' + url + '">' : 'No logo'; }
  function openShop() {
    $('shopName').value = state.shop.name;
    draftLogo = state.shop.logo;
    logoPreview(draftLogo);
    $('shopDlg').showModal();
  }
  $('logoPick').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('shopLogo').click(); } });
  $('shopLogo').addEventListener('change', function (e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = function () { // shrink, so it fits in the browser's storage
      const k = Math.min(1, 480 / img.naturalWidth, 240 / img.naturalHeight);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      draftLogo = c.toDataURL('image/png');
      logoPreview(draftLogo);
      URL.revokeObjectURL(url);
    };
    img.onerror = function () { URL.revokeObjectURL(url); $('logoPrev').textContent = 'Could not open'; };
    img.src = url;
  });
  $('shopForm').addEventListener('submit', function () {
    state.shop = { name: $('shopName').value.trim(), logo: draftLogo };
    keep('stockcast.shop', state.shop);
    shopButton();
  });
  $('shopClear').addEventListener('click', function () {
    state.shop = { name: '', logo: '' };
    keep('stockcast.shop', state.shop);
    shopButton();
    $('shopDlg').close();
  });
  shopButton();

  /* ----------------------------------------------------------------- events */

  function bindSeg(id, fn) {
    $(id).addEventListener('click', function (e) {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      fn(b.getAttribute('data-v'));
      setPressed(id, b.getAttribute('data-v'));
    });
  }
  bindSeg('measureSeg', function (v) { state.metric = v; render(); });
  bindSeg('horizonSeg', function (v) { state.H = +v; render(); });
  bindSeg('granSeg', function (v) { state.gran = v; render(); });
  bindSeg('histSeg', function (v) { state.hist = +v; render(); });
  $('category').addEventListener('change', function (e) { state.category = e.target.value; render(); });
  $('store').addEventListener('change', function (e) { state.store = e.target.value; render(); });
  $('currency').addEventListener('change', function (e) {
    state.cur = e.target.value;
    try { localStorage.setItem('stockcast.currency', state.cur); } catch (err) { /* ignore */ }
    render();
  });
  $('currency').value = state.cur;
  $('file').addEventListener('change', function (e) { readFiles(e.target.files, false); e.target.value = ''; });
  $('addFile').addEventListener('change', function (e) { readFiles(e.target.files, true); e.target.value = ''; });
  $('notice').addEventListener('click', function (e) {
    if (e.target.closest('[data-add]')) $('addFile').click();
    if (e.target.closest('[data-share]') && pendingShare) sendShare(true).catch(function () { notice('error', '<strong>Could not open the share sheet.</strong> Use Download, then Full report (PDF).'); });
  });
  $('uplift').addEventListener('input', function (e) { const v = +e.target.value; $('upliftOut').textContent = (v > 0 ? '+' : '') + v + '%'; });
  $('uplift').addEventListener('change', function (e) { state.uplift = +e.target.value; render(); });
  $('productTable').addEventListener('input', function (e) { // stock in hand: update that row only, so typing is not interrupted
    const inp = e.target.closest('input[data-stock]');
    if (!inp || !last || !last.tbl) return;
    const name = inp.getAttribute('data-stock');
    if (inp.value === '' || +inp.value < 0) delete state.stock[name]; else state.stock[name] = Math.floor(+inp.value);
    keep('stockcast.stock', state.stock);
    const r = last.tbl.rows.filter(function (x) { return x.name === name; })[0];
    const tr = inp.closest('tr');
    if (!r || !tr) return;
    const sc = stockCells(r);
    const d = tr.querySelector('td.days'), o = tr.querySelector('td.order');
    d.textContent = sc.days; d.classList.toggle('low', sc.low);
    o.textContent = sc.order; o.classList.toggle('go', sc.go);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-upload]'), function (b) {
    b.addEventListener('click', function () { $('file').click(); });
  });
  $('uploadBtn').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
  $('useSample').addEventListener('click', function () { loadSample(); window.Scene.replay(); });
  $('dlMenu').addEventListener('click', function (e) {
    const b = e.target.closest('button[data-dl]');
    if (!b) return;
    $('dlMenu').open = false;
    if (b.getAttribute('data-dl') === 'shop') openShop();
    else downloadAs(b.getAttribute('data-dl'));
  });
  document.addEventListener('click', function (e) { if (!e.target.closest('#dlMenu')) $('dlMenu').open = false; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') $('dlMenu').open = false; });
  $('dlMainPng').addEventListener('click', function () { C.exportPNG($('mainChart'), 'sales-forecast.png', $('headline').textContent); });
  Array.prototype.forEach.call(document.querySelectorAll('[data-png]'), function (b) {
    b.addEventListener('click', function () {
      const id = b.getAttribute('data-png');
      C.exportPNG($(id), id + '.png', b.parentNode.querySelector('h3').textContent);
    });
  });
  $('search').addEventListener('input', function (e) { state.query = e.target.value; if (last) drawProductTable(last.tbl); });
  $('moreBtn').addEventListener('click', function () { state.showAll = !state.showAll; if (last) drawProductTable(last.tbl); });
  $('productTable').addEventListener('click', function (e) {
    const b = e.target.closest('button[data-sort]');
    if (!b) return;
    const k = b.getAttribute('data-sort');
    if (state.sort.key === k) state.sort.dir *= -1;
    else state.sort = { key: k, dir: k === 'name' || k === 'category' || k === 'rank' ? 1 : -1 };
    if (last) drawProductTable(last.tbl);
  });

  // drag and drop a CSV anywhere on the page
  let depth = 0;
  window.addEventListener('dragenter', function (e) { e.preventDefault(); depth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('dragleave', function () { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', function (e) {
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dragging');
    if (e.dataTransfer) readFiles(e.dataTransfer.files, false);
  });

  // keep charts crisp on resize (width only: mobile URL bars change the height while scrolling)
  let timer = null;
  let width = window.innerWidth;
  window.addEventListener('resize', function () {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(C.redrawAll, 120);
  });

  // start with sample data so the page is never empty
  setTimeout(function () { // one frame for the loader, then the heavy work
    try {
      if (feed && feed.files.length) loadItems(feed.files, false);
      else loadSample();
    } finally { setTimeout(window.UI.done, feed ? 0 : 700); }
    if (feed) setTimeout(function () { window.__pdfReady = true; }, 600);
  }, 60);
})();
