#!/usr/bin/env python3
"""
Reverse Eyedropper — collection + color index builder.

Pipeline (each stage is cached, so the collection can grow incrementally):

  1. candidates   Titles of English Wikipedia *featured articles* (substantive,
                  reviewed articles). Cached in cache/featured.json.
  2. collect      For a random sample of those articles, take the article's lead
                  image (free-licensed only, via PageImages), then ask Commons for
                  a 500px thumbnail URL plus source + licensing metadata.
  3. pixels       Download that exact thumbnail (the same bytes the browser will
                  show; kept in cache/thumbs/), decode it, convert it to sRGB through
                  any embedded ICC profile (as browsers do), and store the set of
                  distinct opaque RGB values in cache/colors/<file-hash>.v2.npy.
  4. index        Merge every image's color set into 4096 shards keyed by the top
                  4 bits of each channel. A shard is a flat list of little-endian
                  uint16 pairs (local12, imageId), sorted, where local12 holds the
                  low 4 bits of r, g, b. A lookup for one color touches one shard.

Usage:
  python3 tools/build_index.py --add 150      # add ~150 more images, then rebuild
  python3 tools/build_index.py                # just rebuild the index from cache
  python3 tools/build_index.py --refresh      # re-extract every image's colors, then rebuild
  node tools/decode_chrome.js && python3 tools/build_index.py
                                              # optional: index exactly what Chrome displays
"""
import argparse, hashlib, html, io, json, os, random, re, sys, time, urllib.parse, urllib.request

import ssl

import numpy as np
from PIL import Image, ImageCms

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "cache")
DATA = os.path.join(ROOT, "data")
UA = "ReverseEyedropper/0.1 (small art experiment; color index builder)"
THUMB_W = 500
FORMAT_VERSION = 1
MAX_PER_COLOR = 32   # common colors are in hundreds of images; listing a random 32 keeps the index small

try:  # python.org builds on macOS ship without a CA bundle
    import certifi
    SSL_CTX = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    SSL_CTX = ssl.create_default_context()


_last = {}
# seconds between requests per host: be a gentle guest (upload.wikimedia.org throttles bulk thumbnail fetches)
MIN_GAP = {"upload.wikimedia.org": 4.0}


def get(url, params=None, retries=6):
    if params:
        url += "?" + urllib.parse.urlencode(params)
    for attempt in range(retries):
        host = urllib.parse.urlsplit(url).netloc
        time.sleep(max(0, _last.get(host, 0) + MIN_GAP.get(host, 1.0) - time.time()))
        _last[host] = time.time()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=40, context=SSL_CTX) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            if attempt == retries - 1:
                raise
            ra = getattr(e, "headers", None) and e.headers.get("Retry-After")
            wait = int(ra) if ra and ra.isdigit() else 5 * 2 ** attempt
            print(f"   retry in {wait}s ({e})", file=sys.stderr)
            time.sleep(wait)


def api(host, **params):
    params.update(format="json", formatversion=2, action="query")
    return json.loads(get(f"https://{host}/w/api.php", params))


# ── 1. candidates ────────────────────────────────────────────────────────────
def featured_titles():
    path = os.path.join(CACHE, "featured.json")
    if os.path.exists(path):
        return json.load(open(path))
    titles, cont = [], {}
    while True:
        d = api("en.wikipedia.org", list="categorymembers", cmtitle="Category:Featured articles",
                cmnamespace=0, cmlimit="max", **cont)
        titles += [m["title"] for m in d["query"]["categorymembers"]]
        if "continue" not in d:
            break
        cont = {"cmcontinue": d["continue"]["cmcontinue"]}
    json.dump(titles, open(path, "w"))
    print(f"   {len(titles)} featured articles")
    return titles


# ── 2. collect ───────────────────────────────────────────────────────────────
def clean(s, limit=160):
    s = re.sub(r"<[^>]+>", "", s or "")
    s = html.unescape(re.sub(r"\s+", " ", s)).strip()
    return s[:limit]


def lead_images(titles):
    """article title -> free lead-image filename (no 'File:' prefix)."""
    out = {}
    for i in range(0, len(titles), 50):
        d = api("en.wikipedia.org", titles="|".join(titles[i:i + 50]), prop="pageimages",
                piprop="name", pilicense="free", redirects=1)
        for p in d["query"].get("pages", []):
            if p.get("pageimage"):
                out[p["title"]] = p["pageimage"]
    return out


