#!/bin/bash
# Installs (or updates) FabricNest for the current user.
set -e
SRC="$(cd "$(dirname "$0")/../extension" && pwd)"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/com.fabricnest.panel"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$SRC/." "$DEST/"
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true
# Test builds are unsigned: Adobe apps load them only with this developer setting on.
for v in 10 11 12 13; do defaults write com.adobe.CSXS.$v PlayerDebugMode 1; done
killall cfprefsd 2>/dev/null || true
echo "FabricNest is installed. Restart Illustrator, then open Window > Extensions > FabricNest."
