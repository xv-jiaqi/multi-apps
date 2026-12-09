
import { chromium } from '/workspace/wt-ch251/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs';
import { PNG } from '/workspace/wt-ch251/node_modules/.pnpm/pngjs@7.0.0/node_modules/pngjs/lib/png.js';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const OUT = '/workspace/xiangzi-notes/ch251/me-compare'; mkdirSync(OUT, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
function serve(DIST, PORT) { const s = createServer((req, res) => { const p = new URL(req.url, 'http://x').pathname; let f = join(DIST, p === '/' ? 'index.html' : p); if (!existsSync(f) || statSync(f).isDirectory()) f = join(DIST, 'index.html'); res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }); res.end(readFileSync(f)); }); return new Promise((r) => s.listen(PORT, '127.0.0.1', () => r(s))); }
const servers = { base: await serve('/workspace/xiangzi-notes/ch251-h5-base', 5271), after: await serve('/workspace/xiangzi-notes/ch251-h5-after', 5272) };
const ports = { base: 5271, after: 5272 };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
const out = [];
for (const state of ['out', 'in']) for (const width of [375, 1440]) for (const lang of ['zh-CN', 'en-US']) {
  const imgs = {};
  for (const v of ['base', 'after']) {
    const ctx = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 } });
    const page = await ctx.newPage();
    await page.addInitScript(({ lang, state }) => { localStorage.setItem('cardhub:locale', JSON.stringify({ data: lang })); if (state === 'in') localStorage.setItem('cardhub:session', JSON.stringify({ data: JSON.stringify({ token: 't', user: { id: 'u1', username: 'alice' } }) })); }, { lang, state });
    await page.goto('http://127.0.0.1:' + ports[v] + '/#/pages/me/index', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);
    const buf = await page.screenshot();
    writeFileSync(join(OUT, 'me-' + state + '-' + width + '-' + lang + '-' + v + '.png'), buf);
    imgs[v] = PNG.sync.read(buf);
    imgs[v + 'Rects'] = await page.evaluate(() => Array.from(document.querySelectorAll('.me-page__button')).map((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), cs.backgroundColor, cs.color, cs.borderTopWidth, cs.fontSize, cs.marginBottom]; }));
    await ctx.close();
  }
  let diff = 0; const a = imgs.base, b = imgs.after;
  if (a.width === b.width && a.height === b.height) for (let i = 0; i < a.data.length; i += 4) if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) diff++;
  const row = { state, width, lang, diffPixels: diff, base: imgs.baseRects, after: imgs.afterRects, same: JSON.stringify(imgs.baseRects) === JSON.stringify(imgs.afterRects) };
  out.push(row);
  console.log(state, width, lang, 'diffPixels', diff, 'rectsSame', row.same);
  if (!row.same) console.log(JSON.stringify(row.base), JSON.stringify(row.after));
}
writeFileSync(join(OUT, 'compare.json'), JSON.stringify(out, null, 2));
await browser.close(); Object.values(servers).forEach((s) => s.close());
