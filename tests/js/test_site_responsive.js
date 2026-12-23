// (2026-12-23) A tester's laptop hid the tour's close button under Chrome's bars. This sweeps every page
// at phone, tablet and laptop sizes (including short laptop windows and phones on their side).
// Responsive sweep: every page at common screen sizes. Reports sideways scroll, pop-ups that leave the
// screen, and controls that end up off screen.
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const root = path.join(ROOT, 'site');
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, 'shell-electron', 'node_modules', 'playwright'),
                   path.join(process.env.HOME || '', 'sponsorjobs', 'shell-electron', 'node_modules', 'playwright')]) {
    if (c && fs.existsSync(path.join(c, 'package.json'))) return require(c);
  }
  throw new Error('playwright not found (shell-electron devDependency)');
}
const { chromium } = findPlaywright();
const srv = http.createServer((q, r) => {
  let f = path.join(root, decodeURIComponent(q.url.split('?')[0].split('#')[0]));
  if (f.endsWith('/')) f += 'index.html';
  fs.readFile(f, (e, d) => { if (e) { r.statusCode = 404; return r.end(); }
    const ext = path.extname(f); r.setHeader('content-type', { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.mp4': 'video/mp4', '.vtt': 'text/vtt' }[ext] || 'application/octet-stream'); r.end(d); });
}).listen(0);
const SIZES = [[667,375],[844,390],[320,568],[360,740],[390,844],[430,932],[768,1024],[820,1180],[1024,768],[1180,820],[1280,620],[1280,720],[1366,657],[1440,760],[1536,730],[1920,960],[2560,1300]];
(async () => {
  const port = srv.address().port, b = await chromium.launch(), out = [];
  const pages = fs.readdirSync(root).filter(n => n.endsWith('.html'));
  for (const [w, h] of SIZES) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: w < 800, hasTouch: w < 800 });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    const p = await ctx.newPage();
    for (const pg of pages) {
      await p.goto(`http://127.0.0.1:${port}/${pg}`); await p.waitForTimeout(250);
      const r = await p.evaluate(() => {
        const de = document.documentElement, iss = [];
        if (de.scrollWidth > de.clientWidth + 1) {
          const wide = [...document.querySelectorAll('body *')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.right > de.clientWidth + 1 && getComputedStyle(e).position !== 'fixed'; })
            .filter(e => !e.closest('.rv-row,.td-stage,.get-peek,.hero-art,.vis,.fit,.mission,.ms-logos,[aria-hidden=true]')).slice(0, 3)
            .map(e => e.tagName.toLowerCase() + '.' + String(e.className).split(' ')[0] + '@' + Math.round(e.getBoundingClientRect().right));
          iss.push('sideways scroll ' + de.scrollWidth + '>' + de.clientWidth + ' ' + wide.join(' '));
        }
        return iss;
      });
      r.forEach(x => out.push(`${w}x${h} ${pg}: ${x}`));
    }
    // the tour pop-up: video and close button fully on screen
    await p.goto(`http://127.0.0.1:${port}/index.html`); await p.waitForTimeout(250);
    const opened = await p.evaluate(() => { const b = document.querySelector('#td-tour,.nav-tour'); if (!b || !b.offsetParent) { const d = document.getElementById('td-dlg'); d.showModal(); return 'direct'; } b.click(); return 'button'; });
    await p.waitForTimeout(300);
    const t = await p.evaluate(() => { const vw = innerWidth, vh = innerHeight; const x = document.getElementById('td-dlg-x').getBoundingClientRect(), v = document.getElementById('tvVideo').getBoundingClientRect();
      const off = (r) => r.top < 0 || r.left < 0 || r.bottom > vh || r.right > vw; return { x: off(x), v: off(v), xr: [x.top, x.right].map(Math.round), vr: [v.top, v.bottom, v.width].map(Math.round) }; });
    if (t.x || t.v) out.push(`${w}x${h} tour pop-up (${opened}): close off=${t.x} ${t.xr} video off=${t.v} ${t.vr}`);
    // Maud's chat panel and the download menu: fully on screen once open
    await p.goto(`http://127.0.0.1:${port}/index.html`); await p.waitForTimeout(300);
    const mc = await p.evaluate(async () => { const bub = document.querySelector('.mc-bubble'); if (!bub) return 'no bubble';
      bub.click(); await new Promise(r => setTimeout(r, 500)); const pn = document.querySelector('.mc-panel'); if (!pn) return 'no panel';
      const r = pn.getBoundingClientRect(); return (r.top < 0 || r.left < 0 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1) ? 'panel off ' + [r.top, r.left, r.bottom, r.right].map(Math.round) : ''; });
    if (mc) out.push(`${w}x${h} Maud chat: ${mc}`);
    await p.goto(`http://127.0.0.1:${port}/download.html`); await p.waitForTimeout(300);
    const dm = await p.evaluate(async () => { const b = document.querySelector('#dlc-page .dlc-pick'); if (!b || !b.offsetParent) return '';
      b.click(); await new Promise(r => setTimeout(r, 200)); const m = document.querySelector('#dlc-page .dlc-menu'); if (!m || m.hidden) return 'menu did not open';
      const r = m.getBoundingClientRect(); return (r.left < 0 || r.right > innerWidth + 1) ? 'menu off ' + [r.left, r.right].map(Math.round) : ''; });
    if (dm) out.push(`${w}x${h} download menu: ${dm}`);
    await ctx.close();
  }
  console.log(out.length ? out.join('\n') : 'ok');
  process.exitCode = out.length ? 1 : 0;
  await b.close(); srv.close();
})();
