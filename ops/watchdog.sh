#!/usr/bin/env bash
# Every 15 min (launchd). Alerts via ops/alert.sh: a lasting problem once per 24 h, a returning one at most once per 6 h.
#   ingest:  stuck run, texts passed over, missed poll/nightly/weekly, blocked. An idle crawler is not a problem.
#   web:     /healthz not OK
#   disk:    < 8 GB free
#   backup:  no good backup for 36 h, or the public archive not replaced for 33 days
set -uo pipefail
export PATH=$HOME/.bun/bin:/opt/homebrew/bin:/opt/homebrew/opt/postgresql@17/bin:$PATH
DIR=$(cd "$(dirname "$0")" && pwd)
set -a; . "$HOME/althingi/.env"; set +a
STATE=$HOME/althingi/watchdog; mkdir -p "$STATE"
now=$(date +%s)
alert() {  # kind, message
  local f="$STATE/$1"; local last=0; [ -f "$f" ] && last=$(cat "$f")
  if [ $((now - last)) -ge 86400 ]; then ${ALERT_CMD:-"$DIR/alert.sh"} "$2" && echo "$now" > "$f"; fi
}
clear() {  # one good check does not forget the last alert: a flapping problem would be reported on every flap
  local f="$STATE/$1"
  if [ -f "$f" ] && [ $((now - $(cat "$f"))) -ge 21600 ]; then rm -f "$f"; fi
}

# ingest: the checks live in src/schedule.ts (watchProblems), one "kind<TAB>message" line per problem
tab=$(printf '\t')
if out=$(${WATCH_CMD:-bun "$DIR/../scripts/ingest.ts" watch} 2>"$STATE/check.err"); then
  clear db
  for k in ingest stuck waiting poll nightly weekly; do
    msg=$(printf '%s\n' "$out" | sed -n "s/^$k$tab//p" | head -1)
    if [ -n "$msg" ]; then alert "$k" "$msg"; else clear "$k"; fi
  done
else alert db "the ingest check failed (database down?): $(tail -c 200 "$STATE/check.err" | tr '\n' ' ')"; fi

code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:3050/healthz || echo 000)
if [ "$code" != "200" ]; then alert web "web /healthz returned $code"; else clear web; fi

free_gb=$(df -g "$HOME" | awk 'NR==2{print $4}')
if [ "${free_gb:-99}" -lt 8 ]; then alert disk "disk low: ${free_gb} GB free"; else clear disk; fi

fresh() { [ -n "$(find "$HOME/althingi/$1" -mmin "-$2" 2>/dev/null)" ]; }
if fresh backup.ok 2160; then clear backup; else alert backup "no good backup for 36 h; see ~/althingi/logs/backup.log"; fi
if fresh archive.json 47520; then clear archive; else alert archive "the public archive is more than 33 days old; see ~/althingi/logs/backup.log"; fi
