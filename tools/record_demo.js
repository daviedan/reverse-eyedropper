// Records a choreographed demo of Reverse Eyedropper via Chrome's screencast.
// usage: node demo.js <outFramesDir> [--dry]
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const URL = 'http://localhost:8417/';
const VW = 1280, VH = 800, DPR = 2;
const OUT = process.argv[2] || 'frames';
const DRY = process.argv.includes('--dry');
const SEED = Number(process.env.SEED || 11);

const INIT = `
(() => {
  // deterministic randomness so a dry run and the recorded take match
  let s = ${SEED} >>> 0;
  Math.random = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // recording-only cursor (headless Chrome paints none)
  addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.innerHTML = '<svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 1.5 L2 20.5 L6.8 16.2 L9.9 23.4 L13.2 22 L10.2 14.9 L16.6 14.9 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: 'fixed', left: 0, top: 0, zIndex: 99, pointerEvents: 'none', transformOrigin: '2px 2px',
      transition: 'scale .12s ease', filter: 'drop-shadow(0 1px 1.5px rgba(0,0,0,.25))', translate: '-200px -200px' });
    document.body.appendChild(c);
    addEventListener('pointermove', (e) => { c.style.translate = (e.clientX - 2) + 'px ' + (e.clientY - 2) + 'px'; }, true);
    addEventListener('pointerdown', () => { c.style.scale = '0.86'; }, true);
    addEventListener('pointerup', () => { c.style.scale = '1'; }, true);
  });

  // helpers mirroring the app's math, used only to aim at exactly-matching pixels
  const hsv2rgb = (h, s, v) => { const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5), f(3), f(1)].map((x) => Math.round(x * 255)); };
  const shards = {};
  const shard = async (i, m) => { if (!m.shardCounts[i]) return null; if (!shards[i]) shards[i] = new Uint16Array(await (await fetch('data/shards/' + i.toString(16).padStart(3, '0') + '.bin')).arrayBuffer()); return shards[i]; };
  let M; const man = async () => M || (M = await (await fetch('data/manifest.json')).json());
  const isExact = async (c) => { const m = await man(); const a = await shard((((c >> 20) & 15) << 8) | (((c >> 12) & 15) << 4) | ((c >> 4) & 15), m); if (!a) return false; const l = (((c >> 16) & 15) << 8) | (((c >> 8) & 15) << 4) | (c & 15); for (let i = 0; i < a.length; i += 2) if (a[i] === l) return true; return false; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const curH = () => parseFloat(document.querySelector('#hue .knob').style.left) * 3.6;
  const curSV = () => { const k = document.querySelector('#sv .knob').style; return [parseFloat(k.left) / 100, 1 - parseFloat(k.top) / 100]; };
  window.__demo = {
    // nearest SV pixel to (fx, fy) whose color has an exact match
    async svTarget(fx, fy, radius = 14) {
      const r = document.querySelector('#sv').getBoundingClientRect(), H = curH();
      const x0 = Math.round(r.left + fx * r.width), y0 = Math.round(r.top + fy * r.height);
      const cands = [];
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) cands.push([dx * dx + dy * dy, x0 + dx, y0 + dy]);
      cands.sort((a, b) => a[0] - b[0]);
      for (const [, x, y] of cands) {
        const S = clamp((x - r.left) / r.width, 0, 1), V = 1 - clamp((y - r.top) / r.height, 0, 1);
        const [R, G, B] = hsv2rgb(H, S, V);
        if (await isExact((R << 16) | (G << 8) | B)) return { x, y, hex: ((R << 16) | (G << 8) | B).toString(16).padStart(6, '0') };
      }
      return { x: x0, y: y0, hex: null };
    },
    // hue-slider pixel near fraction fh that yields an exact match at the current S,V
    async hueTarget(fh, radius = 70) {
      const r = document.querySelector('#hue').getBoundingClientRect(), [S, V] = curSV();
      const x0 = Math.round(r.left + fh * r.width), y = Math.round(r.top + r.height / 2);
      for (let d = 0; d <= radius; d++) for (const x of [x0 + d, x0 - d]) {
        const H = clamp((x - r.left) / r.width, 0, 0.9999) * 360, [R, G, B] = hsv2rgb(H, S, V);
        if (await isExact((R << 16) | (G << 8) | B)) return { x, y, hex: ((R << 16) | (G << 8) | B).toString(16).padStart(6, '0') };
      }
      return { x: x0, y, hex: null };
    },
    // pixel (SV field or hue slider) whose color belongs to image id alone, nearest to want (RGB int)
    async aim(mode, id, want) {
      const m = await man();
      const only = async (c) => { const a = await shard((((c >> 20) & 15) << 8) | (((c >> 12) & 15) << 4) | ((c >> 4) & 15), m); if (!a) return false;
        const l = (((c >> 16) & 15) << 8) | (((c >> 8) & 15) << 4) | (c & 15); let hit = false;
        for (let i = 0; i < a.length; i += 2) if (a[i] === l) { if (a[i + 1] !== id) return false; hit = true; } return hit; };
      const d = (c) => ((c >> 16) - (want >> 16)) ** 2 + (((c >> 8) & 255) - ((want >> 8) & 255)) ** 2 + ((c & 255) - (want & 255)) ** 2;
      const best = []; const rgb = ([R, G, B]) => (R << 16) | (G << 8) | B;
      if (mode === 'sv') {
        const r = document.querySelector('#sv').getBoundingClientRect(), H = curH();
        for (let y = Math.ceil(r.top) + 2; y < r.bottom - 2; y++) for (let x = Math.ceil(r.left) + 2; x < r.right - 2; x++) {
          const c = rgb(hsv2rgb(H, clamp((x - r.left) / r.width, 0, 1), 1 - clamp((y - r.top) / r.height, 0, 1)));
          best.push([d(c), x, y, c]); }
      } else {
        const r = document.querySelector('#hue').getBoundingClientRect(), [S, V] = curSV(), y = Math.round(r.top + r.height / 2);
        for (let x = Math.ceil(r.left) + 2; x < r.right - 2; x++) { const c = rgb(hsv2rgb(clamp((x - r.left) / r.width, 0, 0.9999) * 360, S, V)); best.push([d(c), x, y, c]); }
      }
      best.sort((a, b) => a[0] - b[0]);
      const seen = new Set();
      for (const [, x, y, c] of best) { if (seen.has(c)) continue; seen.add(c); if (await only(c)) return { x, y, hex: c.toString(16).padStart(6, '0') }; }
      return null;
    },
    async isExactHex(h) { return isExact(parseInt(h, 16)); },
    live() {
      const els = [...document.querySelectorAll('.artifact:not(.gone)')]; const el = els[els.length - 1];
      if (!el) return null;
      const o = el.style.transformOrigin.split(' ').map(parseFloat), img = el.querySelector('img');
      return { px: o[0], py: o[1], w: el.offsetWidth, h: img.offsetHeight, caption: el.querySelector('.caption').innerText.replace(/\\n+/g, ' | ') };
    },
  };
})();`;

