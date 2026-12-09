
import { chromium } from '/workspace/wt-ch251/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const DIST = process.env.DIST, OUT = process.env.OUT, PORT = Number(process.env.PORT ?? 5252);
const SHOTS = process.env.SHOTS === '1';
mkdirSync(OUT, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  let f = join(DIST, p === '/' ? 'index.html' : p);
  if (!existsSync(f) || statSync(f).isDirectory()) f = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + PORT + '/';
const card = { slug: 'aurora-knight', name: 'Aurora Knight', rarity: 'legendary', description: 'd', seriesSlug: 'celestial-dawn', seriesTitle: 'Celestial Dawn', attributes: { atk: 7 }, imageUrl: 'https://img.cardhub.test/aurora.png', adjacent: { prev: null, next: null } };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ALICE = { token: 't', user: { id: 'u1', username: 'alice' } };
const specs = {
  'card-detail': '#/pages/cards/detail/index?slug=aurora-knight',
  'trade-publish': '#/pages/trade/publish/index?cardSlug=aurora-knight',
  'trade-publish-search': '#/pages/trade/publish/index',
  'login': '#/pages/auth/login/index',
  'register': '#/pages/auth/register/index',
  'search': '#/pages/search/index',
  'forum-new': '#/pages/forum/new/index',
};
const only = (process.env.PAGES ?? Object.keys(specs).join(',')).split(',');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
const report = {};
for (const name of only) for (const width of [375, 1440]) for (const lang of ['zh-CN', 'en-US']) {
  if (!SHOTS && (width !== 375 || lang !== 'zh-CN')) continue;
  const key = name + '-' + width + '-' + lang;
  const ctx = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(({ lang }) => {
    localStorage.setItem('cardhub:locale', JSON.stringify({ data: lang }));
    localStorage.setItem('cardhub:session', JSON.stringify({ data: JSON.stringify({ token: 't', user: { id: 'u1', username: 'alice' } }) }));
  }, { lang });
  await page.route('https://img.cardhub.test/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
  await page.route('http://localhost:4000/trpc/**', (r) => {
    const proc = new URL(r.request().url()).pathname.replace('/trpc/', '');
    let body = { items: [], nextCursor: null };
    if (proc.startsWith('cards.bySlug')) body = card;
    if (proc.startsWith('cards.list')) body = { items: [card], nextCursor: null };
    if (proc.startsWith('comments.listForCard') || proc.startsWith('listings.byCard')) body = [];
    if (proc.startsWith('cards.search')) body = [card];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: { data: body } }) });
  });
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONERR', key, m.text().slice(0, 220)); });
  page.on('pageerror', (e) => console.log('PAGEERR', key, String(e).slice(0, 200)));
  await page.goto(BASE + specs[name], { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const stops = [];
  for (let i = 1; i <= 30; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(60);
    const d = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const isField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
      const cs = getComputedStyle(el);
      const host = el.closest('taro-input-core, taro-textarea-core') ?? el;
      const hs = getComputedStyle(host);
      const wrap = el.parentElement ? getComputedStyle(el.parentElement) : cs;
      const ring = (s) => s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
      return { tag: el.tagName.toLowerCase(), type: el.getAttribute('type'), name: (el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.textContent ?? '').trim().slice(0, 24), isField,
        focusVisible: el.matches(':focus-visible'), ownOutline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor,
        hostOutline: hs.outlineStyle + ' ' + hs.outlineWidth, hostShadow: hs.boxShadow === 'none' ? '' : hs.boxShadow, hostBorder: hs.borderTopWidth + ' ' + hs.borderTopColor,
        anyRing: ring(cs) || ring(hs) || ring(wrap) || hs.boxShadow !== 'none' || cs.boxShadow !== 'none' };
    });
    if (!d) break;
    if (stops.some((s) => s.i === i - 1 && s.tag === d.tag && s.name === d.name && s.ownOutline === d.ownOutline && !d.isField)) { /* keep */ }
    stops.push({ i, ...d });
    if (SHOTS && d.isField) await page.screenshot({ path: join(OUT, key + '-input' + String(i).padStart(2, '0') + '.png') });
    if (stops.length > 3 && stops.slice(-1)[0].tag === stops[0].tag && stops.slice(-1)[0].name === stops[0].name) break;
  }
  if (!stops.length) console.log('DBG', key, JSON.stringify((await page.evaluate(() => document.body.innerText)).slice(0, 160)), await page.evaluate(() => document.querySelectorAll('textarea,input').length));
  report[key] = stops;
  const fields = stops.filter((s) => s.isField);
  console.log(key, 'stops=' + stops.length, 'fields=' + fields.length, 'withRing=' + fields.filter((s) => s.anyRing).length, 'noRing=' + fields.filter((s) => !s.anyRing).map((s) => s.name).join('|'));
  await ctx.close();
}
await browser.close(); server.close();
writeFileSync(join(OUT, 'inputs-report.json'), JSON.stringify(report, null, 2));
