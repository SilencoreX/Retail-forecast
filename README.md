# Stockcast: retail sales and demand forecasting

A static website for store owners and managers. Upload a sales CSV and it shows:

- **Past sales**: monthly totals, weekday pattern, top products, sales by category
- **Future sales**: forecast for the next 30, 60 or 90 days with a likely range
- **High-demand products**: ranked table with rising/falling trend and suggested stock
- **Charts**: every chart can be saved as a PNG; the forecast and product table download as CSV

Everything runs in the browser (plain HTML, CSS and JavaScript, no build step, no server). The CSV never leaves the user's device.

## Run it locally

Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

The page opens with generated sample data so it is never empty. Use **Upload sales CSV** (or drag a file onto the page) to analyse real data.

## Upload and download

- Upload one or many CSV files together. **Add more files** joins new files to the ones already loaded.
- Upload **CSV or Excel (.xlsx)** files. For Excel, the sheet with the most data is read; old binary `.xls` files must be saved as `.xlsx` first. Messy files are accepted: title rows above the header, `;` / tab / `|` separators, UTF-16 or Windows text, dates like `15-Mar-26`, `1.234,50` numbers, unfamiliar column names (guessed from the values), files without a header, and `.xls` files that are really HTML tables.
- **Download** (top right): full report as PDF, main page as PNG, Excel workbook, forecast CSV, product CSV, and **Share report** on phones that support it.
- **Shop name and logo** (in the Download menu) go at the top of the PDF and PNG. Saved in this browser only.
- **What if sales change**: a slider from -30% to +30% for promotions or slow months. It is your assumption, not a prediction, and the page and reports say so.
- **Stock in hand**: type it next to each product (needs a quantity column) to see days left and how much to order. Saved in this browser; it goes into the product CSV and the Excel workbook (with an Order list sheet).
- **Compare periods** (previous period, same days last year, store against store), **Busiest days by month** heat map, and lists of products rising, falling or not sold lately.
- On a phone, slide a finger sideways along a chart to read each day or month.
- **Install app** (Android and desktop Chrome or Edge) adds it to the home screen; after one visit it also opens offline. On iPhone use Share, then Add to Home Screen.

## Publish on GitHub Pages

1. Create a repository on GitHub, choose **Add file → Upload files**, select all these files together and commit.
2. **Settings → Pages → Source: Deploy from a branch → `main`, `/ (root)` → Save**.

The site goes live at `https://<your-username>.github.io/<repo-name>/` in a minute or two.

The share picture uses the full site address, set in `index.html` (`canonical`, `og:url`, `og:image`). If the address changes, edit those three lines.

## CSV format

One row per sale, or per product per day. Column names are matched automatically.

| Column | Required | Accepted names (examples) |
|---|---|---|
| date | Yes | date, order date, invoice date, bill date |
| quantity and/or revenue | At least one | quantity, qty, units / revenue, sales, amount, total |
| product | For product rankings | product, item name, sku |
| category | Optional (adds a filter) | category, department |
| store | Optional (adds a filter) | store, branch, outlet, city |
| unit price | Optional | price, unit_price, rate (used when revenue is missing) |

Dates can be `2026-03-15` or `15/03/2026` (day first is assumed unless the file proves otherwise). Comma, semicolon and tab separators work. See `sample_sales.csv`.

With under 21 days the forecast is a plain average (shown as a rough estimate). With 3 weeks the weekly pattern is learned. With 14 months or more, the forecast also learns festival and seasonal peaks.

## How the forecast works

All code is in `forecast.js`.

1. Sales are added up into a daily series.
2. Three methods predict the next days:
   - **Holt-Winters**: level, damped trend and a weekly pattern, with parameters chosen by grid search
   - **Same days last year x recent growth x weekday pattern** (needs 14+ months)
   - **A blend** of the two
3. The last 28 days are hidden and predicted by each method (backtest). The most accurate method is used, and its error is shown on the page ("typical error: x% per day, y% per week").
4. The likely range is an 80% interval from the model's past errors, widened with distance.
5. Each product gets its own forecast with the same method. Suggested stock = expected units plus a safety buffer for a 95% service level. High demand = top 20% of products by forecast.

Forecasts are estimates. They cannot know about promotions, price changes or shop closures.

## Files

All files sit in one folder, so they can be uploaded straight to GitHub.

```
index.html        page
xlsx.js           Excel reader and writer (no library)
sitepdf.js        "Whole website (PDF)": photographs the page with your data and builds the PDF
html2canvas.min.js  library used by sitepdf.js (loaded only when that download is used)
manifest.webmanifest, sw.js   install and offline
favicon.svg, icon-*.png, apple-touch-icon.png   icons
og.png            picture shown when the link is shared
style.css         styles (off-white, black and blue)
forecast.js       CSV parsing, forecasting, product ranking (also runs in Node)
sample.js         sample data generator
charts.js         small SVG chart library (line, bar, PNG export)
scene.js          3D bars in the hero
three.min.js      three.js r149 (MIT licence), used by scene.js
geist.woff2       Geist font (SIL Open Font Licence)
ui.js             loader and scroll effects
app.js            page logic
report.js         PDF and PNG report
sample_sales.csv  sample file
test.js           node test.js
```

The font and 3D library are included in the folder, so the page needs no outside server.
