/* Reverse Eyedropper — pick a color, pull out an image that contains it. */
(() => {
'use strict';

const $ = (s) => document.querySelector(s);
const picker = $('#picker'), sv = $('#sv'), hue = $('#hue'), hexIn = $('#hex'), swatch = $('#swatch');
const svKnob = sv.firstElementChild, hueKnob = hue.firstElementChild;
const droplet = $('#droplet'), threadPath = $('#thread path');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const phone = matchMedia('(max-width: 600px) and (min-height: 480px)');   // palette on top, images below
const toHex = (c) => '#' + c.toString(16).padStart(6, '0').toUpperCase();

/* ══ color picker ═══════════════════════════════════════════════════════ */
let H = Math.random() * 360, S = 0.62, V = 0.78;

function hsv2rgb(h, s, v) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)].map((x) => Math.round(x * 255));
}
function rgb2hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx];
}
const currentColor = () => { const [r, g, b] = hsv2rgb(H, S, V); return (r << 16) | (g << 8) | b; };

function paint(updateInput = true) {
  const c = currentColor(), hex = toHex(c);
  sv.style.background = `linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,transparent),hsl(${H},100%,50%)`;
  svKnob.style.left = S * 100 + '%';
  svKnob.style.top = (1 - V) * 100 + '%';
  svKnob.style.background = hex;
  hueKnob.style.left = (H / 360) * 100 + '%';
  hueKnob.style.background = `hsl(${H},100%,50%)`;
  swatch.style.background = hex;
  if (updateInput) hexIn.value = hex.slice(1);
}

function knobCenter() {
  const r = svKnob.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function slider(el, onMove) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('active');
    const move = (ev) => { const r = el.getBoundingClientRect(); onMove((ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height); paint(); };
    const up = (ev) => {
      el.classList.remove('active');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (ev.type === 'pointerup') select(currentColor(), knobCenter(), ev.pointerType === 'mouse' || ev.pointerType === 'pen' ? 'carry' : 'auto');
    };
    move(e);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
}
slider(sv, (x, y) => { S = clamp(x, 0, 1); V = 1 - clamp(y, 0, 1); });
slider(hue, (x) => { H = clamp(x, 0, 0.9999) * 360; });

function parseHex(v) {
  v = v.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(v)) v = v.replace(/./g, '$&$&');
  return /^[0-9a-f]{6}$/i.test(v) ? parseInt(v, 16) : null;
}
function setFromInt(c) { [H, S, V] = rgb2hsv(c >> 16, (c >> 8) & 255, c & 255); }
hexIn.addEventListener('input', () => { const c = parseHex(hexIn.value); if (c !== null) { setFromInt(c); paint(false); } });
hexIn.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const c = parseHex(hexIn.value);
  if (c === null) return;
  setFromInt(c); paint(); hexIn.blur();
  select(c, knobCenter(), 'auto');
});
paint();

/* ══ index lookup ═══════════════════════════════════════════════════════ */
let M = null;
const manifestP = fetch('data/manifest.json').then((r) => r.json()).then((m) => (M = m));
const shards = new Map();
function shard(i) {
  if (!M.shardCounts[i]) return Promise.resolve(null);
  if (!shards.has(i)) {
    shards.set(i, fetch(`data/shards/${i.toString(16).padStart(3, '0')}.bin`)
      .then((r) => r.arrayBuffer()).then((b) => new Uint16Array(b)));   // pairs (local12, imageId), LE
  }
  return shards.get(i);
}
const shardOf = (c) => (((c >> 20) & 15) << 8) | (((c >> 12) & 15) << 4) | ((c >> 4) & 15);
const localOf = (c) => (((c >> 16) & 15) << 8) | (((c >> 8) & 15) << 4) | (c & 15);
const fromParts = (s, l) => ((((s >> 8) << 4) | (l >> 8)) << 16) | (((((s >> 4) & 15) << 4) | ((l >> 4) & 15)) << 8) | (((s & 15) << 4) | (l & 15));

async function exactIds(c) {
  const a = await shard(shardOf(c)); if (!a) return [];
  const l = localOf(c), n = a.length >> 1;
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m * 2] < l) lo = m + 1; else hi = m; }
  const ids = [];
  for (let i = lo; i < n && a[i * 2] === l; i++) ids.push(a[i * 2 + 1]);
  return ids;
}

