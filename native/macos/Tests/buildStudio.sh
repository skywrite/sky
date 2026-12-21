#!/bin/sh
# The fixture and its helper are deliberately separate from the normal build and signature pin.
set -eu
umask 077
cd "$(dirname "$0")/.."
mkdir -p build/ModuleCache
compile() {
  app="build/$1.app"
  mkdir -p "$app/Contents/MacOS"
  cp Info.plist "$app/Contents/Info.plist"
  plutil -replace CFBundleIdentifier -string "org.skywrite.fixture.$1" "$app/Contents/Info.plist"
  plutil -replace CFBundleName -string "$2" "$app/Contents/Info.plist"
  plutil -replace CFBundleExecutable -string "$1" "$app/Contents/Info.plist"
  plutil -remove LSUIElement "$app/Contents/Info.plist"
  exe="$app/Contents/MacOS/$1"
  shift 2
  xcrun swiftc -swift-version 5 -parse-as-library -target "$(uname -m)-apple-macosx14.0" \
    -D ATLAS_STUDIO -D SKY_FOREGROUND -module-cache-path build/ModuleCache "$@" -o "$exe"
  codesign --force --sign - "$app"
  codesign --verify --strict "$app"
}
compile AtlasStudio "Atlas Studio" Tests/AtlasStudio.swift
compile StudioHelper "Studio Helper" Sources/*.swift