def commons_info(files):
    """filename -> metadata dict (only files that live on Commons)."""
    out = {}
    for i in range(0, len(files), 50):
        batch = ["File:" + f for f in files[i:i + 50]]
        d = api("commons.wikimedia.org", titles="|".join(batch), prop="imageinfo",
                iiprop="url|size|mime|extmetadata", iiurlwidth=THUMB_W)
        for p in d["query"].get("pages", []):
            ii = (p.get("imageinfo") or [None])[0]
            if not ii or p.get("missing"):
                continue
            if ii.get("mime") not in ("image/jpeg", "image/png", "image/svg+xml", "image/tiff", "image/webp"):
                continue
            if ii.get("width", 0) < 300 or ii.get("height", 0) < 200:
                continue
            em = ii.get("extmetadata", {})
            val = lambda k: (em.get(k) or {}).get("value", "")
            out[p["title"][5:].replace(" ", "_")] = {
                "thumb": ii["thumburl"], "w": ii["thumbwidth"], "h": ii["thumbheight"],
                "page": ii["descriptionurl"],
                "artist": clean(val("Artist")) or clean(val("Credit")) or "Unknown",
                "license": clean(val("LicenseShortName"), 60) or clean(val("UsageTerms"), 60),
                "licenseUrl": clean(val("LicenseUrl"), 200),
            }
    return out


# ── 3. pixels ────────────────────────────────────────────────────────────────
def key_for(url):
    return hashlib.sha1(url.encode()).hexdigest()[:16]


COLOR_VERSION = 3   # v3: sRGB through an embedded ICC profile, or a PNG's gAMA chunk, as browsers do
# When present, cache/colors/<key>.chrome.u32 (written by tools/decode_chrome.js) wins:
# those are the exact values Chrome puts on screen, rounding quirks included.
SRGB = ImageCms.createProfile("sRGB")
STATS = {"profiled": 0, "converted": 0, "failed": 0, "gamma": 0}


def thumb_bytes(url):
    """The thumbnail's bytes, downloaded once and kept so later pipeline changes need no refetch."""
    path = os.path.join(CACHE, "thumbs", key_for(url) + os.path.splitext(urllib.parse.urlsplit(url).path)[1].lower())
    if os.path.exists(path):
        return open(path, "rb").read()
    data = get(url)
    open(path, "wb").write(data)
    return data


def to_srgb(img):
    """Browsers color-manage images with an embedded profile before showing them,
    so the index must hold the converted values, not the raw ones."""
    icc = img.info.get("icc_profile")
    gamma = img.info.get("gamma") if img.format == "PNG" and "srgb" not in img.info else None
    if img.mode == "P":
        img = img.convert("RGBA")
    if not icc and gamma and abs(gamma - 1) > 1e-3:
        # gAMA only: decode with the file's power curve, re-encode with the sRGB curve
        STATS["gamma"] += 1
        lin = (np.arange(256) / 255.0) ** (1 / gamma)
        enc = np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
        lut = np.clip(np.round(enc * 255), 0, 255).astype(np.uint8).tolist()
        bands = img.getbands()
        return img.point([v for band in bands for v in (lut if band != "A" else range(256))])
    if not icc and img.mode != "CMYK":
        return img
    STATS["profiled"] += 1
    try:
        src = ImageCms.ImageCmsProfile(io.BytesIO(icc)) if icc else ImageCms.createProfile("sRGB")
        alpha = img.getchannel("A") if "A" in img.getbands() else None
        base = img.convert("RGB") if img.mode in ("RGBA", "LA", "I;16", "I", "F") else img
        out = ImageCms.profileToProfile(base, src, SRGB, outputMode="RGB",
                                        renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC)
        if alpha is not None:
            out.putalpha(alpha)
        STATS["converted"] += 1
        return out
    except Exception:  # noqa: BLE001  (unusual profile: keep raw values)
        STATS["failed"] += 1
        return img


def chrome_path(url):
    return os.path.join(CACHE, "colors", f"{key_for(url)}.chrome.u32")


def colors_path(url):
    return os.path.join(CACHE, "colors", f"{key_for(url)}.v{COLOR_VERSION}.npy")


def extract_colors(url):
    path = colors_path(url)
    if os.path.exists(path):
        return np.load(path)
    img = Image.open(io.BytesIO(thumb_bytes(url)))
    img.load()
    img = to_srgb(img)
    rgba = np.asarray(img.convert("RGBA"), dtype=np.uint32)
    opaque = rgba[..., 3] == 255          # translucent pixels render differently on white
    px = rgba[opaque]
    packed = (px[:, 0] << 16) | (px[:, 1] << 8) | px[:, 2]
    colors = np.unique(packed).astype(np.uint32)
    np.save(path, colors)
    return colors


