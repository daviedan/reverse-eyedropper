#!/bin/bash
# Builds "Reverse Eyedropper.app" and copies it to ~/Applications (and a Desktop shortcut).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(dirname "$HERE")"
BUILD="$HERE/build"
APP="$BUILD/Reverse Eyedropper.app"

rm -rf "$BUILD"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web"

echo "Compiling…"
# universal: runs on Apple-chip and Intel Macs
# (Intel needs macOS 13+: the command line tools no longer ship Intel support libraries for 12)
swiftc -O -target arm64-apple-macos12  -o "$BUILD/ReverseEyedropper-arm64"  "$HERE/main.swift" -framework Cocoa -framework WebKit
swiftc -O -target x86_64-apple-macos13 -o "$BUILD/ReverseEyedropper-x86_64" "$HERE/main.swift" -framework Cocoa -framework WebKit
lipo -create -output "$APP/Contents/MacOS/ReverseEyedropper" "$BUILD/ReverseEyedropper-arm64" "$BUILD/ReverseEyedropper-x86_64"

echo "Making icon…"
swiftc -o "$BUILD/make_icon" "$HERE/make_icon.swift" -framework Cocoa
"$BUILD/make_icon" "$BUILD/icon.png"
ICONSET="$BUILD/AppIcon.iconset"; mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$BUILD/icon.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$BUILD/icon.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

echo "Copying web app + color index…"
cp "$REPO/index.html" "$REPO/app.js" "$APP/Contents/Resources/web/"
cp -R "$REPO/data" "$APP/Contents/Resources/web/data"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Reverse Eyedropper</string>
  <key>CFBundleDisplayName</key><string>Reverse Eyedropper</string>
  <key>CFBundleIdentifier</key><string>local.reverse-eyedropper</string>
  <key>CFBundleExecutable</key><string>ReverseEyedropper</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSMinimumSystemVersionByArchitecture</key><dict><key>arm64</key><string>12.0</string><key>x86_64</key><string>13.0</string></dict>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
PLIST

codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true

mkdir -p "$HOME/Applications"
rm -rf "$HOME/Applications/Reverse Eyedropper.app"
cp -R "$APP" "$HOME/Applications/"
ln -sfn "$HOME/Applications/Reverse Eyedropper.app" "$HOME/Desktop/Reverse Eyedropper"
# a zip to give to someone else (AirDrop, Google Drive, etc.)
( cd "$BUILD" && ditto -c -k --sequesterRsrc --keepParent "Reverse Eyedropper.app" "Reverse Eyedropper.zip" )
echo "Done: ~/Applications/Reverse Eyedropper.app (shortcut on your Desktop)"
echo "To share: $BUILD/Reverse Eyedropper.zip"
