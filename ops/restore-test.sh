#!/usr/bin/env bash
# Full restore of the newest nightly dump from R2, by hand, on any machine with Postgres 17 and 30 GB free (the laptop: the
# mini rarely has room). Uses a throw-away cluster of its own, so no running Postgres is touched, and deletes it afterwards.
# Usage: ops/restore-test.sh [WORKDIR]     The dump is streamed through the mini, which holds the R2 key.
set -Eeuo pipefail
export PATH=/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin:$PATH
W=$(mktemp -d "${1:-${TMPDIR:-/tmp}}/althingi-restore.XXXXXX"); PORT=5499
free() { df -g "$W" | awk 'NR==2{print $4}'; }
[ "$(free)" -ge 30 ] || { echo "only $(free) GB free, a restore needs 30" >&2; rmdir "$W"; exit 1; }
GUARD=
trap '[ -n "$GUARD" ] && kill $GUARD 2>/dev/null; pg_ctl -D "$W/pg" -m immediate stop >/dev/null 2>&1; rm -rf "$W"' EXIT
initdb -D "$W/pg" -U postgres -E UTF8 --locale=en_US.UTF-8 >/dev/null
pg_ctl -D "$W/pg" -l "$W/log" -w start -o "-p $PORT -c listen_addresses='' -c unix_socket_directories=$W -c fsync=off -c wal_level=minimal -c max_wal_senders=0 -c autovacuum=off -c maintenance_work_mem=1GB" >/dev/null
( while sleep 10; do [ "$(free)" -ge 8 ] || { echo "disk is filling up, stopping" >&2; pg_ctl -D "$W/pg" -m immediate stop; exit; }; done ) & GUARD=$!
P=(-h "$W" -p "$PORT" -U postgres)
psql "${P[@]}" -qc "create role althingi_rw" -c "create role althingi_ro" -c "create database althingi owner althingi_rw"
remote='set -a; . ~/althingi/.env; set +a; PATH=/opt/homebrew/bin:$PATH; b=althingi:althingi-backups/nightly; rclone cat $b/$(rclone lsf $b/ | sort | tail -1)'
time ssh mac-mini "/bin/bash -c '$remote'" | pg_restore "${P[@]}" -d althingi --exit-on-error
q() { psql "${P[@]}" -d althingi -Atc "$1"; }
q "select 'size ' || pg_size_pretty(pg_database_size('althingi'))"
q "select 'speeches ' || count(*) || ', newest ' || max(speech_date) from speeches"
q "select 'paragraphs ' || count(*) from paragraphs"
q "select 'tokens ' || count(*) from paragraph_tokens"
q "select 'postings ' || count(*) from search_postings"
[ "$(q "select count(*) from paragraphs where search_vector @@ to_tsquery('simple','forseti')")" -gt 0 ]
echo "indexes: $(q "select count(*) from pg_indexes where schemaname='public'")"
echo "ok"
