
import { chromium } from '/workspace/wt-ch251/node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/index.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
const DIST = process.env.DIST, OUT = process.env.OUT; mkdirSync(OUT, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = createServer((req, res) => { const p = new URL(req.url, 'http://x').pathname; let f = join(DIST, p === '/' ? 'index.html' : p); if (!existsSync(f) || statSync(f).isDirectory()) f = join(DIST, 'index.html'); res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }); res.end(readFileSync(f)); });
await new Promise((r) => server.listen(5291, '127.0.0.1', r));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const topic = (i) => ({ id: 't' + i, slug: 'topic-' + i, title: i === 0 ? '天穹黎明开荒讨论' : '话题 ' + i, excerpt: '摘要 ' + i, pinned: false, editedAt: null, createdAt: '2026-11-20T08:00:00.000Z', updatedAt: '2026-11-20T08:00:00.000Z', author: { id: 'u2', username: 'bob' }, replyCount: 2, safetyStatus: 'pass', body: '正文' });
const card = { slug: 'aurora-knight', name: 'Aurora Knight', imageUrl: 'https://img.cardhub.test/aurora.png', seriesSlug: 'celestial-dawn', seriesTitle: 'Celestial Dawn' };
const listing = (kind, i) => ({ id: 'l' + i, cardSlug: 'aurora-knight', card, kind, price: '128.00', currency: 'CNY', imageUrls: [], contact: 'wx: bob', note: '备注', condition: 'NM', language: 'ZH', variantNote: null, status: 'OPEN', createdAt: '2026-11-20T08:00:00.000Z', updatedAt: '2026-11-20T08:00:00.000Z', seller: { id: 'u2', username: 'bob' }, safetyStatus: 'pass' });
const success = { 'forum.topics.list': { items: [topic(0), topic(1), topic(2)], nextCursor: null }, 'listings.list': { items: [listing('SELL', 1), listing('BUY', 2)], nextCursor: null } };
const err = { error: { message: 'boom', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500, path: 'x' } } };
const ALICE = { token: 't', user: { id: 'u1', username: 'alice' } };
const pages = { 'forum-list': '#/pages/forum/list/index', 'trade-list': '#/pages/trade/list/index' };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
for (const [name, hash] of Object.entries(pages)) for (const state of ['empty', 'loading', 'error', 'success']) for (const width of [375, 1440]) for (const lang of ['zh-CN', 'en-US']) {
  const ctx = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(({ lang, s }) => { localStorage.setItem('cardhub:locale', JSON.stringify({ data: lang })); localStorage.setItem('cardhub:session', JSON.stringify({ data: JSON.stringify(s) })); }, { lang, s: ALICE });
  await page.route('https://img.cardhub.test/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
  await page.route('http://localhost:4000/trpc/**', async (r) => {
    const proc = new URL(r.request().url()).pathname.replace('/trpc/', '');
    if (state === 'loading' && (proc === 'forum.topics.list' || proc === 'listings.list')) return; // never answers
    if (state === 'error' && (proc === 'forum.topics.list' || proc === 'listings.list')) return r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(err) });
    const data = state === 'success' ? (success[proc] ?? { items: [], nextCursor: null }) : { items: [], nextCursor: null };
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
  });
  await page.goto('http://127.0.0.1:5291/' + hash, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  // keyboard: land on the first in-page control so the focus ring is visible in the shot
  await page.keyboard.press('Tab');
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(OUT, name + '-' + state + '-' + width + '-' + lang + '.png') });
  await ctx.close();
}
await browser.close(); server.close();
console.log('done');
