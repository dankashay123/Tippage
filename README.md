# Tippage

A personal tip and pay tracker for restaurant shifts. It installs on an iPhone from Safari (Add to Home Screen), runs full-screen, works offline, and keeps all data on the phone.

## What it does
- **Log a shift in the order of the POS receipt:** sales by category, non-cash tips, auto-grat, cash tips, and the card fee withheld.
- **Works out tip-outs automatically** with configurable rules (Bar 6% of bar bev, Kitchen 3% of food, Support 2% of total, Host 0.6% of total by default). You can override any amount on any shift.
- **Shows a checkout-sheet view** with the exact lines of the paper sheet (Total Sales, C/C Tips, Auto Grat, Tip outs, Net Tips), plus a Copy button.
- **Tracks wages and hours:** effective hourly rate, tips per hour, tip % of sales, and average spend per guest.
- **Home dashboard:** pay-week total, weekly goal, change versus last week, month and year totals, an 8-week chart, and a rough No Tax on Tips estimate.
- **Shifts:** a month calendar with daily totals and a list grouped by pay week.
- **Insights:** averages by day of week, section, and shift type, where your tip-outs go, and your best shift.
- **Scan receipt:** take one or two photos of the Shift Review Summary and the form fills itself in. Text recognition runs on your phone (Tesseract.js, included in `vendor/`). The app then checks its reading against the receipt's own totals, sales against Total net sales and tips against Total tips & fees, and outlines every field it filled so you can check it.
- **Checkout sheet check:** scan your handwritten sheet and every line is compared with what the receipt says it should be. Text recognition can't reliably read handwriting, so it only *confirms* numbers it expects (✓). For any line it can't confirm, you tap Same or Different, and differences are flagged in red.
- **Every photo is saved with its shift** (receipts, checkout sheet, extras), resized to about 250 KB each. Tap a photo to view it full-screen.
- **Notes and duplicate shift.**
- **Data:** CSV export, JSON backup and restore.

## Install on iPhone
1. Host the folder on any static host (for example, GitHub Pages).
2. Open the URL in **Safari**, tap Share, then **Add to Home Screen**.
3. Open it from the home screen icon. It runs full-screen and works offline.

Data lives in the browser storage for that home-screen app. Use **Me → Back up** now and then and save the file to iCloud Drive.

## Develop
No build step. Serve the folder with `python3 -m http.server` and open `localhost:8000`.
Tests: `node tests/calc.test.mjs` (money math, checked against a real receipt) and `node tests/receipt.test.mjs` (receipt reading), and `node tests/sheet.test.mjs` (checkout sheet comparison).
