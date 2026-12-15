/*
 * Stockcast – sample data generator.
 * Builds a believable two-year sales history for a two-store Indian grocery retailer
 * (weekend peaks, summer drinks, Diwali spikes, slow growth) so the site works before a CSV is uploaded.
 * Output is CSV text, parsed by the same code path as an uploaded file.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SampleData = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // name, category, price (Rs), base units/day (all stores), festive boost, summer boost, winter boost
  const PRODUCTS = [
    ['Basmati Rice 5kg', 'Grocery', 620, 9, 0.3, 0, 0],
    ['Toor Dal 1kg', 'Grocery', 165, 14, 0.2, 0, 0],
    ['Sunflower Oil 1L', 'Grocery', 140, 16, 0.3, 0, 0],
    ['Atta 10kg', 'Grocery', 480, 10, 0.2, 0, 0],
    ['Sugar 1kg', 'Grocery', 48, 18, 0.5, 0, 0],
    ['Tea Leaves 500g', 'Beverages', 260, 9, 0.2, -0.2, 0.3],
    ['Instant Coffee 100g', 'Beverages', 310, 7, 0.2, -0.15, 0.3],
    ['Cold Drink 2L', 'Beverages', 95, 15, 0.2, 0.9, -0.2],
    ['Fruit Juice 1L', 'Beverages', 110, 8, 0.1, 0.6, -0.1],
    ['Namkeen Mixture 400g', 'Snacks', 120, 12, 1.2, 0, 0],
    ['Biscuits Family Pack', 'Snacks', 40, 25, 0.2, 0, 0],
    ['Chocolate Gift Box', 'Snacks', 350, 4, 3.2, -0.2, 0.2],
    ['Dry Fruits 500g', 'Snacks', 550, 3, 2.4, -0.3, 0.5],
    ['Shampoo 340ml', 'Personal Care', 260, 6, 0.2, 0, 0],
    ['Bath Soap 4-pack', 'Personal Care', 150, 10, 0.2, 0, 0],
    ['Toothpaste 200g', 'Personal Care', 110, 11, 0.1, 0, 0],
    ['Face Wash 100ml', 'Personal Care', 190, 5, 0.2, 0.2, -0.1],
    ['Detergent Powder 2kg', 'Household', 330, 8, 0.4, 0, 0],
    ['Dishwash Liquid 750ml', 'Household', 140, 9, 0.4, 0, 0],
    ['Floor Cleaner 1L', 'Household', 180, 6, 1.6, 0, 0],
    ['Diyas and Decor Set', 'Household', 250, 1.2, 14, 0, 0],
  ];
  const STORES = [
    ['Pune', 0.55],
    ['Mumbai', 0.45],
  ];
  const WEEKDAY = [1.3, 0.88, 0.85, 0.9, 0.95, 1.05, 1.27]; // Sun..Sat
  const MONTH = [0.95, 0.92, 1.0, 1.02, 1.05, 0.97, 0.95, 1.0, 1.0, 1.1, 1.08, 1.08];
  const DIWALI = { 2024: '2024-11-01', 2025: '2025-10-20', 2026: '2026-11-08' };

  function toDay(iso) {
    const p = iso.split('-');
    return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000);
  }
  function dowOf(n) {
    return (((n + 4) % 7) + 7) % 7;
  }
  function iso(n) {
    return new Date(n * 86400000).toISOString().slice(0, 10);
  }

  function generate(opts) {
    opts = opts || {};
    const start = toDay(opts.start || '2025-01-01');
    const end = toDay(opts.end || '2026-12-13');
    const rand = rng(opts.seed || 2026);
    function gauss() {
      let u = 0;
      let v = 0;
      while (u === 0) u = rand();
      while (v === 0) v = rand();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }
    const lines = ['date,store,category,product,quantity,unit_price,revenue'];
    for (let d = start; d <= end; d++) {
      const date = new Date(d * 86400000);
      const month = date.getUTCMonth();
      const year = date.getUTCFullYear();
      const years = (d - start) / 365;
      const trend = 1 + 0.12 * years;
      const dw = WEEKDAY[dowOf(d)];
      const rel = d - toDay(DIWALI[year]);
      const fest = Math.exp(-Math.pow((rel + 6) / 9, 2));
      const summer = [0, 0, 0.5, 1, 1, 0.7, 0.1, 0, 0, 0, 0, 0][month];
      const winter = [1, 0.8, 0.2, 0, 0, 0, 0, 0, 0, 0.3, 0.8, 1][month];
      const inflation = 1 + 0.04 * years;
      STORES.forEach(function (st) {
        const shock = 1 + 0.07 * gauss(); // store-day mood
        PRODUCTS.forEach(function (p) {
          const mean =
            p[3] * st[1] * dw * MONTH[month] * trend * shock * (1 + p[4] * fest) * (1 + p[5] * summer) * (1 + p[6] * winter);
          const units = Math.round(mean + gauss() * Math.sqrt(Math.max(mean, 0.01)));
          if (units <= 0) return;
          const price = Math.round(p[2] * inflation);
          lines.push([iso(d), st[0], p[1], p[0], units, price, units * price].join(','));
        });
      });
    }
    return lines.join('\n') + '\n';
  }

  return { generate: generate };
});
