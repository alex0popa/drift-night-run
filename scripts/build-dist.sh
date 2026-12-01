#!/usr/bin/env sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd -- "$ROOT_DIR"

rm -rf dist
mkdir -p dist
cp -R index.html src styles _headers dist/
find dist -name '.DS_Store' -delete

echo "dist/ ready for deploy ($(find dist -type f | wc -l | tr -d ' ') files)."