let mouse = { x: VW * 0.78, y: VH * 0.82 };
let page;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// cubic bezier glide with a sideways bow, eased, ~60 Hz
async function glide(x, y, ms, bow = 0.18) {
  const a = { ...mouse }, dx = x - a.x, dy = y - a.y, d = Math.hypot(dx, dy) || 1;
  const nx = -dy / d, ny = dx / d;
  const c1 = { x: a.x + dx * 0.3 + nx * d * bow, y: a.y + dy * 0.3 + ny * d * bow };
  const c2 = { x: a.x + dx * 0.75 + nx * d * bow * 0.6, y: a.y + dy * 0.75 + ny * d * bow * 0.6 };
  const steps = Math.max(2, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const t = ease(i / steps), u = 1 - t;
    const px = u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * x;
    const py = u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * y;
    await page.mouse.move(px, py);
    await sleep(16);
  }
  mouse = { x, y };
}

// keep the hand gently alive while an image loads
async function waitLive(timeout = 15000) {
  const t0 = Date.now();
  let k = 0;
  while (Date.now() - t0 < timeout) {
    const live = await page.evaluate(() => window.__demo.live());
    if (live) return live;
    k++;
    await glide(mouse.x + Math.sin(k) * 10, mouse.y + Math.cos(k * 1.3) * 7, 220, 0.3);
  }
  throw new Error('image never arrived');
}

// carry a blooming image to one side and set it down fully in frame
async function carryAndDrop(side, { early = [0, 0] } = {}) {
  await sleep(120);
  await glide(mouse.x + early[0], mouse.y + early[1], 420, 0.25);
  const live = await waitLive();
  const pr = await page.evaluate(() => { const r = document.querySelector('#picker').getBoundingClientRect(); return { l: r.left, r: r.right }; });
  const zoneL = side === 'R' ? pr.r + 24 : 0, zoneR = side === 'R' ? VW : pr.l - 24;
  const left = Math.round(zoneL + (zoneR - zoneL - live.w) / 2);
  const top = Math.max(18, Math.round((VH - live.h - 40) / 2));
  await glide(left + live.px, top + live.py, 820, side === 'R' ? -0.16 : 0.16);
  await sleep(220);
  await page.mouse.down(); await sleep(70); await page.mouse.up();
  return live;
}

async function svPick(fx, fy, approachMs = 900, scrub = null) {
  const t = await page.evaluate(([a, b]) => window.__demo.svTarget(a, b), [fx, fy]);
  if (scrub) {
    const s = await page.evaluate(([a, b]) => { const r = document.querySelector('#sv').getBoundingClientRect(); return { x: r.left + a * r.width, y: r.top + b * r.height }; }, scrub);
    await glide(s.x, s.y, approachMs);
    await sleep(120);
    await page.mouse.down();
    await glide(t.x, t.y, 900, 0.35);
  } else {
    await glide(t.x, t.y, approachMs);
    await sleep(140);
    await page.mouse.down();
    await sleep(90);
  }
  await sleep(120);
  await page.mouse.up();
  return t.hex;
}

