/*
 * Stockcast – forecasting engine.
 * Pure JavaScript, no dependencies. Works in the browser (window.Forecast) and in Node (require).
 *
 * Pipeline:  CSV text -> parseCSV -> buildDataset -> dailySeries -> forecastSeries
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Forecast = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000;
  const Z80 = 1.2816; // 80% interval
  const Z95 = 1.645; // 95% one-sided service level for safety stock
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  /* ------------------------------------------------------------------ dates */

  function ymdToDay(y, m, d) {
    const t = Date.UTC(y, m - 1, d);
    const chk = new Date(t);
    if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== m - 1 || chk.getUTCDate() !== d) return null;
    return Math.round(t / DAY);
  }
  function dayToDate(n) {
    return new Date(n * DAY);
  }
  function dayToISO(n) {
    return dayToDate(n).toISOString().slice(0, 10);
  }
  // 0 = Sunday ... 6 = Saturday (1 Jan 1970 was a Thursday)
  function dow(n) {
    return (((n + 4) % 7) + 7) % 7;
  }

  const MONTH_WORDS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function parseDateValue(raw, dayFirst) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    // Excel serial date
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      const n = Math.floor(parseFloat(s));
      if (n > 20000 && n < 80000) return n - 25569;
    }
    let m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/);
    if (m) return ymdToDay(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/);
    if (m) {
      const a = +m[1];
      const b = +m[2];
      let y = +m[3];
      if (y < 100) y += 2000;
      return dayFirst ? ymdToDay(y, b, a) : ymdToDay(y, a, b);
    }
    const mon = function (w) { const i = MONTH_WORDS.indexOf(w.slice(0, 3).toLowerCase()); return i < 0 ? null : i + 1; };
    m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-\/.,]+([A-Za-z]{3,9})\.?[\s\-\/.,]+(\d{2,4})/); // 15 Mar 2026, 15-Mar-26
    if (m && mon(m[2])) return ymdToDay(+m[3] < 100 ? +m[3] + 2000 : +m[3], mon(m[2]), +m[1]);
    m = s.match(/^([A-Za-z]{3,9})\.?[\s\-\/.,]+(\d{1,2})(?:st|nd|rd|th)?[\s\-\/.,]+(\d{2,4})/); // March 15, 2026
    if (m && mon(m[1])) return ymdToDay(+m[3] < 100 ? +m[3] + 2000 : +m[3], mon(m[1]), +m[2]);
    m = s.match(/^(\d{4})(\d{2})(\d{2})$/); // 20260315
    if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) return ymdToDay(+m[1], +m[2], +m[3]);
    const t = Date.parse(s);
    if (!isNaN(t)) {
      const d = new Date(t);
      return ymdToDay(d.getFullYear(), d.getMonth() + 1, d.getDate());
    }
    return null;
  }

  // dd/mm/yyyy (India, UK) vs mm/dd/yyyy (US): look for a part that can only be a day.
  function detectDayFirst(values) {
    let firstOver12 = false;
    let secondOver12 = false;
    for (let i = 0; i < values.length; i++) {
      const m = String(values[i]).trim().match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.]\d{2,4}/);
      if (!m) continue;
      if (+m[1] > 12) firstOver12 = true;
      if (+m[2] > 12) secondOver12 = true;
    }
    if (firstOver12) return true;
    if (secondOver12) return false;
    return true;
  }

  /* -------------------------------------------------------------------- csv */

  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    text = text.replace(/^sep=.\r?\n/i, '');
    // the delimiter is the one that splits most lines into the same number of fields (title lines above the header do not count)
    const lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); }).slice(0, 15);
    let delim = ',';
    let best = 1;
    [',', ';', '\t', '|'].forEach(function (d) {
      const counts = lines.map(function (l) { return l.split(d).length; }).sort(function (a, b) { return a - b; });
      const c = counts[Math.floor(counts.length / 2)] || 1; // median
      if (c > best) {
        best = c;
        delim = d;
      }
    });
    const rows = [];
    let row = [];
    let field = '';
    let inQ = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else inQ = false;
        } else field += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === delim) {
        row.push(field);
        field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else field += ch;
    }
    if (field.length || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  const ALIASES = {
    date: ['date', 'order date', 'sale date', 'sales date', 'invoice date', 'bill date', 'transaction date', 'day', 'timestamp'],
    product: ['product', 'product name', 'item', 'item name', 'sku', 'article', 'description'],
    category: ['category', 'product category', 'department', 'group'],
    store: ['store', 'store name', 'branch', 'outlet', 'shop', 'location', 'city'],
    quantity: ['quantity', 'qty', 'units', 'units sold', 'quantity sold', 'pcs', 'sold'],
    revenue: ['revenue', 'sales', 'amount', 'total', 'total sales', 'sales amount', 'net sales', 'total amount', 'value'],
    price: ['price', 'unit price', 'rate', 'mrp', 'selling price'],
  };

  function norm(h) {
    return String(h).toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function detectColumns(headers) {
    const H = headers.map(norm);
    const used = {};
    const out = {};
    Object.keys(ALIASES).forEach(function (key) {
      let idx = H.findIndex(function (h, i) {
        return !used[i] && ALIASES[key].indexOf(h) >= 0;
      });
      if (idx < 0) {
        idx = H.findIndex(function (h, i) {
          return (
            !used[i] &&
            ALIASES[key].some(function (a) {
              return a.length > 3 && h.indexOf(a) >= 0;
            })
          );
        });
      }
      out[key] = idx;
      if (idx >= 0) used[idx] = true;
    });
    return out;
  }

  function num(v) {
    if (v == null) return null;
    let s = String(v).trim();
    if (/^-?[\d.\s]+,\d{1,2}$/.test(s)) s = s.replace(/[.\s]/g, '').replace(',', '.'); // 1.234,56
    if (/^\(.*\)$/.test(s)) s = '-' + s; // (500) is -500
    s = s.replace(/[^0-9.\-]/g, '');
    if (s === '' || s === '-' || s === '.') return null;
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  const IS_DATE = /^\d{1,4}[-\/.]\d{1,2}[-\/.]\d{1,4}|^\d{1,2}(st|nd|rd|th)?[\s\-\/.,]+[A-Za-z]{3,9}|^[A-Za-z]{3,9}\.?[\s\-\/.,]+\d{1,2}|^\d{5}(\.\d+)?$|^20\d{6}$/;
  const cellText = function (r, c) { return r[c] == null ? '' : String(r[c]).trim(); };

  function found(map) { return Object.keys(map).filter(function (k) { return map[k] >= 0; }).length; }

  /** Reports often start with a title; the header is the row that names the most known columns. */
  function findHeader(rows) {
    let best = 0;
    let at = 0;
    for (let i = 0; i < Math.min(30, rows.length - 1); i++) {
      const s = found(detectColumns(rows[i].map(String)));
      if (s > best) { best = s; at = i; }
    }
    return at;
  }

  /** Fills date, sales and product from the values when the column names are unfamiliar. */
  function guessColumns(headers, body, map) {
    const sample = body.slice(0, 400);
    const taken = function (c) { return Object.keys(map).some(function (k) { return map[k] === c; }); };
    const info = headers.map(function (h, c) {
      const vals = sample.map(function (r) { return cellText(r, c); }).filter(Boolean);
      const n = vals.length || 1;
      const nums = vals.filter(function (v) { return !/[A-Za-z]{2,}/.test(v) && num(v) != null; });
      const nonNum = vals.filter(function (v) { return num(v) == null || /[A-Za-z]{2,}/.test(v); });
      return {
        c: c,
        date: vals.filter(function (v) { return IS_DATE.test(v) && parseDateValue(v, true) != null; }).length / n,
        numeric: nums.length / n,
        ints: nums.length && nums.every(function (v) { return Number.isInteger(num(v)); }),
        median: nums.length ? nums.map(num).sort(function (a, b) { return a - b; })[Math.floor(nums.length / 2)] : 0,
        distinct: new Set(nonNum).size,
        text: nonNum.length / n,
      };
    });
    const guessed = [];
    if (map.date < 0) {
      const d = info.filter(function (x) { return !taken(x.c) && x.date >= 0.7; }).sort(function (a, b) { return b.date - a.date; })[0];
      if (d) { map.date = d.c; guessed.push('date'); }
    }
    if (map.quantity < 0 && map.revenue < 0) {
      const nums = info.filter(function (x) { return !taken(x.c) && x.c !== map.date && x.date < 0.5 && x.numeric >= 0.8; });
      if (nums.length === 1) {
        const x = nums[0];
        if (x.ints && x.median <= 200) map.quantity = x.c; else map.revenue = x.c;
        guessed.push(map.quantity === x.c ? 'quantity' : 'revenue');
      } else if (nums.length > 1) {
        nums.sort(function (a, b) { return a.median - b.median; });
        if (nums[0].ints) { map.quantity = nums[0].c; guessed.push('quantity'); }
        map.revenue = nums[nums.length - 1].c;
        guessed.push('revenue');
      }
    }
    if (map.product < 0) {
      const p = info.filter(function (x) { return !taken(x.c) && x.text >= 0.8 && x.distinct >= 2 && x.distinct <= Math.max(2, sample.length * 0.6); })[0];
      if (p) { map.product = p.c; guessed.push('product'); }
    }
    return guessed;
  }

  /** rows: array of arrays (first row = headers). Throws Error with a plain-language message. */
  function buildDataset(rows) {
    rows = (rows || []).filter(function (r) { return r.some(function (c) { return String(c).trim(); }); });
    if (rows.length < 2) throw new Error('The file has no data rows. It needs a header row and at least one row of sales.');
    const at = findHeader(rows);
    rows = rows.slice(at);
    // no header at all: the first row already holds a date, so add header names ourselves
    if (!found(detectColumns(rows[0].map(String))) && rows[0].some(function (c) { return IS_DATE.test(cellText([c], 0)) && parseDateValue(c, true) != null; })) {
      rows.unshift(rows[0].map(function (c, i) { return 'Column ' + (i + 1); }));
    }
    const headers = rows[0].map(function (h, i) {
      return String(h).trim() || 'Column ' + (i + 1);
    });
    const map = detectColumns(headers);
    const guessed = guessColumns(headers, rows.slice(1), map);
    const names = headers.slice(0, 8).join(', ');
    if (map.date < 0) throw new Error('Could not find a date column. Columns found: ' + names + '. One of them should hold the sale date, like 2026-03-15 or 15/03/2026.');
    if (map.quantity < 0 && map.revenue < 0)
      throw new Error('Could not find a sales column. Columns found: ' + names + '. Add a quantity column, an amount column, or both.');

    const dateVals = [];
    for (let i = 1; i < rows.length && i < 5000; i++) dateVals.push(rows[i][map.date]);
    const dayFirst = detectDayFirst(dateVals);

    const records = [];
    let skipped = 0;
    const catOf = {};
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.every(function (c) { return !String(c).trim(); })) continue;
      const d = parseDateValue(r[map.date], dayFirst);
      const q = map.quantity >= 0 ? num(r[map.quantity]) : null;
      let rev = map.revenue >= 0 ? num(r[map.revenue]) : null;
      if (rev == null && q != null && map.price >= 0) {
        const pr = num(r[map.price]);
        if (pr != null) rev = q * pr;
      }
      if (d == null || (q == null && rev == null)) {
        skipped++;
        continue;
      }
      const p = map.product >= 0 ? String(r[map.product]).trim() || 'Unnamed product' : 'All items';
      const c = map.category >= 0 ? String(r[map.category]).trim() || 'Uncategorised' : '';
      const s = map.store >= 0 ? String(r[map.store]).trim() || 'Unknown store' : '';
      if (c && !catOf[p]) catOf[p] = c;
      records.push({ d: d, p: p, c: c, s: s, q: q == null ? 0 : q, r: rev == null ? 0 : rev });
    }
    if (!records.length) throw new Error('No rows could be read. The "' + headers[map.date] + '" column does not look like dates, or the sales column is empty.');

    let minDay = Infinity;
    let maxDay = -Infinity;
    const set = { p: {}, c: {}, s: {} };
    records.forEach(function (x) {
      if (x.d < minDay) minDay = x.d;
      if (x.d > maxDay) maxDay = x.d;
      set.p[x.p] = 1;
      if (x.c) set.c[x.c] = 1;
      if (x.s) set.s[x.s] = 1;
    });
    const hasUnits = map.quantity >= 0;
    const hasRevenue = map.revenue >= 0 || (map.price >= 0 && hasUnits);
    return {
      records: records,
      minDay: minDay,
      maxDay: maxDay,
      nDays: maxDay - minDay + 1,
      products: Object.keys(set.p),
      categories: Object.keys(set.c),
      stores: Object.keys(set.s),
      productCategory: catOf,
      hasUnits: hasUnits,
      hasRevenue: hasRevenue,
      hasProduct: map.product >= 0,
      skipped: skipped,
      mapping: map,
      guessed: guessed,
      headers: headers,
      dayFirst: dayFirst,
    };
  }

  /** Joins the datasets of several files. A column counts only if every file has it. */
  function mergeDatasets(list) {
    if (list.length === 1) return list[0];
    const every = function (k) { return list.every(function (d) { return d[k]; }); };
    const hasUnits = every('hasUnits');
    const hasRevenue = every('hasRevenue');
    if (!hasUnits && !hasRevenue) {
      throw new Error('These files cannot be combined: some have only quantity and others only revenue. Give every file the same sales column.');
    }
    const union = function (k) {
      return Array.from(new Set([].concat.apply([], list.map(function (d) { return d[k]; }))));
    };
    const minDay = Math.min.apply(null, list.map(function (d) { return d.minDay; }));
    const maxDay = Math.max.apply(null, list.map(function (d) { return d.maxDay; }));
    return {
      records: [].concat.apply([], list.map(function (d) { return d.records; })),
      minDay: minDay,
      maxDay: maxDay,
      nDays: maxDay - minDay + 1,
      products: union('products'),
      categories: union('categories'),
      stores: union('stores'),
      productCategory: Object.assign.apply(null, [{}].concat(list.map(function (d) { return d.productCategory; }))),
      hasUnits: hasUnits,
      hasRevenue: hasRevenue,
      hasProduct: every('hasProduct'),
      skipped: list.reduce(function (s, d) { return s + d.skipped; }, 0),
    };
  }

  function filterRecords(ds, f) {
    f = f || {};
    return ds.records.filter(function (r) {
      return (!f.category || r.c === f.category) && (!f.store || r.s === f.store) && (!f.product || r.p === f.product);
    });
  }

  /** Daily totals aligned to [minDay, maxDay]. metric: 'revenue' | 'units'. */
  function dailySeries(records, metric, minDay, maxDay) {
    const n = maxDay - minDay + 1;
    const y = new Array(n);
    for (let i = 0; i < n; i++) y[i] = 0;
    const units = metric === 'units';
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      y[r.d - minDay] += units ? r.q : r.r;
    }
    return y;
  }

  /* ----------------------------------------------------------------- models */

  const PHI = 0.98; // damped trend
  const GRID = { a: [0.05, 0.15, 0.3, 0.5], b: [0, 0.01, 0.05], g: [0.05, 0.15, 0.3] };

  function hwRun(y, a, b, g) {
    const m = 7;
    const n = y.length;
    let m0 = 0;
    let m1 = 0;
    for (let i = 0; i < m; i++) {
      m0 += y[i];
      m1 += y[m + i];
    }
    m0 /= m;
    m1 /= m;
    let l = m0;
    let tr = (m1 - m0) / m;
    const s = [];
    for (let i = 0; i < m; i++) s.push(y[i] - m0);
    let sse = 0;
    let cnt = 0;
    for (let t = m; t < n; t++) {
      const si = t % m;
      const base = l + PHI * tr;
      const e = y[t] - (base + s[si]);
      sse += e * e;
      cnt++;
      const lNew = a * (y[t] - s[si]) + (1 - a) * base;
      tr = b * (lNew - l) + (1 - b) * PHI * tr;
      s[si] = g * (y[t] - base) + (1 - g) * s[si];
      l = lNew;
    }
    return { sse: sse, sigma: Math.sqrt(sse / Math.max(1, cnt)), l: l, tr: tr, s: s, n: n, a: a, b: b, g: g };
  }

  /** Holt-Winters (additive, damped trend, weekly season) with a small grid search. */
  function hwFit(y) {
    if (y.length < 21) return null;
    let best = null;
    GRID.a.forEach(function (a) {
      GRID.b.forEach(function (b) {
        GRID.g.forEach(function (g) {
          const fit = hwRun(y, a, b, g);
          if (!best || fit.sse < best.sse) best = fit;
        });
      });
    });
    return best;
  }

  function hwForecast(fit, H) {
    const out = [];
    let phiPow = 1;
    let damp = 0;
    for (let h = 1; h <= H; h++) {
      phiPow *= PHI;
      damp += phiPow;
      out.push(Math.max(0, fit.l + damp * fit.tr + fit.s[(fit.n + h - 1) % 7]));
    }
    return out;
  }

  /** "Same days last year x recent growth x weekday pattern". Needs ~14 months of data. */
  function yoyForecast(y, startDay, H) {
    const P = 364;
    const n = y.length;
    if (n < P + 60) return null;
    let a = 0;
    let b = 0;
    for (let i = n - 56; i < n; i++) {
      a += y[i];
      b += y[i - P];
    }
    let g = b > 0 ? a / b : 1;
    g = Math.min(2, Math.max(0.5, g));
    const sums = [0, 0, 0, 0, 0, 0, 0];
    const cnt = [0, 0, 0, 0, 0, 0, 0];
    let tot = 0;
    for (let i = n - 56; i < n; i++) {
      const k = dow(startDay + i);
      sums[k] += y[i];
      cnt[k]++;
      tot += y[i];
    }
    const avg = tot / 56 || 1;
    const wd = sums.map(function (v, k) {
      return v / cnt[k] / avg;
    });
    const out = [];
    for (let h = 1; h <= H; h++) {
      const t = n - 1 + h;
      const ref = t - P;
      let s = 0;
      for (let j = -3; j <= 3; j++) s += y[ref + j];
      out.push(Math.max(0, (s / 7) * g * wd[dow(startDay + t)]));
    }
    return out;
  }

  function predictAll(y, startDay, H) {
    const hw = hwFit(y);
    const hf = hw ? hwForecast(hw, H) : null;
    const yo = yoyForecast(y, startDay, H);
    const res = { hw: hf, yoy: yo, blend: hf && yo ? hf.map(function (v, i) { return (v + yo[i]) / 2; }) : null };
    res.sigma = hw ? hw.sigma : 0;
    res.alpha = hw ? hw.a : 0.2;
    return res;
  }

  function wape(actual, pred) {
    let e = 0;
    let s = 0;
    for (let i = 0; i < actual.length; i++) {
      e += Math.abs(actual[i] - pred[i]);
      s += Math.abs(actual[i]);
    }
    return s > 0 ? e / s : null;
  }
  function weekly(arr) {
    const out = [];
    for (let i = 0; i + 7 <= arr.length; i += 7) {
      let s = 0;
      for (let j = 0; j < 7; j++) s += arr[i + j];
      out.push(s);
    }
    return out;
  }

  const MODEL_NAMES = {
    hw: 'Holt-Winters (weekly pattern + trend)',
    yoy: 'Same days last year x recent growth',
    blend: 'Blend of Holt-Winters and last-year pattern',
    simple: 'Simple average (short history)',
  };

  /** Under 3 weeks there is too little to learn from: repeat the weekday average (2+ weeks) or the plain average. */
  function shortForecast(y, startDay, H) {
    const n = y.length;
    const mean = y.reduce(function (a, b) { return a + b; }, 0) / (n || 1);
    const sigma = Math.sqrt(y.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / (n || 1));
    const byDow = [0, 0, 0, 0, 0, 0, 0];
    const cnt = [0, 0, 0, 0, 0, 0, 0];
    y.forEach(function (v, i) { const d = dow(startDay + i); byDow[d] += v; cnt[d]++; });
    const useDow = n >= 14 && cnt.every(function (c) { return c > 0; });
    const f = [];
    const lo = [];
    const hi = [];
    for (let h = 0; h < H; h++) {
      const d = dow(startDay + n + h);
      const v = useDow ? byDow[d] / cnt[d] : mean;
      f.push(v);
      lo.push(Math.max(0, v - Z80 * sigma));
      hi.push(v + Z80 * sigma);
    }
    return { model: 'simple', modelName: MODEL_NAMES.simple, forecast: f, lo: lo, hi: hi, sigma: sigma, backtest: null, trainDays: n, startDay: startDay + n, available: { yoy: false }, short: true };
  }

  /**
   * y: daily values, startDay: day number of y[0], H: days to predict.
   * Picks the model that predicted the last 4 weeks best (backtest).
   */
  function forecastSeries(y, startDay, H) {
    const n = y.length;
    if (n < 21) return shortForecast(y, startDay, H);
    const full = predictAll(y, startDay, H);
    let model = 'hw';
    let backtest = null;
    const hb = Math.min(28, n - 21);
    if (hb >= 7) {
      const train = y.slice(0, n - hb);
      const actual = y.slice(n - hb);
      const pb = predictAll(train, startDay, hb);
      const cands = {};
      let bestKey = null;
      ['hw', 'yoy', 'blend'].forEach(function (k) {
        if (!pb[k]) return;
        const w = wape(actual, pb[k]);
        if (w == null) return;
        cands[k] = w;
        if (!bestKey || w < cands[bestKey]) bestKey = k;
      });
      if (bestKey && full[bestKey]) {
        model = bestKey;
        const pred = pb[bestKey];
        const wa = weekly(actual);
        const wp = weekly(pred);
        let se = 0;
        for (let i = 0; i < hb; i++) se += Math.pow(actual[i] - pred[i], 2);
        backtest = {
          days: hb,
          startDay: startDay + n - hb,
          actual: actual,
          predicted: pred,
          wapeDaily: cands[bestKey],
          wapeWeekly: wa.length ? wape(wa, wp) : null,
          candidates: cands,
          sigma: Math.sqrt(se / hb),
        };
      }
    }
    if (!full[model]) model = 'hw';
    const f = full[model];
    const sigma = Math.max(full.sigma, backtest ? backtest.sigma : 0);
    const lo = [];
    const hi = [];
    for (let h = 1; h <= H; h++) {
      const widen = Math.min(2.5, Math.sqrt(1 + (h - 1) * full.alpha * full.alpha));
      const w = Z80 * sigma * widen;
      lo.push(Math.max(0, f[h - 1] - w));
      hi.push(f[h - 1] + w);
    }
    return {
      model: model,
      modelName: MODEL_NAMES[model],
      forecast: f,
      lo: lo,
      hi: hi,
      sigma: sigma,
      backtest: backtest,
      trainDays: n,
      startDay: startDay + n,
      available: { yoy: !!full.yoy },
    };
  }

  /** Forecast for one product; uses the same model type the total picked, falling back gracefully. */
  function quickForecast(y, startDay, H, model) {
    const n = y.length;
    const hw = hwFit(y);
    let f = null;
    const hf = hw ? hwForecast(hw, H) : null;
    const yo = model === 'hw' ? null : yoyForecast(y, startDay, H);
    if (model === 'yoy' && yo) f = yo;
    else if (model === 'blend' && yo && hf) f = hf.map(function (v, i) { return (v + yo[i]) / 2; });
    else if (hf) f = hf;
    let sigma;
    if (hw) sigma = hw.sigma;
    else {
      const tail = y.slice(Math.max(0, n - 28));
      const mu = tail.reduce(function (a, b) { return a + b; }, 0) / (tail.length || 1);
      sigma = Math.sqrt(tail.reduce(function (a, b) { return a + (b - mu) * (b - mu); }, 0) / (tail.length || 1));
      const mean = mu;
      f = [];
      for (let i = 0; i < H; i++) f.push(mean);
    }
    return { f: f, sigma: sigma };
  }

  /* -------------------------------------------------------- product ranking */

  function sum(a, from, to) {
    let s = 0;
    for (let i = from; i < to; i++) s += a[i];
    return s;
  }

  /**
   * Per-product table. measure = 'revenue' | 'units' (what to rank on).
   * Rows include forecast for the next H days, change vs last H days, demand level and suggested stock.
   */
  function productTable(ds, H, model, measure, filter) {
    const byProduct = {};
    filterRecords(ds, { category: filter && filter.category, store: filter && filter.store }).forEach(function (r) {
      (byProduct[r.p] = byProduct[r.p] || []).push(r);
    });
    const rows = [];
    Object.keys(byProduct).forEach(function (name) {
      const recs = byProduct[name];
      const out = { name: name, category: ds.productCategory[name] || '' };
      const n = ds.nDays;
      const keys = [];
      if (ds.hasRevenue) keys.push('revenue');
      if (ds.hasUnits) keys.push('units');
      keys.forEach(function (m) {
        const y = dailySeries(recs, m, ds.minDay, ds.maxDay);
        const q = quickForecast(y, ds.minDay, H, model);
        const hh = Math.min(H, n);
        const last = sum(y, n - hh, n);
        const next = q.f.reduce(function (a, b) { return a + b; }, 0);
        out[m] = {
          total: sum(y, 0, n),
          last: last,
          next: next,
          change: last > 0 ? next / last - 1 : null,
          safety: Z95 * q.sigma * Math.sqrt(H),
        };
      });
      rows.push(out);
    });
    const key = measure === 'units' && ds.hasUnits ? 'units' : 'revenue';
    const k2 = rows.length && rows[0][key] ? key : rows.length && rows[0].units ? 'units' : 'revenue';
    rows.sort(function (a, b) { return b[k2].next - a[k2].next; });
    const hi = Math.max(1, Math.ceil(rows.length * 0.2));
    const lo = Math.floor(rows.length * 0.7);
    rows.forEach(function (r, i) {
      r.rank = i + 1;
      r.demand = i < hi ? 'High' : i >= lo && rows.length >= 5 ? 'Low' : 'Medium';
      const c = r[k2].change;
      r.trend = c == null ? 'New' : c >= 0.1 ? 'Rising' : c <= -0.1 ? 'Falling' : 'Steady';
      if (r.units) r.suggestedStock = Math.ceil(r.units.next + r.units.safety);
    });
    return { rows: rows, measure: k2 };
  }

  /* ------------------------------------------------------------ summaries */

  function groupMonths(y, startDay) {
    const out = [];
    let cur = null;
    for (let i = 0; i < y.length; i++) {
      const d = dayToDate(startDay + i);
      const key = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
      if (!cur || cur.key !== key) {
        cur = { key: key, year: d.getUTCFullYear(), month: d.getUTCMonth(), label: MONTHS[d.getUTCMonth()] + ' ' + String(d.getUTCFullYear()).slice(2), value: 0, days: 0 };
        out.push(cur);
      }
      cur.value += y[i];
      cur.days++;
    }
    out.forEach(function (m) {
      m.full = m.days === new Date(Date.UTC(m.year, m.month + 1, 0)).getUTCDate();
    });
    return out;
  }

  /** Average sales per weekday (Sunday first). */
  function weekdayProfile(y, startDay) {
    const s = [0, 0, 0, 0, 0, 0, 0];
    const c = [0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < y.length; i++) {
      const k = dow(startDay + i);
      s[k] += y[i];
      c[k]++;
    }
    return s.map(function (v, k) { return c[k] ? v / c[k] : 0; });
  }

  function weeklyTotals(vals, startDay) {
    // weeks start on Monday
    const out = [];
    let cur = null;
    for (let i = 0; i < vals.length; i++) {
      const d = startDay + i;
      const monday = d - ((dow(d) + 6) % 7);
      if (!cur || cur.start !== monday) {
        cur = { start: monday, value: 0, days: 0 };
        out.push(cur);
      }
      cur.value += vals[i];
      cur.days++;
    }
    return out;
  }

  return {
    mergeDatasets: mergeDatasets,
    parseCSV: parseCSV,
    detectColumns: detectColumns,
    buildDataset: buildDataset,
    parseDateValue: parseDateValue,
    filterRecords: filterRecords,
    dailySeries: dailySeries,
    forecastSeries: forecastSeries,
    productTable: productTable,
    groupMonths: groupMonths,
    weekdayProfile: weekdayProfile,
    weeklyTotals: weeklyTotals,
    dayToISO: dayToISO,
    dayToDate: dayToDate,
    ymdToDay: ymdToDay,
    dow: dow,
    MONTHS: MONTHS,
    WEEKDAYS: WEEKDAYS,
    MODEL_NAMES: MODEL_NAMES,
  };
});
