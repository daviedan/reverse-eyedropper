// Optional build step: decode every cached thumbnail in headless Chrome, exactly as
// the page does (draw to a canvas, read back), and store each image's distinct
// opaque colors in cache/colors/<key>.chrome.u32. build_index.py prefers these.
// usage: NODE_PATH=<dir with playwright-core> node tools/decode_chrome.js [--force]
const { chromium } = require('playwright-core');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.dirname(__dirname);
const FORCE = process.argv.includes('--force');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ORIGIN = 'http://thumbs.invalid';

(async () => {
  const coll = JSON.parse(fs.readFileSync(path.join(ROOT, 'cache/collection.json')));
  const jobs = coll.map((it) => {
    const key = crypto.createHash('sha1').update(it.thumb).digest('hex').slice(0, 16);
    const ext = path.extname(new URL(it.thumb).pathname).toLowerCase();
    return { key, file: path.join(ROOT, 'cache/thumbs', key + ext), out: path.join(ROOT, 'cache/colors', key + '.chrome.u32') };
  }).filter((j) => fs.existsSync(j.file) && (FORCE || !fs.existsSync(j.out)));

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  // serve thumbnails straight from disk, same-origin with the page, so canvas reads are allowed
  await page.route(`${ORIGIN}/**`, (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    return route.fulfill({ path: path.join(ROOT, 'cache/thumbs', path.basename(u.pathname)) });
  });
  await page.goto(ORIGIN + '/');
  let n = 0;
  for (const j of jobs) {
    try {
      const b64 = await page.evaluate(async (src) => {
        const img = new Image(); img.src = src; await img.decode();
        const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data, set = new Set();
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
        const a = Uint32Array.from(set).sort(), u8 = new Uint8Array(a.buffer);
        let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
      }, `${ORIGIN}/${path.basename(j.file)}`);
      fs.writeFileSync(j.out, Buffer.from(b64, 'base64'));
      if (++n % 100 === 0) console.log(`   decoded ${n}/${jobs.length}`);
    } catch (e) { console.log(`   skip ${path.basename(j.file)}: ${e.message.split('\n')[0]}`); }
  }
  console.log(`decoded ${n} thumbnails in Chrome ${browser.version()}`);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