/* Nearest indexed color by Euclidean RGB distance. Shards are visited in order of
   their lower-bound distance and the search stops once no shard can do better. */
async function nearest(c, skip = new Set()) {
  const r = c >> 16, g = (c >> 8) & 255, b = c & 255;
  const ax = (v, q) => (v < q * 16 ? q * 16 - v : v > q * 16 + 15 ? v - q * 16 - 15 : 0);
  const order = [];
  M.shardCounts.forEach((n, s) => { if (n) order.push([ax(r, s >> 8) ** 2 + ax(g, (s >> 4) & 15) ** 2 + ax(b, s & 15) ** 2, s]); });
  order.sort((p, q) => p[0] - q[0]);
  let best = Infinity, color = -1, ids = [];
  for (let i = 0; i < order.length && order[i][0] <= best; i += 8) {
    const batch = order.slice(i, i + 8).filter((o) => o[0] <= best);
    const arrs = await Promise.all(batch.map((o) => shard(o[1])));
    arrs.forEach((a, k) => {
      const s = batch[k][1];
      for (let j = 0; j < a.length; j += 2) {
        const cc = fromParts(s, a[j]);
        if (skip.has(cc)) continue;
        const d = (r - (cc >> 16)) ** 2 + (g - ((cc >> 8) & 255)) ** 2 + (b - (cc & 255)) ** 2;
        if (d < best) { best = d; color = cc; ids = [a[j + 1]]; }
        else if (cc === color) ids.push(a[j + 1]);
      }
    });
  }
  return { color, ids };
}

function loadImage(url) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.draggable = false;
  img.src = url;
  return img.decode().then(() => img);
}

/* Find the pixel in the image *as this browser decoded it*. Returns a random
   exact occurrence of `want`, or failing that the nearest opaque pixel. */
const scratch = document.createElement('canvas');
function findPixel(img, want) {
  const w = img.naturalWidth, h = img.naturalHeight;
  scratch.width = w; scratch.height = h;
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, w, h).data;
  const R = want >> 16, G = (want >> 8) & 255, B = want & 255;
  let seen = 0, pick = -1, best = Infinity, near = -1;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] !== 255) continue;
    if (d[i] === R && d[i + 1] === G && d[i + 2] === B) {
      if (Math.random() * ++seen < 1) pick = i;          // reservoir sample
    } else if (!seen) {
      const e = (d[i] - R) ** 2 + (d[i + 1] - G) ** 2 + (d[i + 2] - B) ** 2;
      if (e < best) { best = e; near = i; }
    }
  }
  const i = pick >= 0 ? pick : near;
  if (i < 0) return null;
  return { x: (i >> 2) % w, y: Math.floor((i >> 2) / w), color: (d[i] << 16) | (d[i + 1] << 8) | d[i + 2] };
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }

/* Try the exact color first, then the nearest indexed colors, always checking
   the pixel in the decoded image (color profiles can shift values). Returns the
   closest pixel actually found, and reports it as what it is. */
async function discover(c, alive) {
  await manifestP;
  const dist = (x) => ((x >> 16) - (c >> 16)) ** 2 + (((x >> 8) & 255) - ((c >> 8) & 255)) ** 2 + ((x & 255) - (c & 255)) ** 2;
  const skip = new Set();
  let best = null;
  for (let round = 0; round < 3; round++) {
    let ids, want;
    if (round === 0) { ids = await exactIds(c); want = c; if (!ids.length) continue; }
    else { const n = await nearest(c, skip); if (n.color < 0) break; ids = n.ids; want = n.color; }
    skip.add(want);
    for (const id of shuffle([...new Set(ids)]).slice(0, 3)) {
      if (!alive()) return null;
      try {
        const img = await loadImage(M.images[id].thumb);
        const hit = findPixel(img, want);
        if (!hit) continue;
        const found = { img, meta: M.images[id], hit };
        if (!best || dist(hit.color) < dist(best.hit.color)) best = found;
        if (hit.color === want) return best;
      } catch (_) { /* network or CORS hiccup: try another */ }
    }
  }
  return best;
}

/* ══ physics ════════════════════════════════════════════════════════════ */
function spring(x, v, target, k, c, dt) { v += (k * (target - x) - c * v) * dt; return [x + v * dt, v]; }

