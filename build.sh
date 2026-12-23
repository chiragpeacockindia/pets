#!/usr/bin/env bash
# Build CodexPets.app, optionally install it to /Applications and launch it.
#
#   ./build.sh                 build dist/CodexPets.app
#   ./build.sh --install       build + install to /Applications/CodexPets.app
#   ./build.sh --run           build + install + (re)launch the app
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="CodexPets"
BUNDLE_ID="com.chirag.codex-pets"
BUILD="$ROOT/build"
DIST="$ROOT/dist/${APP_NAME}.app"
DEST="/Applications/${APP_NAME}.app"

WANT_INSTALL=0
WANT_RUN=0
for arg in "$@"; do
  case "$arg" in
    --install) WANT_INSTALL=1 ;;
    --run) WANT_INSTALL=1; WANT_RUN=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

mkdir -p "$BUILD" "$ROOT/resources"

if [ ! -f "$ROOT/resources/AppIcon.icns" ]; then
  echo "==> drawing app icon"
  ICONSET="$BUILD/AppIcon.iconset"
  rm -rf "$ICONSET"
  swift "$ROOT/scripts/make-icon.swift" "$ICONSET" >/dev/null
  iconutil -c icns "$ICONSET" -o "$ROOT/resources/AppIcon.icns"
fi

echo "==> bundling web/overlay.ts"
bun build "$ROOT/web/overlay.ts" \
  --outfile "$BUILD/overlay.js" \
  --target browser --format iife --minify

echo "==> compiling Swift"
swiftc -O -swift-version 5 "$ROOT/src/main.swift" \
  -framework Cocoa -framework WebKit \
  -o "$BUILD/$APP_NAME"

echo "==> assembling ${APP_NAME}.app"
rm -rf "$DIST"
mkdir -p "$DIST/Contents/MacOS" "$DIST/Contents/Resources/web"
cp "$BUILD/$APP_NAME" "$DIST/Contents/MacOS/$APP_NAME"
cp "$ROOT/web/overlay.html" "$DIST/Contents/Resources/web/overlay.html"
cp "$BUILD/overlay.js" "$DIST/Contents/Resources/web/overlay.js"
cp "$ROOT/resources/AppIcon.icns" "$DIST/Contents/Resources/AppIcon.icns"

cat > "$DIST/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Codex Pets</string>
  <key>CFBundleDisplayName</key><string>Codex Pets</string>
  <key>CFBundleExecutable</key><string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSHumanReadableCopyright</key><string>Personal fan project for local use.</string>
</dict>
</plist>
PLIST
printf 'APPL????' > "$DIST/Contents/PkgInfo"

echo "==> signing (ad-hoc)"
codesign --force --deep --sign - "$DIST" >/dev/null

echo "built $DIST"

if [ "$WANT_INSTALL" = "1" ]; then
  echo "==> installing to $DEST"
  if [ "$WANT_RUN" = "1" ]; then
    pkill -x "$APP_NAME" >/dev/null 2>&1 || true
    sleep 0.4
  fi
  rm -rf "$DEST"
  ditto "$DIST" "$DEST"
  echo "installed $DEST"
fi

if [ "$WANT_RUN" = "1" ]; then
  open "$DEST"
  echo "launched $DEST"
fi
