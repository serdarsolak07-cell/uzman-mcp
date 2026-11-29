#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
NAME="uzman-mcp-$VERSION"
OUT="${1:-dist}"
mkdir -p "$OUT"

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/$NAME"

rsync -a \
  --exclude node_modules \
  --exclude data \
  --exclude dist \
  --exclude '.git' \
  --exclude '.capy-managed.json' \
  --exclude '*.log' \
  ./ "$STAGE/$NAME/"

mkdir -p "$STAGE/$NAME/data/profiles"
cat > "$STAGE/$NAME/data/profiles/.gitkeep" <<'EOF'
EOF

(cd "$STAGE" && zip -qr "$NAME.zip" "$NAME")
mv "$STAGE/$NAME.zip" "$OUT/$NAME.zip"

echo "Paket hazır: $OUT/$NAME.zip ($(du -h "$OUT/$NAME.zip" | cut -f1))"
echo "İçerik doğrulaması:"
unzip -l "$OUT/$NAME.zip" | tail -n +4 | head -n -2 | awk '{print "  " $4}' | grep -v '^  $' | head -30