# ── 4. index ─────────────────────────────────────────────────────────────────
def build_index(collection):
    shard_dir = os.path.join(DATA, "shards")
    os.makedirs(shard_dir, exist_ok=True)
    for f in os.listdir(shard_dir):
        os.remove(os.path.join(shard_dir, f))

    cols, ids, via_chrome = [], [], 0
    for i, item in enumerate(collection):
        cp = chrome_path(item["thumb"])
        if os.path.exists(cp):
            c = np.fromfile(cp, "<u4")
            via_chrome += 1
        else:
            c = np.load(colors_path(item["thumb"]))
        cols.append(c)
        ids.append(np.full(len(c), i, dtype=np.uint32))
    cols, ids = np.concatenate(cols), np.concatenate(ids)
    r, g, b = cols >> 16, (cols >> 8) & 255, cols & 255
    shard = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    local = ((r & 15) << 8) | ((g & 15) << 4) | (b & 15)
    # within each color, shuffle the images (repeatably) and keep the first MAX_PER_COLOR
    order = np.lexsort((np.random.default_rng(0).random(len(ids), dtype=np.float32), cols))
    sc = cols[order]
    first = np.flatnonzero(np.concatenate([[True], sc[1:] != sc[:-1]]))
    rank = np.arange(len(sc)) - np.repeat(first, np.diff(np.concatenate([first, [len(sc)]])))
    order = order[rank < MAX_PER_COLOR]
    order = order[np.lexsort((ids[order], local[order], shard[order]))]
    shard, local, ids = shard[order], local[order], ids[order]

    counts = np.bincount(shard, minlength=4096)
    bounds = np.concatenate([[0], np.cumsum(counts)])
    for s in np.nonzero(counts)[0]:
        a, z = bounds[s], bounds[s + 1]
        pairs = np.empty((z - a, 2), dtype="<u2")
        pairs[:, 0], pairs[:, 1] = local[a:z], ids[a:z]
        pairs.tofile(os.path.join(shard_dir, f"{s:03x}.bin"))

    distinct = len(np.unique(cols))
    manifest = {
        "version": FORMAT_VERSION,
        "built": time.strftime("%Y-%m-%d"),
        "thumbWidth": THUMB_W,
        "distinctColors": int(distinct),
        "decodedBy": {"chrome": via_chrome, "pillow": len(collection) - via_chrome},
        "shardCounts": counts.tolist(),
        "images": [{k: it[k] for k in ("article", "file", "thumb", "w", "h", "page", "artist", "license", "licenseUrl")}
                   for it in collection],
    }
    json.dump(manifest, open(os.path.join(DATA, "manifest.json"), "w"), separators=(",", ":"))
    print(f"   {len(collection)} images · {len(ids):,} entries · {distinct:,} distinct colors "
          f"({distinct / 2**24:.1%} of sRGB) · {np.count_nonzero(counts)} shards · "
          f"decoded by Chrome: {via_chrome}, by Pillow: {len(collection) - via_chrome}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--add", type=int, default=0, help="number of new articles to sample")
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--refresh", action="store_true", help="re-extract colors for every image (after a COLOR_VERSION change)")
    args = ap.parse_args()
    os.makedirs(os.path.join(CACHE, "colors"), exist_ok=True)
    os.makedirs(os.path.join(CACHE, "thumbs"), exist_ok=True)
    coll_path = os.path.join(CACHE, "collection.json")
    collection = json.load(open(coll_path)) if os.path.exists(coll_path) else []

    if args.add:
        print("1. featured articles")
        titles = featured_titles()
        seen_articles = {c["article"] for c in collection}
        seen_files = {c["file"] for c in collection}
        pool = [t for t in titles if t not in seen_articles]
        random.Random(args.seed).shuffle(pool)
        added = 0
        for i in range(0, len(pool), 100):
            if added >= args.add:
                break
            print(f"2. lead images, batch {i // 100 + 1}")
            leads = lead_images(pool[i:i + 100])
            info = commons_info(sorted(set(leads.values()) - seen_files))
            for article, f in leads.items():
                if added >= args.add or f not in info or f in seen_files:
                    continue
                item = {"article": article, "file": f, **info[f]}
                try:
                    n = len(extract_colors(item["thumb"]))
                except Exception as e:  # noqa: BLE001
                    print(f"   skip {f}: {e}")
                    continue
                collection.append(item)
                seen_files.add(f)
                added += 1
                print(f"3. [{len(collection):4d}] {n:7,} colors  {article}")
            json.dump(collection, open(coll_path, "w"), indent=1)

    if args.refresh:
        keep = []
        for i, item in enumerate(collection):
            try:
                n = len(extract_colors(item["thumb"]))
                keep.append(item)
                print(f"3. [{i + 1:4d}/{len(collection)}] {n:7,} colors  {item['article']}")
            except Exception as e:  # noqa: BLE001
                print(f"   skip {item['file']}: {e}")
        if len(keep) != len(collection):
            collection = keep
            json.dump(collection, open(coll_path, "w"), indent=1)
        print(f"   ICC/CMYK images: {STATS['profiled']}, converted {STATS['converted']}, failed {STATS['failed']}; "
              f"gAMA-only PNGs: {STATS['gamma']}")

    print("4. index")
    build_index(collection)


if __name__ == "__main__":
    main()
