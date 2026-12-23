#!/usr/bin/env bash
# launchd entry for the layered ingest (docs/INGEST.md §5). Run kinds:
#   poll       every 30 min 09:00–23:30, all days: asks only for the day lists that are due (src/schedule.ts; often none), fetches
#              every linked text; derive → post --quick only when something new was written
#   nightly    03:10: current-session lists, due day lists + texts, touched matters, new members' seats, derive, post (vocab MV)
#   weekly     Sun 02:00: the nightly steps, plus quiet open matters, previous session's lists, per-member reconcile, laws
#   dump-drop  manual, after a person downloaded + unpacked xmlfiles.zip:  ops/ingest.sh dump-drop ~/althingi/xml-dump/<date>
# One run per kind at a time (lockf on ~/althingi/run/<kind>.lock); network steps additionally share the crawl advisory lock
# in Postgres, so a poll never overlaps the nightly run or the backfill. Exit 4/5 (403/429) → Telegram alert via alert.sh;
# the step itself has set crawl_paused_until (+24 h), so no network run starts until a human looks.
set -uo pipefail
export PATH=$HOME/.bun/bin:/opt/homebrew/bin:/opt/homebrew/opt/postgresql@17/bin:$PATH
DIR=$(cd "$(dirname "$0")/.." && pwd)
kind=${1:?usage: ingest.sh poll|nightly|weekly|dump-drop [PATH]}
set -a; . "$HOME/althingi/.env"; set +a
mkdir -p "$HOME/althingi/run" "$HOME/althingi/logs"
LOG=$HOME/althingi/logs/ingest-$kind.log
LOCK=$HOME/althingi/run/$kind.lock

if [ -z "${INGEST_LOCKED:-}" ]; then
  # re-exec under lockf: -t 0 = give up at once if the previous run of this kind is still going
  INGEST_LOCKED=1 exec /usr/bin/lockf -t 0 "$LOCK" "$0" "$@" >>"$LOG" 2>&1
fi

cd "$DIR"
echo "=== $(date '+%F %T') $kind"
fail() {  # alert at most once per 6 h per run kind: a poll that keeps failing would otherwise report every 30 min
  local f=$HOME/althingi/watchdog/run-$kind now last=0; now=$(date +%s); mkdir -p "${f%/*}"
  [ -f "$f" ] && last=$(cat "$f")
  if [ $((now - last)) -ge 21600 ]; then "$DIR/ops/alert.sh" "$1" && echo "$now" > "$f"; fi
}
step() {  # run one ingest step; stop the run (and alert on a block) when it fails. Returns 7 when a poll found nothing new
  bun scripts/ingest.ts "$@"
  local rc=$?
  if [ $rc -eq 4 ] || [ $rc -eq 5 ]; then "$DIR/ops/alert.sh" "ingest $kind: blocked/rate-limited (exit $rc) at '$*' — crawler paused 24 h"; exit $rc; fi
  if [ $rc -eq 6 ]; then echo "crawler paused; skipping the rest of $kind"; exit 0; fi
  if [ $rc -eq 3 ]; then echo "lock held (another run or the backfill); skipping '$*'"; return 3; fi
  if [ $rc -eq 7 ]; then return 7; fi
  if [ $rc -ne 0 ]; then fail "ingest $kind failed (exit $rc) at '$*'; see ~/althingi/logs/ingest-$kind.log"; exit $rc; fi
}

case "$kind" in
  poll)
    if step service poll; then
      step derive
      step post --quick    # speech_index for the current session + corpus_state (no vocab MV): docs/PERFORMANCE.md §3.3
    else echo "nothing new: skipping derive + post"; fi
    ;;
  nightly)
    if ! /usr/bin/lockf -s -t 0 "$HOME/althingi/run/weekly.lock" true; then echo "the weekly run is going; it covers the nightly steps"; exit 0; fi
    step service lists
    step service poll
    step service matters --touched
    step service members
    step service texts     # matter details list speeches too: fetch their texts now, not next Sunday
    step derive
    step post
    ;;
  weekly)
    cur=$(psql "$DATABASE_URL" -Atc "select max(lthing) from sessions")
    step service lists
    step service poll
    step service matters --weekly
    step service members
    step service lists --from $((cur - 1)) --to $((cur - 1))
    step service index --weekly
    step service texts
    step laws
    step derive
    step post
    ;;
  dump-drop)
    drop=${2:?usage: ingest.sh dump-drop PATH}
    step dump drop --drop "$drop"
    ;;
  *) echo "unknown kind: $kind" >&2; exit 2 ;;
esac
echo "=== $(date '+%F %T') $kind done"
