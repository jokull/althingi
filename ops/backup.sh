#!/usr/bin/env bash
# Nightly 04:10 (launchd com.jokull.althingi-backup). Nothing is kept on the mini: its disk is nearly full.
#   1. pg_dump of `althingi`, streamed to R2 (private bucket), read back from start to end, then named nightly/althingi-<date>.dump
#   2. once a week the downloaded source files (raw XML, Alþingi's bulk export, IGC, laws) as raw/althingi-raw-<date>.tar.zst
#   3. once a month the public archive, built from the newest dump in R2: ops/archive.sh
# A file under incoming/ is unverified; only verified ones are moved out of it, and old ones are deleted only after that.
# Failures alert through ops/alert.sh; ops/watchdog.sh alerts when the last good backup is older than 36 h.
# rclone remote "althingi:" = the RCLONE_CONFIG_ALTHINGI_* lines in ~/althingi/.env. Restore: docs/RUNBOOK.md
set -Eeuo pipefail
export PATH=$HOME/.bun/bin:/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin:$PATH
DIR=$(cd "$(dirname "$0")" && pwd)
set -a; . "$HOME/althingi/.env"; set +a
mkdir -p "$HOME/althingi/run"
if [ -z "${BACKUP_LOCKED:-}" ]; then BACKUP_LOCKED=1 exec /usr/bin/lockf -t 0 "$HOME/althingi/run/backup.lock" "$0" "$@"; fi
B=${BACKUP_REMOTE:-althingi:althingi-backups}
STEP=start
trap '"$DIR/alert.sh" "backup FAILED at: $STEP; see ~/althingi/logs/backup.log"' ERR
day=$(date +%F)
echo "=== $(date '+%F %T') backup"

keep() {  # folder, how many: delete all but the newest
  rclone lsf --files-only "$B/$1/" | sort -r | tail -n +$(($2 + 1)) | while read -r old; do rclone deletefile "$B/$1/$old"; echo "deleted $1/$old"; done
}

STEP="database dump"; f=althingi-$day.dump
nice pg_dump -Fc --compress=zstd:3 "$DATABASE_URL" | rclone rcat "$B/incoming/$f"
STEP="reading the dump back"
rclone cat "$B/incoming/$f" | nice pg_restore -f /dev/null
STEP="storing the dump"
rclone moveto "$B/incoming/$f" "$B/nightly/$f"
keep nightly 14
touch "$HOME/althingi/backup.ok"
echo "$(date '+%T') ok $f $(rclone lsl "$B/nightly/$f" | awk '{print $1}') bytes"

STEP="source files"; f=althingi-raw-$day.tar.zst
last=$( (rclone lsf --files-only "$B/raw/" 2>/dev/null || true) | sort | tail -1 | sed -E 's/.*raw-(.*)\.tar\.zst/\1/')
if [ -z "$last" ] || [ $(( $(date +%s) - $(date -j -f %F "$last" +%s) )) -gt $((6 * 86400)) ]; then
  # never while the crawler writes to raw/: tar would fail on a changing file. Skipped nights are caught up the next night
  if lockf -s -t 0 "$HOME/althingi/run/nightly.lock" true && lockf -s -t 0 "$HOME/althingi/run/weekly.lock" true; then
    tar -C "$HOME/althingi" -cf - raw xml-dump igc data | nice zstd -q -T2 -6 | rclone rcat "$B/incoming/$f"
    rclone cat "$B/incoming/$f" | zstd -dc | tar -tf - >/dev/null
    rclone moveto "$B/incoming/$f" "$B/raw/$f"
    keep raw 3
    echo "$(date '+%T') ok $f"
  else echo "an ingest run is going: source files next time"; fi
fi

STEP="public archive"
month=$(sed -nE 's/.*"date": *"([0-9]{4}-[0-9]{2}).*/\1/p' "$HOME/althingi/archive.json" 2>/dev/null || true)
if [ "$month" != "${day%-*}" ]; then "$DIR/archive.sh"; fi
echo "=== $(date '+%F %T') done"
