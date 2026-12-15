#!/usr/bin/env python3
"""Compare Chrome's decoded colors (from tools/check_decode.js) with each index version.

For every sampled image: of the colors the index says the image contains, what
share does Chrome actually show? That is the share of exact matches the page can
confirm. usage: python3 tools/compare_decode.py <decodedDir>
"""
import glob, os, sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
dec_dir = sys.argv[1]
rows = []
for f in sorted(glob.glob(os.path.join(dec_dir, "*.u32"))):
    key = os.path.basename(f)[:-4]
    chrome = np.fromfile(f, "<u4")
    row = {"key": key}
    for ver, name in ((1, f"{key}.npy"), (2, f"{key}.v2.npy"), (3, f"{key}.v3.npy")):
        p = os.path.join(ROOT, "cache", "colors", name)
        if os.path.exists(p):
            idx = np.load(p)
            row[ver] = np.isin(idx, chrome, assume_unique=True).mean() if len(idx) else 1.0
    rows.append(row)

LABELS = {1: "v1 raw decode        ", 2: "v2 + ICC profiles    ", 3: "v3 + PNG gamma (Pillow)"}
for ver in (1, 2, 3):
    v = np.array([r[ver] for r in rows if ver in r])
    if not len(v):
        continue
    label = LABELS[ver]
    print(f"{label}: {len(v)} images · indexed colors confirmed by Chrome: mean {v.mean():.1%} · "
          f"images fully confirmed {np.mean(v >= 0.999):.0%} · images under 50% {np.mean(v < 0.5):.0%}")
both = [r for r in rows if 1 in r and 3 in r]
if both:
    changed = [r for r in both if abs(r[1] - r[3]) > 0.01]
    print(f"images whose agreement changed v1 → v3: {len(changed)}/{len(both)}")
