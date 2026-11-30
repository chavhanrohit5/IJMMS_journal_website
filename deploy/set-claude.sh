#!/usr/bin/env bash
# Connects Claude (Anthropic API) to the article editor's "Arrange with Claude" import, for BOTH journals.
# Nothing you type is shown; the key goes only into /opt/journal/.env.ms and .env.ls (root/journal only).
#   sudo bash deploy/set-claude.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }
read -rs -p "Anthropic API key (starts with sk-ant-; nothing shows while you type): " KEY; echo
[[ "$KEY" =~ ^sk-ant-[A-Za-z0-9_-]+$ ]] || { echo "That does not look like an Anthropic API key; nothing changed."; exit 1; }
for J in ms ls; do
  ENVF=/opt/journal/.env.$J
  [ -f "$ENVF" ] || { echo "Skipping $J: $ENVF not found"; continue; }
  KEY="$KEY" F="$ENVF" python3 - <<'PY'
import os, re
f = os.environ['F']; s = open(f).read(); v = '"' + os.environ['KEY'] + '"'
if re.search(r'(?m)^ANTHROPIC_API_KEY=', s): s = re.sub(r'(?m)^ANTHROPIC_API_KEY=.*$', lambda m: 'ANTHROPIC_API_KEY=' + v, s)
else: s = s.rstrip('\n') + '\nANTHROPIC_API_KEY=' + v + '\n'
open(f, 'w').write(s)
PY
  chmod 600 "$ENVF"; chown journal:journal "$ENVF"; systemctl restart journal@$J
  echo "journal@$J: Claude connected, restarted."
done
unset KEY
echo "Done. Admin > edit an article > Import manuscript > 'Arrange with Claude' is now available."
