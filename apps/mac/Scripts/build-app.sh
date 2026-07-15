#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Prefer full Xcode (CLI tools alone cannot build ScreenCaptureKit apps).
if [[ -z "${DEVELOPER_DIR:-}" ]]; then
  for candidate in \
    "$HOME/Applications/Xcode-16.4.0.app/Contents/Developer" \
    "$HOME/Applications/Xcode.app/Contents/Developer" \
    /Applications/Xcode.app/Contents/Developer
  do
    if [[ -d "$candidate" ]]; then
      export DEVELOPER_DIR="$candidate"
      break
    fi
  done
fi

if [[ -n "${DEVELOPER_DIR:-}" ]]; then
  export SDKROOT="${SDKROOT:-$DEVELOPER_DIR/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk}"
  SWIFT="$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift"
  if [[ ! -x "$SWIFT" ]]; then
    SWIFT="$DEVELOPER_DIR/usr/bin/swift"
  fi
else
  SWIFT="$(command -v swift)"
fi

"$SWIFT" build -c release
BIN="$("$SWIFT" build -c release --show-bin-path)/Sutrana"
APP="$ROOT/Sutrana.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Sutrana"
cp "$ROOT/Resources/Info.plist" "$APP/Contents/Info.plist"
chmod +x "$APP/Contents/MacOS/Sutrana"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true

echo "Built $APP"
echo "Run with: open \"$APP\""