const mouse = { x: innerWidth / 2, y: innerHeight / 2 };
addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') { mouse.x = e.clientX; mouse.y = e.clientY; } }, { passive: true });

let A = null;                 // the newest artifact (the one the palette controls)
const pinned = new Set();     // artifacts pinned to the collage; they survive new picks
let zTop = 10;                // stacking order among artifacts (palette sits above them all)
let thread = null;            // elastic strand from the palette to the droplet

function select(color, origin, mode) {
  if (A && !A.pinned) retire(A);
  const art = {
    color, mode, state: mode,             // carry | auto | placed | drag
    x: origin.x, y: origin.y, vx: 0, vy: 0, tx: origin.x, ty: origin.y,
    rot: 0, vr: 0, s: 0.12, vs: 0, lift: 1, vl: 0,
    ready: false, bloomT: 0, dropS: 0, vds: 0, born: performance.now(),
    el: null, img: null, piv: { x: 0, y: 0 }, W: 0, Hh: 0,
  };
  A = art;
  thread = { ox: origin.x, oy: origin.y, snapped: false, retract: 0 };
  droplet.style.background = toHex(color);
  droplet.style.opacity = 1;

  discover(color, () => A === art).then((found) => {
    if (A !== art) return;
    if (!found) { art.failed = true; return; }
    build(art, found);
  });
}

/* Every image that disappears (removed, thrown away, or replaced by a new pick)
   goes on the undo stack; ⌘Z brings the most recent back. */
const undoStack = [];
function retire(art) {
  if (!art.el) return;
  art.el.classList.add('gone');
  const el = art.el;
  clearTimeout(art.rmTimer);
  art.rmTimer = setTimeout(() => el.remove(), 600);
  if (art.ready) { undoStack.push(art); if (undoStack.length > 50) undoStack.shift(); }
}

function undo() {
  const art = undoStack.pop();
  if (!art) return;
  clearTimeout(art.rmTimer);
  if (!art.el.isConnected) document.body.appendChild(art.el);
  art.el.classList.remove('gone', 'dragging', 'resizing');
  art.el.classList.add('placed');
  art.el.style.zIndex = ++zTop;
  // back exactly where it was, at rest, and pinned so the next pick can't replace it
  art.state = 'placed';
  art.tx = art.x; art.ty = art.y; art.vx = art.vy = 0;
  if (!art.pinned) pin(art); else pinned.add(art);
}
addEventListener('keydown', (e) => {
  if (e.target === hexIn) return;                              // keep normal text undo in the hex field
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
});

function build(art, { img, meta, hit }) {
  const pw = picker.offsetWidth, ar = img.naturalHeight / img.naturalWidth;
  let W = pw * 1.75;
  W = Math.max(W, pw * 1.5);
  // on a phone, only as tall as fits between the palette and the bottom edge, caption included
  const room = phone.matches ? innerHeight - picker.getBoundingClientRect().bottom - 18 - 43 - 12 : innerHeight * 0.72;
  W = Math.min(W, room / ar, innerWidth * 0.92);
  const k = W / img.naturalWidth;
  art.W = W; art.Hh = W * ar;
  art.piv = { x: (hit.x + 0.5) * k, y: (hit.y + 0.5) * k };

  const el = document.createElement('div');
  el.className = 'artifact';
  el.style.zIndex = ++zTop;
  el.style.width = W + 'px';
  el.style.transformOrigin = `${art.piv.x}px ${art.piv.y}px`;
  img.alt = meta.article;
  img.title = 'Click to pin · drag to move · right-click to remove · double-click for more';
  el.appendChild(img);

  const exact = hit.color === art.color;
  const cap = document.createElement('div');
  cap.className = 'caption';
  const wiki = 'https://en.wikipedia.org/wiki/' + encodeURIComponent(meta.article.replace(/ /g, '_'));
  const credit = [meta.artist, meta.license].filter(Boolean).join(', ');
  cap.innerHTML = `<a class="title" target="_blank" rel="noopener"></a>
    <div class="meta"><span class="chip"></span><span class="match"></span> · <a class="credit" target="_blank" rel="noopener"></a></div>`;
  const t = cap.querySelector('.title'); t.href = wiki; t.textContent = meta.article;
  cap.querySelector('.chip').style.background = toHex(hit.color);
  cap.querySelector('.match').textContent = exact
    ? `${toHex(hit.color)}, exactly`
    : `${toHex(hit.color)}, the nearest to ${toHex(art.color)}`;
  const cr = cap.querySelector('.credit'); cr.href = meta.page; cr.textContent = credit || 'Wikimedia Commons';
  cr.title = `${meta.file.replace(/_/g, ' ')} — ${credit}`;
  el.appendChild(cap);
  el.style.setProperty('--ih', art.Hh + 'px');
  el.style.setProperty('--cc', toHex(art.color));        // corners wear the color you picked
  art.W0 = W;
  art.el = el; cornerSize(art);
  for (const c of ['tl', 'tr', 'bl', 'br']) {
    const k = document.createElement('div');
    k.className = 'corner ' + c;
    k.addEventListener('pointerdown', (e) => resize(art, c, e));
    el.appendChild(k);
  }

  img.addEventListener('pointerdown', (e) => grab(art, e));
  img.addEventListener('contextmenu', (e) => { e.preventDefault(); closeMenu(); discard(art); });
  document.body.appendChild(el);
  art.el = el; art.img = img; art.ready = true; art.readyAt = performance.now();

  if (art.mode === 'auto' && art.state === 'auto') {
    const p = restingPlace(art); art.tx = p.x; art.ty = p.y;
  }
  if (art.restBeside) { const p = restingPlace(art); art.tx = p.x; art.ty = p.y; }
  if (art.state === 'placed') settle(art);
  if (art.pinOnReady) pin(art, false);
}

