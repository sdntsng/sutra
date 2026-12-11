#!/usr/bin/env bash
# Build Sutra.app from the Swift package.
#   ./Scripts/build-app.sh            build ./Sutra.app
#   ./Scripts/build-app.sh --install  also copy it to /Applications and open it
#   ./Scripts/build-app.sh --zip      also write ./Sutra.zip (for a GitHub release)
# Set SUTRA_VERSION to stamp a version other than the one in Info.plist.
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
BIN="$("$SWIFT" build -c release --show-bin-path)/Sutra"
APP="$ROOT/Sutra.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Sutra"
cp "$ROOT/Resources/Info.plist" "$APP/Contents/Info.plist"
chmod +x "$APP/Contents/MacOS/Sutra"

if [[ -n "${SUTRA_VERSION:-}" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${SUTRA_VERSION#v}" "$APP/Contents/Info.plist"
fi

# Ad-hoc signature: enough to run locally. macOS ties the Screen Recording
# grant to this signature, so a rebuilt app has to be granted again.
codesign --force --deep --sign - --identifier ai.sutra.app "$APP" >/dev/null 2>&1 || true

echo "Built $APP"

for arg in "$@"; do
  case "$arg" in
    --zip)
      rm -f "$ROOT/Sutra.zip"
      ditto -c -k --keepParent "$APP" "$ROOT/Sutra.zip"
      echo "Wrote $ROOT/Sutra.zip"
      ;;
    --install)
      pkill -x Sutra 2>/dev/null || true
      rm -rf /Applications/Sutra.app
      cp -R "$APP" /Applications/Sutra.app
      open /Applications/Sutra.app
      echo "Installed and opened /Applications/Sutra.app"
      ;;
  esac
done

if [[ $# -eq 0 ]]; then
  echo "Run with: open \"$APP\"   (or re-run with --install)"
fi
