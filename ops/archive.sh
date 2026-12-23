#!/usr/bin/env bash
# The public archive: one file, https://althingi-gogn.solberg.is/althingi.zip, replaced each month (ops/backup.sh calls this
# on the first night of a month; by hand: ops/archive.sh). Built from the newest nightly dump in R2, not from the live
# database, so every month also shows that a backup can be read and holds the data. Needs about 3 GB of disk while it runs.
# The old file stays until the new one is complete and checked; ~/althingi/archive.json (date, size, rows) is what /um shows.
set -Eeuo pipefail
export PATH=$HOME/.bun/bin:/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin:$PATH
DIR=$(cd "$(dirname "$0")/.." && pwd)
set -a; . "$HOME/althingi/.env"; set +a
B=${BACKUP_REMOTE:-althingi:althingi-backups}
PUB=${ARCHIVE_REMOTE:-althingi:althingi-gogn}
URL=https://althingi-gogn.solberg.is/althingi.zip
free=$(df -g "$HOME" | awk 'NR==2{print $4}')
if [ "$free" -lt 12 ]; then echo "only ${free} GB free, the archive needs 12" >&2; exit 1; fi
W=$(mktemp -d "$HOME/althingi/run/archive.XXXXXX"); trap 'rm -rf "$W"' EXIT

dump=$(rclone lsf --files-only "$B/nightly/" | sort | tail -1)
date=$(echo "$dump" | sed -E 's/althingi-(.*)\.dump/\1/')
tables=$(cd "$DIR" && bun -e 'import { TABLES } from "./src/archive.ts"; console.log(Object.keys(TABLES).map((t) => `-t ${t}`).join(" "))')
echo "$(date '+%T') archive from $dump"
# shellcheck disable=SC2086
rclone cat "$B/nightly/$dump" | nice pg_restore --data-only $tables -f - | (cd "$DIR" && nice bun scripts/archive.ts "$date" "$W")
(cd "$W" && nice zip -q -9 althingi.zip althingi.sqlite LESTUMIG.txt && unzip -tq althingi.zip)
bytes=$(stat -f %z "$W/althingi.zip"); sha=$(shasum -a 256 "$W/althingi.zip" | cut -d' ' -f1)
rclone copyto --header-upload "Cache-Control: public, max-age=3600" --header-upload "Content-Type: application/zip" "$W/althingi.zip" "$PUB/althingi.zip"
got=$(rclone cat "$PUB/althingi.zip" | shasum -a 256 | cut -d' ' -f1)
[ "$got" = "$sha" ] || { echo "the uploaded archive differs from the local one" >&2; exit 1; }
code=$(curl -s -o /dev/null -m 30 -r 0-99 -w '%{http_code}' "$URL")
[ "$code" = 206 ] || { echo "$URL answered $code" >&2; exit 1; }
printf '{"date":"%s","bytes":%s,"sha256":"%s","rows":%s}\n' "$date" "$bytes" "$sha" "$(cat "$W/rows.json")" > "$HOME/althingi/archive.json.tmp"
mv "$HOME/althingi/archive.json.tmp" "$HOME/althingi/archive.json"
echo "$(date '+%T') ok althingi.zip $bytes bytes"