/* Where an image goes when there is no cursor to carry it (touch, keyboard). */
function restingPlace(art) {
  const pr = picker.getBoundingClientRect(), g = phone.matches ? 18 : 28, W = art.W, Hh = art.Hh + 34;
  const cx = (innerWidth - W) / 2, cy = (innerHeight - Hh) / 2;
  const opts = [
    { x: cx, y: pr.bottom + g }, { x: cx, y: pr.top - g - Hh },
    { x: pr.right + g, y: cy }, { x: pr.left - g - W, y: cy },
  ];
  // clamp each option into the viewport, then prefer the one that hides the least of itself behind the palette
  const ov = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  const placed = opts.map((o) => ({
    x: clamp(o.x, 8, Math.max(8, innerWidth - W - 8)),
    y: clamp(o.y, 8, Math.max(8, innerHeight - Hh - 8)),
  }));
  const hidden = (o) => ov(o.x, o.x + W, pr.left, pr.right) * ov(o.y, o.y + Hh, pr.top, pr.bottom);
  const best = placed.reduce((a, o) => (hidden(o) < hidden(a) ? o : a));
  return { x: best.x + art.piv.x, y: best.y + art.piv.y };
}

function settle(art) {
  art.state = 'placed';
  art.vs -= 0.9;                         // a small thud as it lands
  art.el && art.el.classList.add('placed');
}

/* Drop the carried image with a click anywhere off the palette. */
addEventListener('pointerdown', (e) => {
  if (!A || A.state !== 'carry' || e.button) return;   // right-click is handled by 'contextmenu'
  e.preventDefault(); e.stopPropagation();
  if (picker.contains(e.target)) {
    // A click on the palette puts the image down beside it, rather than leaving it stuck to the
    // cursor and starting a new pick. The next click on the palette picks a new color as usual.
    A.restBeside = true;
    if (A.ready) { const p = restingPlace(A); A.tx = p.x; A.ty = p.y; }
    else { A.tx = A.x; A.ty = A.y; }
  } else { A.tx = e.clientX; A.ty = e.clientY; }
  settle(A);
  // the click that puts it down also pins it
  if (A.ready) pin(A, false); else { A.droppedEarly = true; A.pinOnReady = true; }
}, true);

