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
if [[ -z "$ui_web_js" ]]; then
  echo "error: ui.web js runtime not found in $HOME/.cache/blood/v1/pkgs" >&2
  exit 1
fi
ui_web_dir=$(dirname "$ui_web_js")
for f in "$ui_web_dir"/*.js; do
  base=$(basename "$f")
  case "$base" in
    *_test.js) continue ;;
  esac
  cp "$f" "dist/js/$base"
done
wgsl=$(find "$HOME/.cache/blood/v1/pkgs" -path "*/linux/shaders.wgsl.inc" -print -quit)
if [[ -n "$wgsl" ]]; then cp "$wgsl" dist/js/ui.wgsl; fi
chmod u+w dist/js/*
if [[ -f "../blood-bot/assets/icon.png" ]]; then
  cp "../blood-bot/assets/icon.png" dist/icon.png
fi
relay_url="${BLOODBOT_RELAY_URL:-}"
sed "s|__BLOODBOT_RELAY_URL__|${relay_url}|g" index.html > dist/index.html
cp llm-bridge.js dist/llm-bridge.js

ls -lh dist/surface.wasm
gzip -c dist/surface.wasm | wc -c | awk '{printf "Gzipped surface.wasm: %.2f KiB\n", $1/1024}'
