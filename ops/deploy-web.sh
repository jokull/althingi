#!/usr/bin/env bash
# Run ON THE LAPTOP. Syncs the repo to the mac-mini, installs deps, (re)loads the launchd service for the web app.
# The service listens on 127.0.0.1 only; exposure through Cloudflare is a separate, deliberate step (WP7).
set -euo pipefail
cd "$(dirname "$0")/.."
# The mini is a copy, never a place to edit: on 2026-12-22 this rsync silently erased ingest fixes that existed only there.
# Each deploy leaves checksums behind; files that no longer match (or were added) stop the next one. Commit them here first,
# or throw them away on purpose with FORCE=1.
if [ "${FORCE:-0}" != 1 ]; then
  changed=$(ssh mac-mini "bash -s" <<'CHECK'
cd ~/Code/althingi 2>/dev/null && [ -f ../.althingi-deployed.sha256 ] || exit 0
shasum -a 256 -c ../.althingi-deployed.sha256 2>/dev/null | grep -v ': OK$' || true
find . -type f -not -path './node_modules/*' -not -path './.claude/*' | sort > /tmp/althingi-now.$$
cut -c67- ../.althingi-deployed.sha256 | sort | comm -13 - /tmp/althingi-now.$$ | sed 's/$/: ADDED/'
rm -f /tmp/althingi-now.$$
CHECK
)
  if [ -n "$changed" ]; then echo "edited on the mini since the last deploy:" >&2; echo "$changed" >&2; echo "nothing deployed; see ops/deploy-web.sh" >&2; exit 1; fi
fi
rsync -a --delete --exclude node_modules --exclude .git --exclude .claude --exclude 'fixtures/sample/lagasafn_allt.zip' ./ mac-mini:Code/althingi/
ssh mac-mini "bash -s" <<'REMOTE'
set -e
export PATH=$HOME/.bun/bin:/opt/homebrew/bin:$PATH
cd ~/Code/althingi && bun install --silent
find . -type f -not -path './node_modules/*' -not -path './.claude/*' -print0 | xargs -0 shasum -a 256 > ../.althingi-deployed.sha256
cp ops/com.jokull.althingi-web.plist ~/Library/LaunchAgents/
SVC=gui/$(id -u)/com.jokull.althingi-web
launchctl bootout "$SVC" 2>/dev/null || true
# bootout is asynchronous: wait until the service is really gone, then bootstrap with retries
for i in $(seq 1 15); do launchctl print "$SVC" >/dev/null 2>&1 || break; sleep 1; done
ok=0
for i in 1 2 3 4 5; do
  if launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.jokull.althingi-web.plist 2>/dev/null; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || { echo "FAILED to bootstrap the web service" >&2; exit 1; }
launchctl kickstart -k "$SVC"
# the deploy only counts as done when the site answers
for i in $(seq 1 20); do
  if curl -fsS -m 3 http://127.0.0.1:3050/healthz >/dev/null 2>&1; then echo "healthz ok"; exit 0; fi
  sleep 1
done
echo "web service did not become healthy" >&2; exit 1
REMOTE
echo "deployed; check: ssh mac-mini curl -s localhost:3050/healthz"