function grab(art, e) {
  if ((art !== A && !art.pinned) || art.state !== 'placed' || e.button) return;
  e.preventDefault();
  art.el.style.zIndex = ++zTop;          // bring to the front of the collage
  const down = { x: e.clientX, y: e.clientY, t: performance.now() };
  // re-anchor the pivot under the finger without a visual jump
  const r = art.img.getBoundingClientRect();
  const lx = (e.clientX - r.left) * (art.W / r.width), ly = (e.clientY - r.top) * (art.Hh / r.height);
  const dx = lx - art.piv.x, dy = ly - art.piv.y;
  art.piv = { x: lx, y: ly };
  art.x += dx * art.s; art.y += dy * art.s;
  art.rot = 0; art.s = 1;
  art.el.style.transformOrigin = `${lx}px ${ly}px`;
  art.off = { x: e.clientX - art.x, y: e.clientY - art.y };
  art.tx = art.x; art.ty = art.y;
  art.state = 'drag';
  art.el.classList.add('dragging');
  const img = art.img;
  img.setPointerCapture(e.pointerId);
  const move = (ev) => { art.tx = ev.clientX - art.off.x; art.ty = ev.clientY - art.off.y; };
  const up = (ev) => {
    img.removeEventListener('pointermove', move); img.removeEventListener('pointerup', up); img.removeEventListener('pointercancel', up);
    art.el.classList.remove('dragging');
    if (A === art || art.pinned) art.state = 'placed';
    // a click (not a drag) toggles pinning
    const still = Math.hypot(ev.clientX - down.x, ev.clientY - down.y) < 5 && performance.now() - down.t < 500;
    if (ev.type === 'pointerup' && still) {
      // the first click pins; a second click within a moment is a double-click and opens the menu
      const now = performance.now();
      if (art.lastClick && now - art.lastClick < 400) { art.lastClick = 0; openMenu(art, ev.clientX, ev.clientY); return; }
      art.lastClick = now;
      if (!art.pinned) pin(art);
    } else art.lastClick = 0;
  };
  img.addEventListener('pointermove', move); img.addEventListener('pointerup', up); img.addEventListener('pointercancel', up);
}

/* ══ collage: pinning ═══════════════════════════════════════════════════ */
function pin(art, press = true) {
  art.pinned = true;
  pinned.add(art);
  art.el.classList.add('pinned');
  art.img.title = 'Drag to move · drag a corner to resize · right-click to remove · double-click for more';
  if (press) art.vs -= 0.6;              // a little press as the tack goes in
}

/* Right-click (two-finger click) removes an image, pinned or not. */
function discard(art) {
  pinned.delete(art);
  art.pinned = false;
  retire(art);
  if (A === art) { A = null; droplet.style.opacity = 0; }
}

/* Get rid of the image you're still carrying, without putting it down:
   a two-finger swipe down, right-click or Esc fades it out where it is. */
function toss(art) {
  if (A !== art || art.state !== 'carry') return;
  discard(art);
}
const carrying = () => A && A.state === 'carry';
addEventListener('contextmenu', (e) => { if (carrying()) { e.preventDefault(); e.stopPropagation(); toss(A); } }, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && carrying()) toss(A); });
let swipe = 0, swipeT = 0;
addEventListener('wheel', (e) => {
  if (!carrying() || e.ctrlKey) { swipe = 0; return; }        // ctrlKey = pinch-zoom
  e.preventDefault();
  const now = performance.now();
  if (now - swipeT > 250) swipe = 0;                           // a fresh gesture
  swipeT = now;
  // fingers moving down, whichever way the Mac's scroll direction is set
  const down = e.webkitDirectionInvertedFromDevice ? -e.deltaY : e.deltaY;
  swipe = Math.max(0, swipe + down);
  if (swipe > 90) { swipe = 0; toss(A); }
}, { passive: false });

/* Double-click opens a small menu: the article, the image on Commons, copy its link. */
const menu = document.createElement('div');
menu.id = 'imgmenu';
menu.innerHTML = `<button data-act="article">Read the Wikipedia article</button>
  <button data-act="commons">View image on Wikimedia Commons</button>
  <button data-act="copy">Copy image link</button>`;
document.body.appendChild(menu);
let menuFor = null;

function openMenu(art, x, y) {
  menuFor = art;
  menu.classList.add('open');
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = clamp(x + 4, 8, innerWidth - w - 8) + 'px';
  menu.style.top = clamp(y + 4, 8, innerHeight - h - 8) + 'px';
}
function closeMenu() { menuFor = null; menu.classList.remove('open'); }

function copyText(t) {
  const ta = document.createElement('textarea');
  ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = 0;
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (_) {}
  ta.remove();
}

