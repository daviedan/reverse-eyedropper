# Reverse Eyedropper

Choose a color and pull out an image that contains it. Each image links to a Wikipedia article.

```
python3 -m http.server 8417      # then open http://localhost:8417
```

## How it works

**Collection.** `tools/build_index.py` samples English Wikipedia *featured articles* at random and takes each article's free-licensed lead image from Wikimedia Commons. For each image it records the article, the Commons file page, the author and the license (`data/manifest.json`).

**Exact pixels.** The builder downloads the same 500px Commons thumbnail that the page displays and keeps it in `cache/thumbs/`. It records every distinct fully opaque RGB value in that image as a browser shows it. It counts real pixels only: no dominant colors, no palettes, no binning.

"As a browser shows it" matters. A third of the collection has an embedded ICC color profile, and some PNGs have a gamma tag. Browsers convert both to sRGB, so the raw file values aren't what's on screen. The builder can decode in two ways:

- **Chrome (preferred):** `tools/decode_chrome.js` decodes every thumbnail in headless Chrome, exactly as the page does (draw to a canvas, read it back). The index then matches Chrome pixel for pixel.
- **Pillow (fallback, no browser needed):** converts through the ICC profile or the PNG gamma. About 98% of its colors match Chrome's; the gap is small rounding differences between color engines.

The page still checks every pixel in whatever browser it runs in, which covers Safari and Firefox too.

`tools/check_decode.js` and `tools/compare_decode.py` measure how well an index agrees with Chrome on a sample of images.

**Index.** All `(color, image)` pairs go into 4096 shards. A shard's key is the top 4 bits of each channel. Each shard is a sorted list of little-endian `uint16` pairs `(low 12 bits of the color, image id)`. Looking up one color fetches one small file and runs a binary search.

**Honesty.**
- If no image has the exact color, the page searches the shards for the nearest color (Euclidean RGB). It visits shards in order of their lower-bound distance, so the result really is the nearest.
- The browser then checks the pixel in the decoded image itself, because ICC profiles and JPEG decoders can shift a value.
- The caption states what was actually found: `#3A6F9C, exactly` or `#3A6F9D, the nearest to #3A6F9C`.
- The image unfolds outward from that pixel.

**Growing it.** The pipeline caches every step (`cache/`), so it fetches only new images:

```
python3 tools/build_index.py --add 500     # sample 500 more articles, rebuild shards
python3 tools/build_index.py --refresh     # re-extract colors from cached thumbnails
python3 tools/build_index.py               # rebuild shards from the cache only
```

To index exactly what Chrome displays, run the Chrome decode before the last step. The Node tools need `playwright-core` (`npm i playwright-core`) and Google Chrome installed (or set `CHROME=/path/to/chrome`):

```
NODE_PATH=./node_modules node tools/decode_chrome.js
python3 tools/build_index.py
```

Wikimedia's upload server throttles bulk thumbnail downloads. The builder waits 4 s between images and honors `Retry-After`, so expect about an hour per 600 new images.

Image ids are `uint16`, so one index holds up to 65,535 images.
