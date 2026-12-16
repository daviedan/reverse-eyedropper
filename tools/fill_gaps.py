#!/usr/bin/env python3
"""
Grow the collection toward the colors it is missing.

Draws candidates from Wikipedia categories that tend to be vivid, downloads their
lead images, and learns as it goes which categories add the most new colors. New
colors are weighted by how often the on-screen palette lands on them. Then it keeps
the best of what it downloaded.

  python3 tools/fill_gaps.py --try 1000 --keep 600
  NODE_PATH=... node tools/decode_chrome.js && python3 tools/build_index.py

Safe to stop and rerun: downloads and candidates are cached.
"""
import argparse, functools, json, math, os, random
import numpy as np
import build_index as B

B.get = functools.partial(B.get, retries=4)
B.MIN_GAP["en.wikipedia.org"] = 6.0   # its search endpoint throttles quickly
CATS = """Nudibranchia|Orchids|Iris (plant)|Hummingbirds|Parrots|Tree frogs|Poison dart frogs|Chameleons
Phosphate minerals|Copper minerals|Halide minerals|Gemstones|Quartz varieties|Sea anemones|Scleractinia|Jellyfish
Labridae|Pomacentridae|Pomacanthidae|Chaetodontidae|Morpho|Papilionidae|Lycaenidae|Dragonflies|Mantodea|Beetles
Kingfishers|Tanagers|Sunbirds|Birds-of-paradise|Turacos|Bee-eaters|Pheasants|Starlings|Geckos|Green snakes
Garden plants|Petunia|Primula|Lavandula|Passiflora|Cactaceae|Rhododendron|Fuchsia|Geranium|Gentianaceae
Bromeliaceae|Carnivorous plants|Ferns|Mosses|Tulips|Dahlia|Salvia|Allium|Clematis|Campanulaceae|Magnolia|Nymphaeaceae
Emission nebulae|Planetary nebulae|Supernova remnants|Aurora|Bioluminescence|Fluorescence|Lasers|Neon lighting|Fireworks
Light art|Stained glass|Pigments|Dyes|Glass art|Graffiti|Street art|Festivals in India|Carnivals|Textile arts|Kites
Hot springs|Glacial lakes|Lagoons|Glaciers|Underwater diving|Coral reefs|Cephalopods|Starfish|Mantis shrimp|Crabs
Fruit|Vegetables|Candy|Cocktails|Ice cream|Roller coasters|Nightclubs|Video game hardware|Toys|Balloons
Formula One cars|Sports cars|Motorcycles|Trams|Lighthouses|Skyscrapers|Fluorescent proteins|Protein domains|Fractals
Psychedelic art|Pop art|Posters|Abstract art|Color|Optical illusions""".replace("\n", "|").split("|")


def weights():
    """How densely a uniform drag across the hue/saturation/value palette hits each RGB color."""
    c = np.arange(1 << 24, dtype=np.uint32)
    r, g, b = (c >> 16).astype(np.float32), ((c >> 8) & 255).astype(np.float32), (c & 255).astype(np.float32)
    mx = np.maximum(np.maximum(r, g), b); mn = np.minimum(np.minimum(r, g), b)
    s = (mx - mn) / np.maximum(mx, 1)
    return 1 / (np.maximum(mx / 255, .2) ** 2 * np.maximum(s, .2))


def colors_of(item):
    cp = B.chrome_path(item["thumb"])
    return np.fromfile(cp, "<u4") if os.path.exists(cp) else B.extract_colors(item["thumb"])


