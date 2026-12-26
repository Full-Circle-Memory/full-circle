// Export flow2d.html: seek render(t) per frame, screenshot, mux with ffmpeg.
// Usage: node landing/anim/render2d.mjs [landscape|portrait] [--frames 0,2,4]
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out'); mkdirSync(out, { recursive: true });
const FPS = 60, layout = process.argv[2] || 'landscape';
const fi = process.argv.indexOf('--frames'), stills = fi > 0 ? process.argv[fi + 1].split(',').map(Number) : null;
const [w, h] = layout === 'portrait' ? [1080, 1350] : [1920, 1080];
const root = join(here, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try { const f = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)); res.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: w, height: h } });
page.on('pageerror', e => console.error(e.message));
await page.goto(`http://127.0.0.1:${server.address().port}/anim/flow2d.html?capture=1&layout=${layout}`);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
const shot = async (t, path) => { await page.evaluate(t => window.__render(t), t); await page.screenshot({ path }); };
if (stills) for (const s of stills) await shot(s, join(out, `flow2d-${layout}-${s}s.png`));
else {
  const dir = join(out, `frames-${layout}`); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir);
  const n = Math.round(await page.evaluate(() => window.__D) * FPS);
  for (let i = 0; i < n; i++) await shot(i / FPS, join(dir, `${String(i).padStart(4, '0')}.png`));
  const mp4 = join(out, `flow2d-${layout}.mp4`);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, '%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', mp4]);
  rmSync(dir, { recursive: true, force: true }); console.log('wrote', mp4);
}
await browser.close(); server.close();