menu.addEventListener('pointerdown', (e) => e.stopPropagation());
menu.addEventListener('click', (e) => {
  const act = e.target.dataset && e.target.dataset.act, art = menuFor;
  closeMenu();
  if (!act || !art || !art.el) return;
  const link = (sel) => art.el.querySelector(sel).href;
  if (act === 'article') window.open(link('.title'), '_blank', 'noopener');
  if (act === 'commons') window.open(link('.credit'), '_blank', 'noopener');
  if (act === 'copy') copyText(link('.credit'));
});
addEventListener('pointerdown', (e) => { if (menuFor && !menu.contains(e.target)) closeMenu(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

/* Photo corners are 8mm at the image's first size and scale with it. */
const MM = 96 / 25.4;
function cornerSize(art) { art.el.style.setProperty('--cs', (8 * MM * art.W / art.W0).toFixed(2) + 'px'); }

/* Drag a photo corner of a pinned image to resize it; the opposite corner stays put. */
function resize(art, corner, e) {
  if (!art.pinned || art.state !== 'placed' || e.button) return;
  e.preventDefault(); e.stopPropagation();
  art.el.style.zIndex = ++zTop;
  // anchor to the opposite corner exactly where it is on screen, then stop any leftover motion
  const r = art.img.getBoundingClientRect();
  const right = corner[1] === 'r', bottom = corner[0] === 'b';
  const ox = right ? r.left : r.right, oy = bottom ? r.top : r.bottom;   // the fixed corner
  art.s = 1; art.vs = 0; art.rot = 0; art.vr = 0; art.vx = art.vy = 0;
  const ar = art.Hh / art.W, minW = 80;
  art.state = 'resize';
  art.el.classList.add('resizing');
  const k = e.currentTarget;
  k.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = right ? ev.clientX - ox : ox - ev.clientX;
    const dy = bottom ? ev.clientY - oy : oy - ev.clientY;
    const W = Math.max(minW, dx, dy / ar), Hh = W * ar, f = W / art.W;
    art.piv = { x: art.piv.x * f, y: art.piv.y * f };
    art.W = W; art.Hh = Hh;
    art.el.style.width = W + 'px';
    art.el.style.setProperty('--ih', Hh + 'px');
    cornerSize(art);
    art.el.style.transformOrigin = `${art.piv.x}px ${art.piv.y}px`;
    const nl = right ? ox : ox - W, nt = bottom ? oy : oy - Hh;
    art.x = art.tx = nl + art.piv.x; art.y = art.ty = nt + art.piv.y;
    art.vx = art.vy = 0;
  };
  const up = () => {
    k.removeEventListener('pointermove', move); k.removeEventListener('pointerup', up); k.removeEventListener('pointercancel', up);
    art.el.classList.remove('resizing');
    art.state = 'placed';
  };
  k.addEventListener('pointermove', move); k.addEventListener('pointerup', up); k.addEventListener('pointercancel', up);
}

/* ══ frame loop ═════════════════════════════════════════════════════════ */
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
let last = performance.now();

function frame(now) {
  const dt = Math.min(0.033, (now - last) / 1000); last = now;
  const a = A;
  if (a) step(a, now, dt);
  for (const p of pinned) if (p !== a) step(p, now, dt);
  drawThread(a, dt);
  requestAnimationFrame(frame);
}

function step(a, now, dt) {
  if (a.state === 'carry') { a.tx = mouse.x; a.ty = mouse.y; }

  // position: snappy while carried, a gentle glide when placing itself
  // critically damped (c = 2√k): follows smoothly and stops without overshooting
  const [k, c] = a.state === 'auto' ? [110, 21] : a.state === 'placed' ? [300, 35] : [420, 41];
  [a.x, a.vx] = spring(a.x, a.vx, a.tx, k, c, dt);
  [a.y, a.vy] = spring(a.y, a.vy, a.ty, k, c, dt);

  // no swinging: images stay flat while they move
  const held = a.state === 'carry' || a.state === 'drag' || a.state === 'auto';
  a.rot = 0; a.vr = 0;
  [a.lift, a.vl] = spring(a.lift, a.vl, held ? 1 : 0, 160, 24, dt);

  if (a.state === 'auto' && a.ready && Math.hypot(a.tx - a.x, a.ty - a.y) < 1.5 && Math.hypot(a.vx, a.vy) < 20) settle(a);

  // droplet: the chosen color, hanging from the cursor until the image blooms
  [a.dropS, a.vds] = spring(a.dropS, a.vds, a.failed ? 0 : 1, 260, 18, dt);
  const pr = picker.getBoundingClientRect();
  const overPalette = a.x > pr.left - 4 && a.x < pr.right + 4 && a.y > pr.top - 4 && a.y < pr.bottom + 4;
  const blooming = a.ready && now - a.readyAt > 120;
  const showDrop = !a.failed && (!a.ready || (overPalette && a.state !== 'placed') || !blooming);
  const pulse = a.ready ? 1 : 1 + 0.12 * Math.sin((now - a.born) / 140);
  if (a === A) {
    droplet.style.opacity = showDrop ? 1 : 0;
    droplet.style.transform = `translate(${a.x}px,${a.y}px) scale(${a.dropS * pulse})`;
  }

  if (!a.ready) return;

  // bloom: the image unfurls outward from its matching pixel
  [a.s, a.vs] = spring(a.s, a.vs, 1, 150, 15, dt);
  a.bloomT = Math.min(1, a.bloomT + dt / 0.75);
  const sh = 1 + 15 * a.lift;
  a.el.style.transform = `translate(${a.x - a.piv.x}px,${a.y - a.piv.y}px) rotate(${a.rot}deg) scale(${a.s})`;
  a.img.style.boxShadow = `0 ${sh}px ${3 + 3 * sh}px rgba(0,0,0,${0.09 + 0.09 * a.lift}), 0 0.5px 1.5px rgba(0,0,0,.1)`;
  if (a.bloomT < 1) {
    const diag = Math.hypot(Math.max(a.piv.x, a.W - a.piv.x), Math.max(a.piv.y, a.Hh - a.piv.y));
    const r = 7 / Math.max(a.s, 0.05) + easeOut(a.bloomT) * diag;
    a.img.style.clipPath = `circle(${r}px at ${a.piv.x}px ${a.piv.y}px)`;
  } else if (a.img.style.clipPath) {
    a.img.style.clipPath = '';
  }
}

/* An elastic strand of color, stretched between the palette and the droplet
   until it snaps — the moment of extraction. */
function drawThread(a, dt) {
  if (!a || !thread) { threadPath.setAttribute('d', ''); return; }
  const t = thread;
  let ex = a.x, ey = a.y;
  const d = Math.hypot(ex - t.ox, ey - t.oy);
  if (!t.snapped && (d > 95 || a.state === 'placed' || a.failed)) {
    t.snapped = true; t.fx = ex; t.fy = ey;
    if (d > 20) picker.animate([{ scale: 1 }, { scale: 0.988 }, { scale: 1 }],
      { duration: 260, easing: 'cubic-bezier(.3,.7,.4,1)' });
  }
  if (t.snapped) {
    t.retract = Math.min(1, t.retract + dt / 0.16);
    if (t.retract >= 1) { threadPath.setAttribute('d', ''); return; }
    const e = easeOut(t.retract);
    ex = t.fx + (t.ox - t.fx) * e; ey = t.fy + (t.oy - t.fy) * e;
  }
  const len = Math.hypot(ex - t.ox, ey - t.oy);
  if (len < 3) { threadPath.setAttribute('d', ''); return; }
  const nx = -(ey - t.oy) / len, ny = (ex - t.ox) / len;
  const stretch = Math.min(1, len / 95);
  const w0 = 5 - 2.5 * stretch, w1 = 4.5 - 2 * stretch, neck = Math.max(0.5, 3 - 2.6 * stretch);
  const mx = (t.ox + ex) / 2, my = (t.oy + ey) / 2;
  const f = (v) => v.toFixed(1);
  threadPath.setAttribute('d',
    `M${f(t.ox + nx * w0)},${f(t.oy + ny * w0)} Q${f(mx + nx * neck)},${f(my + ny * neck)} ${f(ex + nx * w1)},${f(ey + ny * w1)}` +
    `A${f(w1)},${f(w1)} 0 0 1 ${f(ex - nx * w1)},${f(ey - ny * w1)}` +
    `Q${f(mx - nx * neck)},${f(my - ny * neck)} ${f(t.ox - nx * w0)},${f(t.oy - ny * w0)}` +
    `A${f(w0)},${f(w0)} 0 0 1 ${f(t.ox + nx * w0)},${f(t.oy + ny * w0)}Z`);
  threadPath.setAttribute('fill', toHex(a.color));
}

requestAnimationFrame(frame);
})();
