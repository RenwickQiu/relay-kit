#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
exec node client/browser_launcher.mjs
