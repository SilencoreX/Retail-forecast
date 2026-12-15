const fs = require('fs');
const path = require('path');
const F = require('./forecast.js');
const S = require('./sample.js');
const assert = require('assert');

const csv = S.generate();
fs.writeFileSync(path.join(__dirname, 'sample_sales.csv'), csv);
console.log('rows', csv.split('\n').length - 2, 'bytes', csv.length);

let t0 = Date.now();
const ds = F.buildDataset(F.parseCSV(csv));
console.log('parse ms', Date.now() - t0, 'days', ds.nDays, F.dayToISO(ds.minDay), F.dayToISO(ds.maxDay), 'products', ds.products.length, 'stores', ds.stores, 'cats', ds.categories);
assert.strictEqual(ds.nDays, 712);
assert(ds.hasUnits && ds.hasRevenue);

const y = F.dailySeries(ds.records, 'revenue', ds.minDay, ds.maxDay);
for (const H of [30, 60, 90]) {
  t0 = Date.now();
  const fc = F.forecastSeries(y, ds.minDay, H);
  const n = y.length;
  const last = y.slice(n - H).reduce((a, b) => a + b, 0);
  const next = fc.forecast.reduce((a, b) => a + b, 0);
  console.log(`H=${H} model=${fc.model} ms=${Date.now() - t0} last=${Math.round(last)} next=${Math.round(next)} chg=${((next / last - 1) * 100).toFixed(1)}%`,
    'wapeDaily', (fc.backtest.wapeDaily * 100).toFixed(1), 'wapeWeekly', (fc.backtest.wapeWeekly * 100).toFixed(1),
    'cands', Object.entries(fc.backtest.candidates).map(([k, v]) => k + ':' + (v * 100).toFixed(1)).join(' '));
  assert(fc.forecast.length === H && fc.lo.every((v, i) => v <= fc.forecast[i] + 1e-9 && fc.hi[i] >= fc.forecast[i]));
}
// forecasts must be non-negative and finite
const fc = F.forecastSeries(y, ds.minDay, 30);
assert(fc.forecast.every(v => isFinite(v) && v >= 0));

t0 = Date.now();
const pt = F.productTable(ds, 30, fc.model, 'revenue', {});
console.log('productTable ms', Date.now() - t0);
pt.rows.slice(0, 5).forEach(r => console.log(r.rank, r.name, r.demand, r.trend, Math.round(r.revenue.next), (r.revenue.change * 100).toFixed(0) + '%', 'stock', r.suggestedStock));
pt.rows.slice(-2).forEach(r => console.log(r.rank, r.name, r.demand, r.trend));
console.log('Diyas', pt.rows.find(r => r.name.startsWith('Diyas')).trend, 'Cold drink', pt.rows.find(r => r.name.startsWith('Cold')).trend);

// month + weekday summaries
console.log(F.groupMonths(y, ds.minDay).slice(-3).map(m => m.label + ':' + Math.round(m.value) + (m.full ? '' : '*')).join(' '));
console.log(F.weekdayProfile(y, ds.minDay).map(Math.round));

