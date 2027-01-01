// Checks the landing page at every width: layout, links, controls, and that nothing 404s or
// loads from outside landing/. Usage: node scripts/verify-landing.mjs [baseUrl]
// With no baseUrl it serves landing/ itself.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../landing', import.meta.url));
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/v') return res.writeHead(204).end(); // the visit counter is a Vercel function
  try {
    const file = pathname === '/' ? '/index.html' : pathname;
    const body = await readFile(root + file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end() }
});
let base = process.argv[2];
if (!base) {
  await new Promise(done => server.listen(0, done));
  base = `http://localhost:${server.address().port}`;
}
base = new URL(base).origin;
// The name is plain text in the pages. To change it, replace it there, then here.
const BRAND = 'Full Circle', OLD = /one\s?context/i, SITE = 'https://fullcirclememory.com/';
const CONNECT = ['https://chatgpt.com/plugins', 'https://claude.ai/customize/connectors'];
const browser = await chromium.launch();
try {
  for (const width of [1440, 390, 320, 768, 1024, 1280, 1920]) {
    const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { if (new URL(r.url()).origin !== base) errors.push(r.url()) });
    page.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`) });
    for (const name of ['index', 'pricing', 'privacy']) {
      await page.goto(`${base}/${name}.html`);
      await page.evaluate(() => Promise.all([...document.images].map(i => { i.loading = 'eager'; return i.decode().catch(() => {}) })));
      await page.evaluate(() => document.fonts.ready);
      const check = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
        broken: [...document.images].filter(i => !i.naturalWidth).map(i => i.src),
        clipped: [...document.querySelectorAll('h1,h2,h3,p,a,button,li,summary,.read,.read span,.apps li')].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' || e.getBoundingClientRect().right > innerWidth + 1).map(e => e.className + ' ' + e.textContent.trim().slice(0, 40)),
        nav: innerWidth - document.querySelector('nav .cta').getBoundingClientRect().right,
        title: document.title, text: document.body.innerText, brands: [...document.querySelectorAll('.brand')].map(e => e.querySelector('.word').alt),
        meta: [...document.querySelectorAll('meta[content]')].map(m => m.content),
        waitlist: /waitlist/i.test(document.documentElement.outerHTML),
        downloads: [...document.querySelectorAll('.cta')].filter(a => /Download/.test(a.textContent)).map(a => a.href)
      }));
      console.log(name, width, check.height, check.clipped);
      assert.equal(check.width, width); assert.deepEqual(check.broken, []); assert.deepEqual(check.clipped, []);
      assert.equal(check.waitlist, false);
      assert.ok(check.title.includes(BRAND)); assert.deepEqual(check.brands, [BRAND, BRAND]);
      assert.ok(![check.title, check.text, ...check.meta].some(t => OLD.test(t)), 'old name on the page');
      assert.ok(check.meta.some(m => m.startsWith(SITE)));
      assert.ok(check.nav >= 10, `nav ${check.nav}`);
      assert.ok(check.downloads.length && check.downloads.every(h => h === `${base}/dl?src=site`));
      if (name === 'index') {
        assert.deepEqual(await page.locator('.add a').evaluateAll(links => links.map(a => a.href)), CONNECT);
        const plug = page.locator('button[aria-pressed]');
        await plug.click();
        assert.equal(await plug.innerText(), 'Reconnect Claude');
        await plug.click();
        assert.equal(await plug.innerText(), 'Disconnect Claude');
      }
      if (name !== 'privacy') {
        await page.locator('summary').last().click();
        assert.equal(await page.locator('details[open]').count(), 2);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  // A post's tags reach the download link, also after a click to another page.
  const page = await browser.newPage();
  await page.goto(`${base}/index.html?src=x&utm_campaign=demo-1&junk=1`);
  await page.locator('.price-link').click();
  await page.waitForURL('**/pricing.html?*');
  const links = await page.locator('.cta', { hasText: 'Download' }).evaluateAll(all => all.map(a => a.href));
  assert.ok(links.length && links.every(h => h === `${base}/dl?src=x&utm_campaign=demo-1`), links.join());
} finally { await browser.close(); server.close() }