def category_articles(cat, n=100):
    d = B.api("en.wikipedia.org", list="search", srsearch=f'deepcat:"{cat}"', srnamespace=0,
              srlimit=n, srsort="random", srprop="size")
    return [h["title"] for h in d["query"]["search"] if h["size"] >= 4000]   # skip stubs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--try", dest="tries", type=int, default=1000)
    ap.add_argument("--keep", type=int, default=600)
    ap.add_argument("--per-category", type=int, default=35)
    args = ap.parse_args()
    coll_path = os.path.join(B.CACHE, "collection.json")
    cand_path = os.path.join(B.CACHE, "gap_candidates.json")
    pool_path = os.path.join(B.CACHE, "gap_pool.json")
    coll = json.load(open(coll_path))
    cands = json.load(open(cand_path)) if os.path.exists(cand_path) else []
    W = weights(); total = float(W.sum())
    seen_a = {c["article"] for c in coll + cands}; seen_f = {c["file"] for c in coll + cands}

    if os.path.exists(pool_path):
        pool = json.load(open(pool_path))
    else:
        pool = {}
        for cat in CATS:
            try:
                pool[cat] = category_articles(cat)
            except Exception as e:  # noqa: BLE001
                print(f"   skip category {cat}: {e}", flush=True); continue
            print(f"   {cat}: {len(pool[cat])}", flush=True)
        json.dump(pool, open(pool_path, "w"))
    pool = {k: v for k, v in pool.items() if len(v) >= 5}

    have = np.zeros(1 << 24, bool)
    for it in coll + cands:
        have[colors_of(it)] = True
    ready = {k: [] for k in pool}; stat = {k: [0, 0.0] for k in pool}
    for it in cands:
        if it["category"] in stat:
            stat[it["category"]][0] += 1; stat[it["category"]][1] += it["gain"]

    while len(cands) < args.tries:
        live = [k for k in pool if (pool[k] or ready[k]) and stat[k][0] < args.per_category]
        if not live:
            break
        # try every category twice, then favor the ones that keep paying off
        t = sum(n for n, _ in stat.values()) + 1
        scale = max([g / n for n, g in stat.values() if n] or [1])
        cat = max(live, key=lambda k: math.inf if stat[k][0] < 2 else
                  stat[k][1] / stat[k][0] + 0.35 * scale * math.sqrt(math.log(t) / stat[k][0]))
        if not ready[cat]:
            batch, pool[cat] = pool[cat][:50], pool[cat][50:]
            try:
                leads = B.lead_images([a for a in batch if a not in seen_a])
                info = B.commons_info(sorted(set(leads.values()) - seen_f))
            except Exception as e:  # noqa: BLE001
                print(f"   {cat}: {e}", flush=True); continue
            ready[cat] = [{"article": a, "file": f, **info[f]} for a, f in leads.items() if f in info and info[f]["license"]]
            random.shuffle(ready[cat])
            continue
        it = ready[cat].pop()
        if it["file"] in seen_f or it["article"] in seen_a:
            continue
        seen_f.add(it["file"]); seen_a.add(it["article"])
        try:
            c = B.extract_colors(it["thumb"])
        except Exception as e:  # noqa: BLE001
            print(f"   skip {it['file']}: {e}", flush=True); continue
        gain = float(W[c[~have[c]]].sum()) / total
        have[c] = True
        stat[cat][0] += 1; stat[cat][1] += gain
        cands.append({**it, "category": cat, "gain": gain})
        json.dump(cands, open(cand_path, "w"))
        print(f"[{len(cands):4d}/{args.tries}] +{gain:.4%}  palette {float(W[have].sum()) / total:.2%}  {cat}: {it['article']}", flush=True)

    # keep the best: repeatedly take whichever candidate adds the most new color (lazy greedy)
    import heapq
    have[:] = False
    for it in coll:
        have[colors_of(it)] = True
    gain_of = lambda i: float(W[(lambda c: c[~have[c]])(colors_of(cands[i]))].sum())
    heap = [(-gain_of(i), i) for i in range(len(cands))]; heapq.heapify(heap)
    kept = []
    while heap and len(kept) < args.keep:
        _, i = heapq.heappop(heap); g = gain_of(i)
        if heap and g < -heap[0][0]:
            heapq.heappush(heap, (-g, i)); continue
        kept.append(cands[i]); have[colors_of(cands[i])] = True
    coll += [{k: v for k, v in it.items() if k not in ("category", "gain")} for it in kept]
    json.dump(coll, open(coll_path, "w"), indent=1)
    os.remove(cand_path); os.remove(pool_path)
    print(f"kept {len(kept)} of {len(cands)}; collection is now {len(coll)}", flush=True)


if __name__ == "__main__":
    main()