async function huePick(fh, from) {
  const t = await page.evaluate((a) => window.__demo.hueTarget(a), fh);
  const r = await page.evaluate(() => { const r = document.querySelector('#hue').getBoundingClientRect(); return { l: r.left, w: r.width, y: r.top + r.height / 2 }; });
  await glide(r.l + from * r.w, r.y, 850);
  await sleep(120);
  await page.mouse.down();
  await glide(t.x, t.y, 1000, 0.02);
  await sleep(140);
  await page.mouse.up();
  return t.hex;
}

(async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: DPR });
  await context.addInitScript(INIT);
  page = await context.newPage();
  const log = [];

  // warm-up pass (not recorded): fills the HTTP cache so the take has no network stalls
  async function performance(record) {
    await page.goto(URL, { waitUntil: 'networkidle' });
    mouse = { x: VW * 0.8, y: VH * 0.84 };
    await page.mouse.move(mouse.x, mouse.y);
    await page.evaluate(() => fetch('data/manifest.json'));
    let frames = 0, cdp;
    if (record) {
      fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
      cdp = await context.newCDPSession(page);
      const stamps = [];
      cdp.on('Page.screencastFrame', async (f) => {
        const n = ++frames;
        stamps.push([n, f.metadata.timestamp]);
        fs.writeFile(path.join(OUT, `f${String(n).padStart(5, '0')}.jpg`), Buffer.from(f.data, 'base64'), () => {});
        try { await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch (_) {}
      });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: VW * DPR, maxHeight: VH * DPR, everyNthFrame: 1 });
      performance.stamps = stamps;
    }
    await sleep(700);

    const PLAN = JSON.parse(fs.readFileSync(process.env.PLAN || 'plan.json'));
    for (let k = 0; k < PLAN.length; k++) {
      const p = PLAN[k], side = k % 2 ? 'L' : 'R';
      if (p.mode === 'hex') {
        const box = await page.locator('#hex').boundingBox();
        await glide(box.x + box.width * 0.6, box.y + box.height / 2, 560);
        await page.mouse.click(mouse.x, mouse.y, { clickCount: 3 });
        await sleep(120);
        await page.keyboard.type(p.hex, { delay: 60 });
        await sleep(180);
        await page.keyboard.press('Enter');
        await glide(mouse.x + (side === 'R' ? 170 : -170), mouse.y + 110, 750, 0.2);
        const live = await waitLive();
        log.push(['hex', p.hex, '→', live.caption]);
        await sleep(950);
        continue;
      }
      if (p.mode === 'sv') {
        const r = await page.evaluate(() => JSON.parse(JSON.stringify(document.querySelector('#sv').getBoundingClientRect())));
        await glide(r.left + p.fx * r.width, r.top + p.fy * r.height, 580);
        await sleep(80); await page.mouse.down(); await sleep(70); await page.mouse.up();
      } else {
        const r = await page.evaluate(() => JSON.parse(JSON.stringify(document.querySelector('#hue').getBoundingClientRect())));
        const x = r.left + p.fx * r.width, y = r.top + r.height / 2, from = r.left + (p.fx > 0.5 ? p.fx - 0.42 : p.fx + 0.42) * r.width;
        await glide(from, y, 650);
        await sleep(60); await page.mouse.down();
        await glide(x, y, 700, 0.02);
        await sleep(70); await page.mouse.up();
      }
      const got = await page.evaluate(() => document.querySelector('#hex').value);
      const live = await carryAndDrop(side, { early: [side === 'R' ? 70 : -70, -20] });
      log.push([p.mode, p.hex, got === p.hex ? 'ok' : 'GOT ' + got, '→', live.caption]);
      await sleep(650);
    }
    const cap = await page.evaluate(() => { const a = [...document.querySelectorAll('.artifact:not(.gone) .caption .title')].pop().getBoundingClientRect(); return { x: a.left + Math.min(a.width * 0.5, 60), y: a.top + a.height / 2 }; });
    await glide(cap.x, cap.y, 700);
    await page.mouse.move(cap.x + 1, cap.y);
    await sleep(1400);

    if (record) {
      await cdp.send('Page.stopScreencast');
      await sleep(300);
      fs.writeFileSync(path.join(OUT, 'stamps.json'), JSON.stringify(performance.stamps));
    }
    return frames;
  }

  await performance(false);
  console.log('warm-up:\n' + log.map((l) => l.join(' ')).join('\n'));
  if (!DRY) {
    log.length = 0;
    const n = await performance(true);
    console.log('take:\n' + log.map((l) => l.join(' ')).join('\n'));
    console.log('frames', n);
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
