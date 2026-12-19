# Tippage

A personal tip and pay tracker for restaurant shifts. It installs on an iPhone from Safari (Add to Home Screen), runs full-screen, works offline, and keeps all data on the phone.

## What it does
- **Log a shift in the order of the POS receipt:** sales by category, non-cash tips, auto-grat, cash tips, and the card fee withheld.
- **Works out tip-outs automatically** with configurable rules (Bar 6% of bar bev, Kitchen 3% of food, Support 2% of total, Host 0.6% of total by default). You can override any amount on any shift.
- **Shows a checkout-sheet view** with the exact lines of the paper sheet (Total Sales, C/C Tips, Auto Grat, Tip outs, Net Tips), plus a Copy button.
- **Tracks wages and hours:** effective hourly rate, tips per hour, tip % of sales, and average spend per guest.
- **Home dashboard:** pay-week total, weekly goal, change versus last week, month and year totals, an 8-week chart, and a rough No Tax on Tips estimate.
- **Shifts:** a month calendar with daily totals and a list grouped by pay week. Search notes, months, days and sections, and filter by buyout, section, shift type, photos or notes. The filtered total shows at the top. Paychecks can be searched and filtered too: to check, with a buyout, overtime.
- **Insights:** averages by day of week, section, and shift type, where your tip-outs go, and your best shift.
- **Scan receipt:** take one or two photos of the Shift Review Summary and the form fills itself in. Text recognition runs on your phone (Tesseract.js, included in `vendor/`). The app then checks its reading against the receipt's own totals, sales against Total net sales and tips against Total tips & fees, and outlines every field it filled so you can check it.
- **Checkout sheet photo:** attach a photo of your handwritten sheet to the shift for your records.
- **Every photo is saved with its shift** (receipts, checkout sheet, extras), resized to about 250 KB each. Tap a photo to view it full-screen.
- **Paychecks:** import paystubs as PDFs, screenshots or photos, or as one zip holding all of them. Amounts are read on the phone (pdf.js and fflate in `vendor/`). If one PDF holds several paystubs, each page becomes its own paycheck. Every paycheck can be reviewed and edited before it's added, duplicates are skipped, and the original file is kept.
- **Paycheck check:** each paycheck is compared with the shifts logged in its pay period: hours, hourly pay (with overtime past 40 hours a week), and card tips + gratuity after tip-outs. Differences over $1 are flagged, and so are hours on the paystub that you haven't logged.
- **Buyouts:** tick "Buyout today?" on a shift. Your share of a buyout only shows up on the paycheck, so the shift stays flagged until you import that paystub. Its Other earnings are then split across that week's buyout shifts by hours worked, and the day's totals update. You can also type the amount yourself.
- **Paycheck estimate:** for every pay week, Tippage works out what the paycheck should be from your logged shifts: hourly pay, CC tips, service fee and buyouts, minus Social Security, Medicare, federal withholding (2026 IRS tables, your W-4 filing status), L&I, WA Cares and WA PFML. Home shows the next payday. When the paystub comes in, the estimate and the paystub are shown line by line, and every paystub's deductions are checked against the rates.
- **Taxes:** a W-2 preview for the year built from your paystubs (boxes 1–7), a projection to December, the No Tax on Tips deduction (card tips and declared cash tips count; the service fee and buyouts don't), and an estimated refund or amount owed. When a new tax year starts, Tippage reminds you to check the rates.
- **Paycheck insights:** take-home, after-tax hourly, average paycheck, the share taken out, a 12-paycheck trend, and your best and slowest paychecks.
- **Quick log:** from 3 pm until 5 am, until that day's shift is logged, the Home card opens the camera straight away, and the shift fills itself in from the receipt photo.
- **App lock:** an optional 4-digit passcode, plus Face ID, asked for when the app opens and after it has been in the background. The passcode is stored only as a salted hash.
- **Notes and duplicate shift.**
- **Data:** CSV export. "Back up everything" makes one zip with every shift, paycheck, photo and original paystub file, ready to save to Files or iCloud Drive. Restore merges it back in. Home reminds you when a backup is overdue.

## Install on iPhone
1. Host the folder on any static host (for example, GitHub Pages).
2. Open the URL in **Safari**, tap Share, then **Add to Home Screen**.
3. Open it from the home screen icon. It runs full-screen and works offline.

Data lives in the browser storage for that home-screen app. Use **Me → Back up** now and then and save the file to iCloud Drive.

## Develop
No build step. Serve the folder with `python3 -m http.server` and open `localhost:8000`.
Tests: `node tests/calc.test.mjs` (money math, checked against a real receipt) and `node tests/receipt.test.mjs` (receipt reading).