// Messy CSV: semicolons, quotes, dd/mm/yyyy, currency symbols, missing revenue, different headers
const messy = 'Order Date;Item Name;Qty;Unit Price\n13/01/2026;"Tea, Gold";3;₹1,200.50\n14/01/2026;"Tea, Gold";2;₹1,200.50\n,,,\n31/01/2026;Biscuit;x;10\n';
const d2 = F.buildDataset(F.parseCSV(messy));
console.log('messy', d2.records.length, 'skipped', d2.skipped, d2.dayFirst, d2.records[0], d2.hasRevenue, d2.mapping);
assert.strictEqual(d2.records[0].r, 3 * 1200.5);
assert.strictEqual(F.dayToISO(d2.records[0].d), '2026-01-13');
// US dates
const us = F.buildDataset(F.parseCSV('date,product,sales\n01/31/2026,A,10\n02/01/2026,A,5\n'));
assert.strictEqual(F.dayToISO(us.records[0].d), '2026-01-31'); assert.strictEqual(F.dayToISO(us.records[1].d), '2026-02-01');
// Errors
assert.throws(() => F.buildDataset(F.parseCSV('foo,bar\n1,2\n')), /date/);
assert.throws(() => F.buildDataset(F.parseCSV('date,product\n2026-01-01,A\n')), /sales column/);
// short series
const short = F.forecastSeries(new Array(10).fill(5), ds.minDay, 7);
assert.ok(short && short.short && short.model === 'simple'); // under 21 days: simple average, not an error
// 5-week series (no yoy, small backtest)
const s5 = F.forecastSeries(y.slice(0, 40), ds.minDay, 14);
console.log('40d series model', s5.model, s5.backtest && s5.backtest.days);
// several files merged give the same totals as one file
{
  const F = require('./forecast.js');
  const assert = require('assert');
  const one = F.buildDataset(F.parseCSV('date,product,quantity\n2026-01-01,A,2\n2026-02-01,B,3\n'));
  const jan = F.buildDataset(F.parseCSV('date,product,quantity\n2026-01-01,A,2\n'));
  const feb = F.buildDataset(F.parseCSV('Order Date,Item Name,Qty\n01/02/2026,B,3\n'));
  const both = F.mergeDatasets([jan, feb]);
  assert.deepStrictEqual([both.minDay, both.maxDay, both.nDays, both.records.length], [one.minDay, one.maxDay, one.nDays, 2]);
  assert.deepStrictEqual(both.products.slice().sort(), ['A', 'B']);
  const rev = F.buildDataset(F.parseCSV('date,revenue\n2026-03-01,5\n'));
  assert.throws(function () { F.mergeDatasets([jan, rev]); });

  // messy files that used to fail: title rows, ; delimiter, month names, European numbers, odd headers, no headers, short history
  const ld = function (t) { return F.buildDataset(F.parseCSV(t)); };
  const a1 = ld('Shop sales report\nPrinted 3 March\n\nDay;Item;Sold\n15-Mar-26;Rice;3\n16-Mar-26;Rice;4\n');
  assert.deepStrictEqual([a1.records.length, a1.hasUnits], [2, true]);
  const a2 = ld('sep=;\nDate;Product;Amount\n15 March 2026;Tea;1.234,50\nMarch 16, 2026;Tea;(10)\n');
  assert.deepStrictEqual(a2.records.map(function (r) { return r.d; }).length, 2);
  const a3 = ld('when,what,how many\n15/03/2026,Soap,2\n16/03/2026,Oil,5\n17/03/2026,Soap,1\n');
  assert.ok(a3.guessed.indexOf('date') >= 0 && a3.hasUnits && a3.hasProduct, 'guess columns from values');
  const a4 = ld('15/03/2026,Soap,250\n16/03/2026,Oil,300\n17/03/2026,Soap,120\n');
  assert.strictEqual(a4.records.length, 3);
  const a5 = ld('date|qty\n2026-03-01|5\n2026-03-02|6\n');
  assert.strictEqual(a5.records.length, 2);
  const tiny = [];
  for (let i = 1; i <= 10; i++) tiny.push('2026-03-' + String(i).padStart(2, '0') + ',Soap,' + (i + 2));
  const t10 = ld('date,product,qty\n' + tiny.join('\n'));
  const fc10 = F.forecastSeries(F.dailySeries(F.filterRecords(t10, {}), 'units', t10.minDay, t10.maxDay), t10.minDay, 14);
  assert.ok(fc10 && fc10.forecast.length === 14 && fc10.short && fc10.forecast.every(isFinite));
  assert.throws(function () { ld('foo,bar\nx,y\n'); }, /date column/);

  // PDF cross-reference offsets point at their objects
  const pdf = Buffer.concat(require('./report.js').makePDF([new Uint8Array([1, 2, 3])], 1, 1).map(Buffer.from)).toString('latin1');
  const start = +pdf.match(/startxref\n(\d+)/)[1];
  assert.strictEqual(pdf.slice(start, start + 4), 'xref');
  pdf.slice(start).match(/\d{10} 00000 n/g).forEach(function (line, i) {
    assert.ok(pdf.startsWith((i + 1) + ' 0 obj', +line.slice(0, 10)));
  });
}

// every file the offline cache and the install manifest name must be in the folder
const here = function (f) { return require('fs').existsSync(require('path').join(__dirname, f)); };
require('fs').readFileSync(__dirname + '/sw.js', 'utf8').match(/const FILES = \[(.*)\]/)[1].match(/'[^']+'/g).forEach(function (f) { assert.ok(here(f.slice(1, -1) || '.'), f); });
JSON.parse(require('fs').readFileSync(__dirname + '/manifest.webmanifest', 'utf8')).icons.forEach(function (i) { assert.ok(here(i.src), i.src); });

// Excel: what we write, we can read back (quotes, commas and <> included)
const X = require('./xlsx.js');
X.toCSV(Buffer.concat(X.build([{ name: 'T', rows: [['date', 'item', 'qty'], ['2026-03-15', 'Rice, "5kg" <big>', 3.5]] }]))).then(function (csv) {
  assert.strictEqual(csv, 'date,item,qty\n2026-03-15,"Rice, ""5kg"" <big>",3.5');
  console.log('ALL OK');
});
