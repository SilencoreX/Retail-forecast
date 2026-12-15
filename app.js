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
  };
  let last = null; // latest computed results (for downloads)

  try {
    const c = localStorage.getItem('stockcast.currency');
    if (c !== null) state.cur = c;
  } catch (e) { /* storage can be blocked */ }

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

  function checkLength(ds) {
    if (ds.nDays < 21) {
      throw new Error('Only ' + ds.nDays + ' days of history found. Stockcast needs at least 21 days (3 weeks) to find a weekly pattern.');
    }
    return ds;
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
    notice('info', '<strong>Sample data.</strong> ' + rowsAndRange(ds) + ' Upload your own CSV files to replace it.');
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
      ds = checkLength(F.mergeDatasets(kept.map(function (k) { return k.ds; })));
    } catch (e) {
      notice('error', '<strong>Could not load ' + esc(items.length > 1 ? 'these files' : items[0].name) + '.</strong> ' + esc(e.message) + problemList(problems));
      $('notice').scrollIntoView({ block: 'center' });
      return false;
    }
    state.files = kept;
    show(ds);

    const gap = longestGap(ds);
    let html = '<strong>' + (kept.length > 1 ? kept.length + ' files loaded.' : esc(kept[0].name) + ' loaded.') + '</strong> ' + rowsAndRange(ds);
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
    $('search').value = '';
    if (!ds.hasRevenue) state.metric = 'units';
    else if (!ds.hasUnits) state.metric = 'revenue';
    Array.prototype.forEach.call($('measureSeg').querySelectorAll('button'), function (b) {
      b.disabled = (b.getAttribute('data-v') === 'units' && !ds.hasUnits) || (b.getAttribute('data-v') === 'revenue' && !ds.hasRevenue);
    });
    setPressed('measureSeg', state.metric);
    fillSelect('category', 'catField', ds.categories, 'All categories');
    fillSelect('store', 'storeField', ds.stores, 'All stores');
    render();
  }

  function fillSelect(id, fieldId, values, allLabel) {
    const sel = $(id);
    $(fieldId).hidden = values.length < 2;
    sel.innerHTML = '<option value="">' + allLabel + '</option>' + values.slice().sort().map(function (v) {
      return '<option value="' + esc(v) + '">' + esc(v) + '</option>';
    }).join('');
  }

  function readFiles(list, add) {
    const files = Array.from(list || []);
    if (!files.length) return;
    window.UI.busy(files.length > 1 ? 'Reading ' + files.length + ' files' : 'Reading ' + files[0].name);
    Promise.all(files.map(function (f) {
      if (/\.xlsx?$/i.test(f.name)) return { name: f.name, error: 'Excel files cannot be read directly. Save it as CSV and upload that.' };
      return f.text().then(
        function (t) { return { name: f.name, text: t }; },
        function () { return { name: f.name, error: 'Could not be opened.' }; });
    })).then(function (items) {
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
    last = { y: y, fc: fc, tbl: tbl, filt: filt };

    // Headline
    const hh = Math.min(H, n);
    const lastSum = sum(y.slice(n - hh));
    const nextSum = sum(fc.forecast);
    const range = totalRange(fc, nextSum, fc.backtest && fc.backtest.wapeWeekly);
    const chg = lastSum > 0 ? nextSum / lastSum - 1 : null;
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
    drawProductTable(tbl);
    window.Scene.set({ y: y, minDay: ds.minDay, forecast: fc.forecast, date: fullDate, value: exact });
    window.UI.reveal();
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

  /* ---------------------------------------------------------- product table */

  function demandOrder(d) { return d === 'High' ? 0 : d === 'Medium' ? 1 : 2; }

  function drawProductTable(tbl) {
    $('productsSection').hidden = !tbl;
    if (!tbl) return;
    const m = tbl.measure;
    const H = state.H;
    const hasCat = state.ds.categories.length > 0;
    const hasStock = state.ds.hasUnits;
    $('prodLede').textContent = 'Ranked by expected ' + unitWord() + ' over the next ' + H + ' days. High demand means the top fifth of products.' +
      (hasStock ? ' Suggested stock is expected units plus a buffer, so you run short about 1 time in 20.' : '');
    const val = {
      rank: function (r) { return r.rank; },
      name: function (r) { return r.name.toLowerCase(); },
      category: function (r) { return (r.category || '').toLowerCase(); },
      last: function (r) { return r[m].last; },
      next: function (r) { return r[m].next; },
      change: function (r) { return r[m].change == null ? -Infinity : r[m].change; },
      demand: function (r) { return demandOrder(r.demand); },
      stock: function (r) { return r.suggestedStock || 0; },
    };
    let rows = tbl.rows.slice();
    const q = state.query.trim().toLowerCase();
    if (q) rows = rows.filter(function (r) { return r.name.toLowerCase().indexOf(q) >= 0 || (r.category || '').toLowerCase().indexOf(q) >= 0; });
    const k = state.sort.key;
    rows.sort(function (a, b) {
      const x = val[k](a), y = val[k](b);
      return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir * (k === 'demand' ? -1 : 1);
    });
    const LIMIT = 12;
    const shown = state.showAll || q ? rows : rows.slice(0, LIMIT);

    const cols = [
      { k: 'rank', t: '#', num: true },
      { k: 'name', t: 'Product' },
    ];
    if (hasCat) cols.push({ k: 'category', t: 'Category' });
    cols.push({ k: 'last', t: 'Last ' + H + ' days', num: true }, { k: 'next', t: 'Next ' + H + ' days', num: true }, { k: 'change', t: 'Change', num: true }, { k: 'demand', t: 'Demand' });
    if (hasStock) cols.push({ k: 'stock', t: 'Suggested stock', num: true });

    let h = '<table><thead><tr>';
    cols.forEach(function (c) {
      const active = state.sort.key === c.k;
      h += '<th class="' + (c.num ? 'num' : '') + '" aria-sort="' + (active ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none') + '"><button type="button" data-sort="' + c.k + '">' + esc(c.t) + (active ? (state.sort.dir === 1 ? ' ▲' : ' ▼') : '') + '</button></th>';
    });
    h += '</tr></thead><tbody>';
    shown.forEach(function (r) {
      const v = r[m];
      const ch = v.change == null ? '–' : (v.change >= 0 ? '▲ ' : '▼ ') + pct(v.change);
      h += '<tr><td class="num">' + r.rank + '</td><td class="name">' + esc(r.name) + '</td>' +
        (hasCat ? '<td>' + esc(r.category) + '</td>' : '') +
        '<td class="num">' + cell(v.last) + '</td><td class="num">' + cell(v.next) + '</td><td class="num">' + ch + '</td>' +
        '<td><span class="tag ' + r.demand.toLowerCase() + '"><i></i>' + r.demand + '</span></td>' +
        (hasStock ? '<td class="num">' + (r.suggestedStock || 0).toLocaleString(state.cur === '₹' ? 'en-IN' : 'en-US') + '</td>' : '') + '</tr>';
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

  function downloadProducts() {
    if (!last || !last.tbl) return;
    const m = last.tbl.measure;
    let t = 'rank,product,category,last_' + state.H + '_days,next_' + state.H + '_days,change_percent,demand,trend' + (state.ds.hasUnits ? ',suggested_stock_units' : '') + '\n';
    last.tbl.rows.forEach(function (r) {
      const v = r[m];
      t += [r.rank, csvCell(r.name), csvCell(r.category), v.last.toFixed(2), v.next.toFixed(2), v.change == null ? '' : (v.change * 100).toFixed(1), r.demand, r.trend].join(',') +
        (state.ds.hasUnits ? ',' + (r.suggestedStock || 0) : '') + '\n';
    });
    download('product_demand_' + state.H + 'days.csv', t);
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
    if (state.ds.categories.length > 1) filters.push(state.category || 'All categories');
    if (state.ds.stores.length > 1) filters.push(state.store || 'All stores');
    const chart = function (id, title, note) { return { el: $(id), title: title || $(id.replace('Chart', 'Title')).textContent, note: $(note).textContent }; };
    const charts = [chart('mainChart', 'Sales forecast', 'modelNote'), chart('monthChart', '', 'monthNote'), chart('dowChart', '', 'dowNote')];
    if (!$('prodPanel').hidden) charts.push(chart('prodChart', '', 'prodNote'));
    if (!$('catPanel').hidden) charts.push(chart('catChart', '', 'catNote'));
    if (!$('btPanel').hidden) charts.push(chart('btChart', 'How accurate was the forecast?', 'btNote'));
    let products = null;
    if (tbl) {
      const m = tbl.measure;
      const units = state.ds.hasUnits;
      products = {
        head: ['#', 'Product', 'Last ' + state.H + ' days', 'Next ' + state.H + ' days', 'Change', 'Demand'].concat(units ? ['Stock'] : []),
        widths: units ? [0.05, 0.31, 0.15, 0.15, 0.11, 0.11, 0.12] : [0.05, 0.39, 0.17, 0.17, 0.11, 0.11],
        left: [1],
        rows: tbl.rows.map(function (r) {
          const v = r[m];
          const row = [String(r.rank), r.name, cell(v.last), cell(v.next), v.change == null ? '–' : (v.change >= 0 ? '+' : '-') + pct(v.change), r.demand];
          if (units) row.push((r.suggestedStock || 0).toLocaleString(state.cur === '₹' ? 'en-IN' : 'en-US'));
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
      products: products,
    };
  }

  function downloadAs(kind) {
    if (!last) { notice('error', '<strong>Nothing to download.</strong> This selection has no sales.'); $('notice').scrollIntoView({ block: 'center' }); return; }
    if (kind === 'forecast') { downloadForecast(); return; }
    if (kind === 'products') {
      if (last.tbl) downloadProducts();
      else { notice('error', '<strong>No product list.</strong> The data has no product column.'); $('notice').scrollIntoView({ block: 'center' }); }
      return;
    }
    window.UI.busy(kind === 'pdf' ? 'Making your PDF report' : 'Making your picture');
    setTimeout(function () {
      window.Report[kind](reportData()).catch(function (e) {
        notice('error', '<strong>Could not make the download.</strong> ' + esc(e.message || 'Please try again.'));
      }).finally(window.UI.done);
    }, 60);
  }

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
  $('notice').addEventListener('click', function (e) { if (e.target.closest('[data-add]')) $('addFile').click(); });
  Array.prototype.forEach.call(document.querySelectorAll('[data-upload]'), function (b) {
    b.addEventListener('click', function () { $('file').click(); });
  });
  $('uploadBtn').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
  $('useSample').addEventListener('click', function () { loadSample(); window.Scene.replay(); });
  $('dlMenu').addEventListener('click', function (e) {
    const b = e.target.closest('button[data-dl]');
    if (!b) return;
    $('dlMenu').open = false;
    downloadAs(b.getAttribute('data-dl'));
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
    try { loadSample(); } finally { setTimeout(window.UI.done, 700); }
  }, 60);
})();
