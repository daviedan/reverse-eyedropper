# Reverse Eyedropper: collage edition

A fork of [polymathematics/reverse-eyedropper](https://github.com/polymathematics/reverse-eyedropper) that lets you pin images and build a collage, plus a small Mac app so it can live on your desktop.

## How to play

| To do this | Do this |
|---|---|
| Pick a color | Drag in the palette or along the rainbow slider, or type a hex code and press Enter |
| Put the image down | It follows your mouse. Click anywhere to pin it there, or click the palette to pin it beside the palette |
| Throw it away before putting it down | Swipe down with two fingers, right-click, or press Esc. It fades away where it is |
| Move an image | Drag it |
| Pinned images | Triangles in the color you picked mark the corners, and the image stays when you pick a new color. An image placed from a typed hex code isn't pinned until you click it |
| Resize a pinned image | Drag one of its corners |
| Remove an image | Right-click it (two-finger click on a trackpad) |
| More options | Double-click an image to read its Wikipedia article, view it on Wikimedia Commons, or copy its link |
| Bring back an image you lost | ⌘Z. It comes back where it was, pinned. Press again to go further back |
| Start over | ⌘R |

## The Mac app

```
desktop/build.sh
```

This builds `Reverse Eyedropper.app`, installs it in `~/Applications` and puts a shortcut on your Desktop. You only need the Xcode command line tools (`xcode-select --install`). The app serves the page from inside itself, so there's no server to run, but it needs to be online to load the images from Wikimedia. Run the script again after you change the code.

---

*The original README follows.*

# Reverse Eyedropper

I made a reverse eyedropper! Instead of pulling colors out of images, it pulls images out of colors.

Pick a color and it finds a Wikipedia image with that color in it. Drag the image wherever you want and click the title to read the Wikipedia article. Pick another color and you get another image.

[Try it here](https://jakeweber.net/reverse-eyedropper.html)

[![Jackie Robinson, pulled out of the navy blue in his cap](https://jakeweber.net/images/reverse-eyedropper/preview.jpg)](https://jakeweber.net/reverse-eyedropper.html)

## Run it yourself

There's nothing to install besides Python. Download the repo, open a terminal in the folder, and run:

```
python3 -m http.server 8417
```

Then go to http://localhost:8417. You need to be online, since the images load from Wikimedia.

## How it works

There are 1,873 images in here right now. Most come from Wikipedia's featured articles, which are the ones its editors consider the best on the site. The other 596 come from articles about colorful things, like orchids, reef fish, and neon signs.

I went through every pixel of every image ahead of time and wrote down which colors are in it. That came out to about 6.4 million colors, or 38% of all the colors a screen can show. When you pick a color, the site looks it up in that list and picks randomly from the images that have it.

About two thirds of the time there's an exact match. The rest of the time you get the closest color I have. The caption tells you which one you got:

- `#142460, exactly`
- `#3D5198, the nearest to #3D5199`

The image also grows out of the exact pixel that matched, so you can see where your color came from.

The list of colors is split into 4,096 small files in `data/shards`, grouped by similar colors. That way your browser only downloads the little piece it needs and not all 188 MB.

## Add more images

You'll need Python with `numpy`, `pillow` and `certifi`:

```
pip install numpy pillow certifi
python3 tools/build_index.py --add 500
```

This grabs 500 random featured articles, downloads their main images, and rebuilds the list of colors. It takes a little under an hour because Wikimedia limits how fast you can download.

**Heads up:** the images I downloaded are too big to keep in this repo. If you run this on a fresh copy, it starts a new collection and replaces my 1,873 images with yours.

Some images have color settings baked in that make a browser show them slightly differently than Python does. Python gets about 98% of the colors right by itself. If you want all of them, have Chrome read the colors and then rebuild:

```
npm i playwright-core
NODE_PATH=./node_modules node tools/decode_chrome.js
python3 tools/build_index.py
```

## Image credits

The images belong to the people who made them, and each has its own license. The caption under every image credits the artist and links to the original on Wikimedia Commons. The full list is in `data/manifest.json`.
