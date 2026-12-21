#!/bin/sh
# Local development only. The owner builds and signs the helper separately from Sky.
set -eu
umask 077
cd "$(dirname "$0")"
app=build/SkyComputer.app
case "${1:-}" in
  "") set -- ;;
  --test-foreground) set -- -D SKY_FOREGROUND ;;
  *) echo "Usage: $0 [--test-foreground]" >&2; exit 2 ;;
esac
mkdir -p "$app/Contents/MacOS" build/ModuleCache
cp Info.plist "$app/Contents/Info.plist"
xcrun swiftc "$@" -swift-version 5 -parse-as-library -target "$(uname -m)-apple-macosx14.0" \
  -module-cache-path build/ModuleCache Sources/*.swift -o "$app/Contents/MacOS/SkyComputer"
codesign --force --sign - --identifier org.skywrite.computer "$app"
codesign --verify --strict -R '=identifier "org.skywrite.computer"' "$app"
shasum -a 256 "$app/Contents/MacOS/SkyComputer" | cut -d ' ' -f 1 > "$app.sha256"
