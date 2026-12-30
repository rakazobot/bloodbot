#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

export PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$HOME/.blood/bin:$PATH"
export BLOOD_CC="${BLOOD_CC:-/opt/homebrew/opt/llvm/bin/clang}"
export BLOOD_WASM_LD="${BLOOD_WASM_LD:-/opt/homebrew/opt/lld/bin/wasm-ld}"

rm -rf dist/js
mkdir -p dist/js
blood check
blood build --emit cdylib --target wasm32-unknown-unknown --opt z -o dist/surface.wasm

ui_web_js=$(find "$HOME/.cache/blood/v1/pkgs" -path "*/js/host.js" -print -quit)
ui_web_dir=$(dirname "$ui_web_js")
cp "$ui_web_dir"/*.js dist/js/
wgsl=$(find "$HOME/.cache/blood/v1/pkgs" -path "*/linux/shaders.wgsl.inc" -print -quit)
if [[ -n "$wgsl" ]]; then cp "$wgsl" dist/js/ui.wgsl; fi
chmod u+w dist/js/*
if [[ -f "../blood-bot/assets/icon.png" ]]; then
  cp "../blood-bot/assets/icon.png" dist/icon.png
fi
if [[ -f "../blood-bot/assets/icon-macos.png" ]]; then
  cp "../blood-bot/assets/icon-macos.png" dist/icon-macos.png
fi
cp index.html dist/index.html
cp llm-bridge.js dist/llm-bridge.js
cp _headers dist/_headers

ls -lh dist/surface.wasm
gzip -c dist/surface.wasm | wc -c | awk '{printf "Gzipped surface.wasm: %.2f KiB\n", $1/1024}'
