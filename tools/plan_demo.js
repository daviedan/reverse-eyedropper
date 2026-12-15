// Plans the demo's picks: which color, and whether it is clicked in the SV field, dragged on the hue slider, or typed.
// usage: node plan.js <solos.json> <seed> > plan.json
const fs = require('fs');
const solos = JSON.parse(fs.readFileSync(process.argv[2]));
const SEED = Number(process.argv[3]);
const W = 260, HH = 190; // SV field and hue slider sizes in CSS px
const ALL = { 295: [70, 110], 802: [0, 20], 103: null, 491: [25, 45], 632: [255, 320], 407: [215, 240] };
const TARGETS = (process.env.ORDER || '295,802,103,491,632,407').split(',').map((i) => [Number(i), ALL[i]]);
const FIRST = { 103: 0x142460 };
const hsv2rgb = (h, s, v) => { const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; const [r, g, b] = [f(5), f(3), f(1)].map((x) => Math.round(x * 255)); return (r << 16) | (g << 8) | b; };
const rgb2hsv = (c) => { let r = (c >> 16) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255; const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b); let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx]; };
let s = SEED >>> 0; const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const H0 = rnd() * 360;
const cands = TARGETS.map(([id, hr]) => solos[id].filter(([c]) => { if (!hr) return true; const h = rgb2hsv(c)[0]; return h >= hr[0] && h <= hr[1]; }).slice(0, 1500).map(([c]) => c)).map((l, i) => { const f = FIRST[TARGETS[i][0]]; return f ? [f, ...l.filter((c) => c !== f)] : l; });
const TOL = 0.25, STEP = 0.5;
const rank = cands.map((l) => new Map(l.map((c, i) => [c, i])));
function svAim(k, H) {
  let bestA = null;
  for (let y = 6; y <= HH - 6; y += STEP) for (let x = 6; x <= W - 6; x += STEP) {
    const c = hsv2rgb(H, x / W, 1 - y / HH), r = rank[k].get(c);
    if (r === undefined || (bestA && r >= bestA.r)) continue;
    let ok = true;
    for (const dx of [-TOL, TOL]) for (const dy of [-TOL, TOL]) if (hsv2rgb(H, (x + dx) / W, 1 - (y + dy) / HH) !== c) ok = false;
    if (ok) bestA = { r, c, fx: x / W, fy: y / HH, state: [H, x / W, 1 - y / HH] };
  }
  return bestA;
}
function hueAim(k, S, V) {
  let bestA = null;
  for (let x = 8; x <= W - 8; x += 0.05) {
    const c = hsv2rgb((x / W) * 360, S, V), r = rank[k].get(c);
    if (r === undefined || (bestA && r >= bestA.r)) continue;
    if (hsv2rgb(((x - 0.2) / W) * 360, S, V) !== c || hsv2rgb(((x + 0.2) / W) * 360, S, V) !== c) continue;
    bestA = { r, c, fx: x / W, state: [(x / W) * 360, S, V] };
  }
  return bestA;
}
let best = null;
function dfs(k, state, steps, ptr) {
  if (k === TARGETS.length) { if (!best || ptr > best.ptr) best = { ptr, steps: steps.slice() }; return; }
  if (best && ptr + (TARGETS.length - k) <= best.ptr) return;
  const [H, S, V] = state, opts = [];
  const a1 = svAim(k, H); if (a1) opts.push({ mode: 'sv', ...a1 });
  const a2 = hueAim(k, S, V); if (a2) opts.push({ mode: 'hue', ...a2 });
  for (const o of opts) { steps.push(o); dfs(k + 1, o.state, steps, ptr + 1); steps.pop(); }
  // typed: try the best few colors, prefer ones that let the next pick be a pointer pick
  for (const c of cands[k].slice(0, k + 1 < TARGETS.length ? 150 : 1)) {
    const st = rgb2hsv(c); const nx = k + 1 < TARGETS.length;
    const ok = !nx || hueAim(k + 1, st[1], st[2]) || svAim(k + 1, st[0]);
    if (!ok && c !== cands[k][0]) continue;
    steps.push({ mode: 'hex', c, state: st }); dfs(k + 1, st, steps, ptr); steps.pop();
    if (ok) break;
  }
}
dfs(0, [H0, 0.62, 0.78], [], 0);
console.error('H0', H0.toFixed(1), 'pointer picks', best && best.ptr);
console.log(JSON.stringify(best.steps.map((o, i) => ({ id: TARGETS[i][0], mode: o.mode, hex: o.c.toString(16).padStart(6, '0').toUpperCase(), fx: o.fx, fy: o.fy })), null, 1));
if (process.env.DBG) { let hits = 0, rob = 0; const H = H0; for (let y = 6; y <= HH - 6; y += 0.5) for (let x = 6; x <= W - 6; x += 0.5) { const c = hsv2rgb(H, x / W, 1 - y / HH); if (rank[0].has(c)) { hits++; let ok = 0; for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) ok += hsv2rgb(H, (x + dx) / W, 1 - (y + dy) / HH) === c; if (ok === 4) rob++; } } console.error('hits', hits, 'robust@.25', rob, 'cands0', cands[0].length); }
