#!/usr/bin/env bash
# Push the site to the server. Usage:
#   TTB_HOST=deploy@<server-ip-or-hostname> deploy/deploy.sh
# Requires SSH key access for the deploy user and rsync on both ends.
set -euo pipefail

HOST="${TTB_HOST:?set TTB_HOST, e.g. TTB_HOST=deploy@203.0.113.10}"
DEST="${TTB_DEST:-/var/www/timetobrown/site}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$ROOT/site/library.json"

# Media first, then the shell + library, so the new library never points at
# files that haven't arrived yet. --delete removes songs dropped from site/media.
rsync -rlptvz --delete --chmod=D755,F644 "$ROOT/site/media/" "$HOST:$DEST/media/"
rsync -rlptvz --delete --chmod=D755,F644 --exclude media/ "$ROOT/site/" "$HOST:$DEST/"

echo "Deployed to $HOST:$DEST"
