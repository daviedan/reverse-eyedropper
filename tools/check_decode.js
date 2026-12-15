// Decodes cached thumbnails in headless Chrome exactly as the page does (draw to a
// canvas, read back), and writes each image's set of opaque colors for comparison
// with the index (tools/compare_decode.py).
// usage: NODE_PATH=<dir with playwright-core> node tools/check_decode.js <outDir> [sampleSize]
// needs the site served at http://localhost:8417 (it reads cache/thumbs from there)
const { chromium } = require('playwright-core');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.dirname(__dirname);
const OUT = process.argv[2] || 'decoded';
const N = Number(process.argv[3] || 150);

(async () => {
  const coll = JSON.parse(fs.readFileSync(path.join(ROOT, 'cache/collection.json')));
  const items = coll.map((it, i) => {
    const key = crypto.createHash('sha1').update(it.thumb).digest('hex').slice(0, 16);
    const ext = path.extname(new URL(it.thumb).pathname).toLowerCase();
    return { i, key, file: `cache/thumbs/${key}${ext}` };
  }).filter((it) => fs.existsSync(path.join(ROOT, it.file)));
  // evenly spaced sample, so it is reproducible
  const step = Math.max(1, items.length / N);
  const sample = [];
  for (let k = 0; k < items.length && sample.length < N; k += step) sample.push(items[Math.floor(k)]);

  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const page = await browser.newPage();
  await page.goto('http://localhost:8417/');
  for (const it of sample) {
    const b64 = await page.evaluate(async (src) => {
      const img = new Image(); img.src = src; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data, set = new Set();
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      const a = Uint32Array.from(set).sort(), u8 = new Uint8Array(a.buffer);
      let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(s);
    }, '/' + it.file);
    fs.writeFileSync(path.join(OUT, `${it.key}.u32`), Buffer.from(b64, 'base64'));
  }
  await browser.close();
  console.log(`decoded ${sample.length} images into ${OUT}`);
})().catch((e) => { console.error(e); process.exit(1); });
