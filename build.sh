#!/bin/bash
# build.sh - Build and Package SweetClocker Module
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

echo "==> Running Rust unit tests (scctl)..."
cargo test --manifest-path native/scctl/Cargo.toml

echo "==> Cross-compiling native scctl (aarch64-unknown-linux-musl)..."
cargo zigbuild --manifest-path native/scctl/Cargo.toml --release --target aarch64-unknown-linux-musl

SCCTL_BIN="native/scctl/target/aarch64-unknown-linux-musl/release/scctl"
if [ ! -f "$SCCTL_BIN" ]; then
  echo "Error: compiled binary not found at $SCCTL_BIN"
  exit 1
fi

mkdir -p bin/arm64-v8a
cp "$SCCTL_BIN" bin/arm64-v8a/scctl
chmod 0755 bin/arm64-v8a/scctl

if [ ! -d "node_modules" ] || [ -n "${CI:-}" ]; then
  echo "==> Installing Node.js dependencies..."
  npm ci
fi

echo "==> Running TypeScript typecheck..."
npm run typecheck

echo "==> Running Vitest suite..."
npm test

echo "==> Building WebUI with Vite..."
npm run build

echo "==> Packaging flashable module..."
node scripts/package-module.mjs

VER=$(grep '^version=' module.prop | cut -d= -f2 | tr -d '\r')
ZIP_NAME="SweetClocker-${VER}.zip"
ls -lh "$ZIP_NAME"
unzip -l "$ZIP_NAME"
