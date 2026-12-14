#!/bin/sh
# Rebuilds chardetng.wasm from ./chardetng (Rust) inside a container, so only Docker is needed.
set -e
cd "$(dirname "$0")"
docker run --rm -v "$PWD/chardetng:/src" -w /src rust:1-slim sh -c '
    rustup target add wasm32-unknown-unknown >/dev/null 2>&1
    cargo build --release --target wasm32-unknown-unknown
    cp target/wasm32-unknown-unknown/release/civkit_chardetng.wasm /src/out.wasm'
mv chardetng/out.wasm chardetng.wasm
ls -l chardetng.wasm
