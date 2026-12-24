// Optional check (not part of npm test; needs `npm i --no-save playwright` and a Chrome or Chromium): renders the built
// single-file app with an analysis at phone widths (375-430 px) and reports any element wider than the screen, label
// tags overlapping their row, chart marks outside their plot and the latest-run label padding.
// Renders the built app with a synthetic analysis at phone widths and reports horizontal overflow per route.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
const root = process.env.SITE; // a folder with index.html (npm run build:single) and a synthetic analysis.json
if (!root) { console.error('SITE=<folder with index.html and analysis.json> node scripts/mobile-check.mjs [routes] [widths]'); process.exit(1); }
const srv = createServer((req, res) => {
  const p = join(root, decodeURIComponent((req.url ?? '/').split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  try { const b = readFileSync(p); res.writeHead(200, { 'content-type': extname(p) === '.json' ? 'application/json' : 'text/html' }); res.end(b); } catch { res.writeHead(404); res.end(); }
}).listen(0);
const port = srv.address().port;
const routes = (process.argv[2] ?? '#today,#performance/run,#performance/compare,#performance/progress,#performance/records,#performance/activities,#performance/activities!open,#performance/log,#recovery/markers,#recovery/days,#recovery/trends,#recovery/journal,#plan,#data,#data/method').split(',');
const widths = (process.argv[3] ?? '375,390,414,430').split(',').map(Number);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? undefined, args: ['--no-sandbox'] });
let problems = 0;
for (const w of widths) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.log('PAGEERROR', w, e.message); problems++; });
  for (const r of routes) {
    const [path, action] = r.split('!');
    await page.goto(`http://localhost:${port}/index.html${path}`);
    await page.waitForTimeout(600);
    if (action === 'open') { const b = await page.$('.lt-row, .act-row, main button.ltrow, main [role="row"] button, main button[class*="row"]'); if (b) { await b.click(); await page.waitForTimeout(400); } else console.log('  (no row to open)'); }
    const res = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const out = [];
      const scrollW = document.documentElement.scrollWidth;
      const inScroller = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const cs = getComputedStyle(p); if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden' || cs.overflowX === 'clip') && p !== document.body && p !== document.documentElement) return p; } return null; };
      const hiddenInDetails = (el) => { const d = el.closest('details'); return d && !d.open && !el.closest('summary'); };
      for (const el of document.querySelectorAll('body *')) {
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0 || hiddenInDetails(el)) continue;
        if (b.right > vw + 0.5 || b.left < -0.5) {
          const sc = inScroller(el);
          if (sc) continue;
          out.push(`${el.tagName.toLowerCase()}.${(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className) || ''} l=${b.left.toFixed(0)} r=${b.right.toFixed(0)} "${(el.textContent || '').trim().slice(0, 40)}"`);
        }
      }
      // nested horizontal scrollers (overflow-x auto with content wider than the box)
      const scrollers = [];
      for (const el of document.querySelectorAll('body *')) { const cs = getComputedStyle(el); if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) scrollers.push(`${el.tagName.toLowerCase()}.${el.className}`); }
      // circles outside their svg viewBox
      const offPlot = [];
      for (const svg of document.querySelectorAll('.chart svg')) {
        const vb = svg.viewBox.baseVal; if (!vb) continue;
        for (const c of svg.querySelectorAll('circle')) { const cy = +c.getAttribute('cy'), cx = +c.getAttribute('cx'); if (cy < vb.y - 0.5 || cy > vb.y + vb.height + 0.5 || cx < -0.5 || cx > vb.width + 0.5) offPlot.push(`${svg.getAttribute('aria-label')} cx=${cx} cy=${cy}`); }
      }
      // a label tag overlapping its row's other text (the Recent sessions bug)
      const overlaps = [];
      for (const tag of document.querySelectorAll('li .tag, .lr-label .tag')) {
        const row = tag.closest('li') ?? tag.parentElement;
        const tb = tag.getBoundingClientRect();
        for (const o of row.querySelectorAll('.act-fig, .act-date, .num')) {
          if (o.contains(tag) || tag.contains(o)) continue;
          const ob = o.getBoundingClientRect();
          if (ob.width && tb.left < ob.right - 1 && tb.right > ob.left + 1 && tb.top < ob.bottom - 1 && tb.bottom > ob.top + 1) overlaps.push(`"${tag.textContent.trim().slice(0, 30)}" over "${o.textContent.trim().slice(0, 30)}"`);
        }
      }
      // padding of the latest-run label block
      const lr = document.querySelector('.lr-label .tag');
      const lrLeft = lr ? lr.getBoundingClientRect().left : null;
      return { vw, scrollW, out: out.slice(0, 12), n: out.length, scrollers, offPlot: offPlot.slice(0, 5), overlaps: overlaps.slice(0, 5), lrLeft };
    });
    const bad = res.scrollW > res.vw || res.n > 0 || res.offPlot.length || res.overlaps.length || (res.lrLeft !== null && res.lrLeft < 12);
    if (bad) problems++;
    console.log(`${w} ${r}: scrollW=${res.scrollW} vw=${res.vw} overflow=${res.n}${res.overlaps.length ? ' OVERLAP ' + res.overlaps.join('; ') : ''}${res.lrLeft !== null ? ' latestRunLabelLeft=' + res.lrLeft.toFixed(0) : ''}${res.offPlot.length ? ' OFFPLOT ' + res.offPlot.join('; ') : ''}${res.scrollers.length ? ' scrollers=' + res.scrollers.join(',') : ''}`);
    for (const o of res.out) console.log('    ', o);
  }
  await ctx.close();
}
await browser.close();
srv.close();
console.log(problems ? `PROBLEMS ${problems}` : 'OK');
process.exit(0);
