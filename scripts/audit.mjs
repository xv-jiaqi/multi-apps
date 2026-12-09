
import { chromium } from '/workspace/wt-ch251/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

const DIST = process.env.DIST;
const OUT = process.env.OUT;
const PORT = Number(process.env.PORT ?? 5251);
const SHOTS = process.env.SHOTS === '1';
const PAGES = (process.env.PAGES ?? 'forum-list,me-out,me-in,trade-list').split(',');
mkdirSync(OUT, { recursive: true });
const require = createRequire('/workspace/wt-ch251/apps/cardhub/web/package.json');
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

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

const topic = (i) => ({
  id: 't' + i, slug: 'topic-' + i, title: i === 0 ? '天穹黎明开荒讨论' : '话题 ' + i, excerpt: '摘要 ' + i,
  pinned: false, editedAt: null, createdAt: '2026-11-20T08:00:00.000Z', updatedAt: '2026-11-20T08:00:00.000Z',
  author: { id: 'u2', username: 'bob' }, replyCount: 2, safetyStatus: 'pass', body: '正文',
});
const card = { slug: 'aurora-knight', name: 'Aurora Knight', imageUrl: 'https://img.cardhub.test/aurora.png', seriesSlug: 'celestial-dawn', seriesTitle: 'Celestial Dawn' };
const listing = (kind, i) => ({
  id: 'l' + i, cardSlug: 'aurora-knight', card, kind, price: '128.00', currency: 'CNY', imageUrls: [],
  contact: 'wx: bob', note: '备注', condition: 'NM', language: 'ZH', variantNote: null, status: 'OPEN',
  createdAt: '2026-11-20T08:00:00.000Z', updatedAt: '2026-11-20T08:00:00.000Z', seller: { id: 'u2', username: 'bob' }, safetyStatus: 'pass',
});
const data = {
  'forum.topics.list': { items: [topic(0), topic(1), topic(2)], nextCursor: 'c1' },
  'listings.list': { items: [listing('SELL', 1), listing('BUY', 2)], nextCursor: 'c2' },
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ALICE = { token: 't', user: { id: 'u1', username: 'alice' } };
const specs = {
  'forum-list': { hash: '#/pages/forum/list/index', session: ALICE },
  'me-out': { hash: '#/pages/me/index', session: null },
  'me-in': { hash: '#/pages/me/index', session: ALICE },
  'trade-list': { hash: '#/pages/trade/list/index', session: ALICE },
};

async function open(browser, { width, lang, spec }) {
  const context = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 } });
  const page = await context.newPage();
  await page.addInitScript(({ lang, session }) => {
    localStorage.setItem('cardhub:locale', JSON.stringify({ data: lang }));
    if (session) localStorage.setItem('cardhub:session', JSON.stringify({ data: JSON.stringify(session) }));
    else localStorage.removeItem('cardhub:session');
  }, { lang, session: spec.session });
  await page.route('https://img.cardhub.test/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
  await page.route('http://localhost:4000/trpc/**', (r) => {
    const proc = new URL(r.request().url()).pathname.replace('/trpc/', '');
    const body = data[proc] ?? { items: [], nextCursor: null };
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: { data: body } }) });
  });
  await page.goto(BASE + spec.hash, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  return { context, page };
}

const describeFocus = () => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const cs = getComputedStyle(el);
  return {
    tag: el.tagName.toLowerCase(), role: el.getAttribute('role'), name: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30),
    cls: String(el.className).slice(0, 50), focusVisible: el.matches(':focus-visible'),
    outline: cs.outlineStyle + ' ' + cs.outlineWidth, boxShadow: cs.boxShadow === 'none' ? '' : 'shadow',
  };
};

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
const report = { dist: DIST, pages: {} };
for (const name of PAGES) {
  const spec = specs[name];
  for (const width of [375, 1440]) for (const lang of ['zh-CN', 'en-US']) {
    const key = name + '-' + width + '-' + lang;
    const { context, page } = await open(browser, { width, lang, spec });
    const entry = { htmlLang: await page.evaluate(() => document.documentElement.getAttribute('lang')), viewport: await page.evaluate(() => document.querySelector('meta[name=viewport]')?.getAttribute('content') ?? null) };
    entry.exists = await page.evaluate(() => document.querySelectorAll('#app *').length > 5);
    // axe
    await page.addScriptTag({ content: axeSource });
    const axe = await page.evaluate(async () => {
      const r = await window.axe.run(document);
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
    });
    entry.axe = axe;
    // tab walk
    const stops = [];
    if (SHOTS) await page.screenshot({ path: join(OUT, key + '-step00-initial.png') });
    for (let i = 1; i <= 14; i++) {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(80);
      const d = await page.evaluate(describeFocus);
      if (!d) break;
      const sig = d.tag + '|' + d.name + '|' + d.cls;
      if (stops.some((s) => s.sig === sig)) break;
      stops.push({ i, sig, ...d });
      if (SHOTS) await page.screenshot({ path: join(OUT, key + '-step' + String(i).padStart(2, '0') + '.png') });
    }
    entry.tabStops = stops;
    // visible interactive candidates (what SHOULD be reachable)
    entry.candidates = await page.evaluate(() => {
      const sel = 'button, a[href], taro-button-core, [role=button], [role=link], [role=tab], .weui-tabbar__item, [onclick]';
      return Array.from(document.querySelectorAll(sel)).filter((e) => e.getClientRects().length).map((e) => ({
        tag: e.tagName.toLowerCase(), name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 24), tabIndex: e.tabIndex,
      }));
    });
    // activation of each stop: reload, Tab k times, Enter, observe hash/DOM change
    const act = [];
    await context.close();
    for (let k = 1; k <= stops.length; k++) {
      for (const keyName of ['Enter', ' ']) {
        const c2 = await open(browser, { width, lang, spec });
        const p2 = c2.page;
        await p2.evaluate(() => { window.__mut = 0; new MutationObserver((m) => { window.__mut += m.length; }).observe(document.body, { subtree: true, childList: true, attributes: true }); window.__nav = 0; window.addEventListener('hashchange', () => { window.__nav++; }); });
        for (let t = 0; t < k; t++) await p2.keyboard.press('Tab');
        const before = await p2.evaluate(() => location.hash);
        await p2.keyboard.press(keyName === ' ' ? 'Space' : 'Enter');
        await p2.waitForTimeout(500);
        const res = await p2.evaluate(() => ({ hash: location.hash, nav: window.__nav, mut: window.__mut }));
        act.push({ stop: k, name: stops[k - 1].name, tag: stops[k - 1].tag, key: keyName === ' ' ? 'Space' : 'Enter', hashChanged: res.hash !== before, domMutations: res.mut, to: res.hash });
        await c2.context.close();
      }
    }
    entry.activation = act;
    report.pages[key] = entry;
    const ids = axe.map((v) => v.id + ':' + v.impact);
    console.log(key, 'lang=' + entry.htmlLang, 'vp=' + entry.viewport, 'stops=' + stops.length, 'cands=' + entry.candidates.length, 'axe=' + ids.join(','));
  }
}
await browser.close();
server.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
