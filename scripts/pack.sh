#!/usr/bin/env bash
# usage: scripts/pack.sh T3 path1 path2 ...
# Concatenates files into .pack/<name>.txt with headers, for pasting into a chat.
# Written to a file, not the clipboard: clip.exe can mangle characters like — and ×.
set -euo pipefail
name="$1"; shift
mkdir -p .pack
out=".pack/$name.txt"; : > "$out"
for f in "$@"; do
  printf '\n===== %s =====\n' "$f" >> "$out"
  cat "$f" >> "$out"
done
echo "wrote $out ($(wc -c < "$out") bytes)"