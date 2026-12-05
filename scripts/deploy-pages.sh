#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[1/4] Building static app bundle (dist-app)..."
npm run build:app

echo "[2/4] Stripping sourcemaps & adding .nojekyll / LICENSE..."
find dist-app -name "*.map" -delete
touch dist-app/.nojekyll
cp LICENSE dist-app/LICENSE

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

cp -R dist-app/. "$TMP_DIR"/

echo "[3/4] Preparing clean single-commit bundle..."
cd "$TMP_DIR"
git init -b main >/dev/null
git config user.name "bartbit00"
git config user.email "bartbit00@users.noreply.github.com"
git add -A
git commit -m "deploy: static chart app bundle" >/dev/null

echo "[4/4] Pushing bundle to bartbit00/crypto-chart (main)..."
git push -f https://github.com/bartbit00/crypto-chart.git main

echo "Deployed! Live URL: https://bartbit00.github.io/crypto-chart/"
