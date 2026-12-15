import json, hashlib, os, sys, colorsys
import numpy as np
from PIL import Image
m = json.load(open('data/manifest.json'))
key = lambda u: hashlib.sha1(u.encode()).hexdigest()[:16]
sets = [np.fromfile(f'cache/colors/{key(x["thumb"])}.chrome.u32', dtype='<u4') & 0xFFFFFF for x in m['images']]
u, cnt = np.unique(np.concatenate(sets), return_counts=True)
solo = set(u[cnt == 1].tolist())
out = {}
for i in map(int, sys.argv[2:]):
    p = [f for f in os.listdir('cache/thumbs') if f.startswith(key(m['images'][i]['thumb']))][0]
    a = np.asarray(Image.open('cache/thumbs/' + p).convert('RGB')).reshape(-1, 3).astype(np.uint32)
    cu, cc = np.unique((a[:, 0] << 16) | (a[:, 1] << 8) | a[:, 2], return_counts=True)
    freq = dict(zip(cu.tolist(), cc.tolist()))
    rows = []
    for c in set(sets[i].tolist()) & solo:
        h, s, v = colorsys.rgb_to_hsv((c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255)
        rows.append([c, round(freq.get(c, 1) * (0.3 + s) * (0.3 + v), 3)])
    rows.sort(key=lambda r: -r[1]); out[i] = rows
json.dump(out, open(sys.argv[1], 'w'))
print({k: len(v) for k, v in out.items()})
