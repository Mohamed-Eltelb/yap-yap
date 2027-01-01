#!/bin/sh
# Builds Yap Yap's macOS keyboard hook (keyhook.c) as yapyap-keys.dylib with Xcode's clang.
set -e
cd "$(dirname "$0")"
mkdir -p build
clang -dynamiclib -arch arm64 -O2 -Wall -Werror -mmacosx-version-min=13.0 \
  -framework ApplicationServices -framework Carbon -framework CoreFoundation \
  -o build/yapyap-keys.dylib keyhook.c
clang -dynamiclib -arch arm64 -O2 -Wall -Werror -fobjc-arc -mmacosx-version-min=13.0 \
  -framework ApplicationServices -framework AppKit -framework CoreFoundation \
  -o build/yapyap-ax.dylib axselection.m
