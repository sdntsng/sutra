#!/usr/bin/env bash
# CLI install of Sequoia-compatible Xcode (16.4).
# App Store "latest" Xcode often requires macOS 26+ — wrong for Sequoia 15.x.
set -euo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"

if ! command -v xcodes >/dev/null; then
  echo "Installing xcodes to ~/.local/bin ..."
  mkdir -p "$HOME/.local/bin" /tmp/xcodes-dl
  cd /tmp/xcodes-dl
  curl -fsSL -o xcodes.zip https://github.com/XcodesOrg/xcodes/releases/download/2.0.3/xcodes.zip
  unzip -o xcodes.zip
  cp xcodes "$HOME/.local/bin/xcodes"
  chmod +x "$HOME/.local/bin/xcodes"
fi

if ! command -v aria2c >/dev/null; then
  brew install aria2
fi

mkdir -p "$HOME/Applications"

echo "macOS $(sw_vers -productVersion) — installing Xcode 16.4 into ~/Applications"
echo "Sign in with your free Apple ID when prompted (developer.apple.com)."
echo

xcodes install 16.4 \
  --directory "$HOME/Applications" \
  --no-superuser \
  --aria2 "$(command -v aria2c)" \
  --empty-trash \
  --update \
  --select

# Point tools at this Xcode without sudo when possible
DEV="$HOME/Applications/Xcode-16.4.0.app/Contents/Developer"
# Exact folder name varies; find it:
APP="$(ls -d "$HOME/Applications"/Xcode*.app 2>/dev/null | sort -V | tail -1)"
if [[ -z "${APP:-}" ]]; then
  echo "Xcode app not found under ~/Applications after install."
  exit 1
fi
DEV="$APP/Contents/Developer"

echo "Installed: $APP"
echo
echo "Select toolchain (needs your password once):"
echo "  sudo xcode-select -s \"$DEV\""
echo "  sudo xcodebuild -license accept"
echo "  sudo xcodebuild -runFirstLaunch"
echo
echo "Then build Sutrana:"
echo "  cd $(cd "$(dirname "$0")/.." && pwd) && ./Scripts/build-app.sh"
