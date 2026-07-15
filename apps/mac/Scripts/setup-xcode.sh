#!/usr/bin/env bash
# Run after Xcode.app is installed from the Mac App Store.
set -euo pipefail

if [[ ! -d /Applications/Xcode.app ]]; then
  echo "Xcode.app not found in /Applications."
  echo "Install from: open \"macappstore://apps.apple.com/app/xcode/id497799835\""
  exit 1
fi

echo "Selecting Xcode developer directory..."
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer

echo "Accepting license..."
sudo xcodebuild -license accept

echo "Running first launch..."
sudo xcodebuild -runFirstLaunch

echo "Toolchain:"
xcodebuild -version
xcrun --show-sdk-path
swift --version | head -1

echo "Building Sutrana..."
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
chmod +x Scripts/build-app.sh
./Scripts/build-app.sh

echo "Done. Launch with: open \"$ROOT/Sutrana.app\""
