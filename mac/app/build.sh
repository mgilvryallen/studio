#!/bin/bash
# Builds "Tune Studio.app" from TuneStudio.swift, with a copy of the Studio page inside for offline use.
#   bash mac/app/build.sh            build into mac/app/build/
#   bash mac/app/build.sh --install  also copy it to /Applications and to iCloud Drive › Tune Studio › App,
#                                    where the other Mac can drag it into Applications
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
OUT="$HERE/build"; APP="$OUT/Tune Studio.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web"
swiftc -O -target arm64-apple-macos12 -o "$OUT/TuneStudio-arm64" "$HERE/TuneStudio.swift" -framework Cocoa -framework WebKit
swiftc -O -target x86_64-apple-macos12 -o "$OUT/TuneStudio-x86_64" "$HERE/TuneStudio.swift" -framework Cocoa -framework WebKit
lipo -create -output "$APP/Contents/MacOS/TuneStudio" "$OUT/TuneStudio-arm64" "$OUT/TuneStudio-x86_64"
rm -f "$OUT"/TuneStudio-arm64 "$OUT"/TuneStudio-x86_64
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
cp "$ROOT/index.html" "$ROOT/manifest.webmanifest" "$APP/Contents/Resources/web/"
cp -R "$ROOT/fonts" "$ROOT/icons" "$APP/Contents/Resources/web/"
# icon from icons/icon-512.png
IS="$OUT/AppIcon.iconset"; rm -rf "$IS"; mkdir -p "$IS"
for s in 16 32 128 256 512; do
  sips -z $s $s "$ROOT/icons/icon-512.png" --out "$IS/icon_${s}x${s}.png" >/dev/null
  d=$((s*2)); [ $d -le 512 ] && sips -z $d $d "$ROOT/icons/icon-512.png" --out "$IS/icon_${s}x${s}@2x.png" >/dev/null
done
cp "$ROOT/icons/icon-512.png" "$IS/icon_256x256@2x.png"
iconutil -c icns "$IS" -o "$APP/Contents/Resources/AppIcon.icns"; rm -rf "$IS"
codesign --force --deep -s - "$APP"
echo "built $APP"
if [ "${1:-}" = "--install" ]; then
  rm -rf "/Applications/Tune Studio.app"; cp -R "$APP" /Applications/
  ICLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Tune Studio/App"
  mkdir -p "$ICLOUD"; rm -rf "$ICLOUD/Tune Studio.app"; cp -R "$APP" "$ICLOUD/"
  echo "installed in /Applications and copied to iCloud Drive › Tune Studio › App"
fi
