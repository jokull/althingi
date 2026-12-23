# Runbook (state as of 2026-11-10)

## Where things run
| What | Where | How |
|---|---|---|
| Postgres 17 (`althingi` db, roles `althingi_rw` / `althingi_ro`) | mac-mini, shares the Homebrew cluster with planitor | creds in `~/althingi/.env` (mode 600); created by `ops/mini-setup.sh` |
| Crawler (one at a time, 5 s, XML only) | mac-mini, tmux session `althingi-crawl` | chain: `seats` → `matters --lthing 157` → `text --lthing 157`; logs `~/althingi/logs/chain157.log` |
| Web + MCP (`/mcp`) | mac-mini, launchd `com.jokull.althingi-web`, **127.0.0.1:3050 only**, read-only DB role | `ops/deploy-web.sh` (rsync + launchctl); log `~/althingi/logs/web.log` |
| Raw XML (replayable) | `~/althingi/raw` on both machines | never refetched; `raw_fetch` table is the index |
| Dev corpus (680 speeches, 8–19 Jun 2026) | laptop, docker `althingi-dev-pg` :5433 db `althingi_phase0` | the evaluation set; judged by an independent reviewer (docs/EVAL-phase0.md) |

Nothing is exposed to the internet. Public exposure = Cloudflare tunnel + Access policy, a separate deliberate step.

## Everyday commands
```bash
bun test                                   # 90 tests incl. Postgres (TEST_PG, default laptop docker :5433)
DATABASE_URL=… bun scripts/eval.ts         # Phase 0 gate (--show prints hits, --dump FILE for judging)
DATABASE_URL=… bun scripts/reindex.ts      # after ANY change to indexing rules (bump INDEX_REV in src/lemma.ts) or lemma-is
                                           # big corpus: run 3-4 in parallel with --shard 0/4 … 3/4; safe to interrupt and rerun
DATABASE_URL=… bun scripts/crawl.ts status # queue, ETA
./ops/deploy-web.sh                        # ship code to the mini and restart the web service
ssh -f -N -L 3051:localhost:3050 mac-mini  # look at the mini's site from the laptop
```

## Rules that must not be broken
- One crawler at a time, ever (the 5 s budget is global to the IP). `crawl.ts` takes a Postgres advisory lock; the laptop and the mini have *different* databases, so the lock does not protect across machines — only run the crawler on the mini.
- Crawl XML endpoints only. `src/fetcher.ts` refuses everything else (HTML/sgml/pdf sit behind a bot challenge; not circumvented). 403/HTML body = stop.
- Migrations that rewrite `paragraphs` (0002, 0005) need no crawler running; then `scripts/reindex.ts`.
- Pages of a session still being ingested must stay on short TTLs (`sessionState` in `src/queries.ts`); only complete sessions are immutable. "Complete" is computed by `corpus_state_refresh()` in the ingest `post` step (never on the request path) and requires the session to have ENDED (`sessions.ends < today`).
- Party is always a seat on the date (`partyAt` / `partiesFor`), never by session; seat kind `með varamann` = on leave.
- Nothing on the request path may scan `speeches` or `paragraphs` whole, and `tsvector @@ q` may only be an index condition (docs/PERFORMANCE.md). Counts and corpus facts come from `corpus_state`; candidate sets and aggregates from `paragraph_index` / `speech_index` (sql/0008), which `saveSpeechText`, `upsertSeats`, reindex and `post` keep current. After a dump drop or anything that writes `paragraphs` outside those paths: `bun scripts/ingest.ts backfill-index`.

## Member photos (share cards)

Speeches and member pages are shared with a portrait card when we have a portrait, otherwise with initials. Portraits are in `assets/photos/`, with source, licence, credit and crop in `photos.json`.

Run the report at the start of a new session, after an election, or when `ingest.ts status` shows sitting members without a photo:

1. `DATABASE_URL=… bun scripts/photos.ts` lists speakers without a photo, sitting members first. It changes nothing.
2. `DATABASE_URL=… bun scripts/photos.ts --fetch` looks on Wikidata and Wikimedia Commons for people with the same birth date and name, and downloads what is new as unchecked. It can be interrupted and run again. Run it in a checkout on the laptop, never on the mini: the deploy refuses files that were added there. Reach the mini's database through a tunnel with the read-only role.
3. `bun scripts/photos.ts --preview` draws contact sheets, cropped as on the card. For each photo: one person, face visible, head not cut by the crop, and the Commons file name or description names the member. Check the credit against the file's page: the script reads what the uploader typed. Set the crop and `"checked": true`, or delete the file and move the entry to `dropped` with a reason. Done when the report says "no problems".
4. `bun test test/cards.test.ts`, commit, deploy, and purge the edge cache: pages of complete sessions keep the old card for up to a year otherwise.

Rules:
- Licences: the allow-list in `licenceOk` (Attribution, public domain, CC0, CC BY). The card is a cropped, combined work, which rules out share-alike and no-derivatives.
- Every photo is credited on the card and on `/myndir`. Official portraits credit Alþingi and the photographer.
- Crop and scale only. No recolouring, filters or retouching.
- Identity comes from the birth date, the name and what Commons says about the file, never from the face. When they disagree, drop the photo.
- Portraits from althingi.is need the owner's permission first.

## Performance (docs/PERFORMANCE.md)
- Bench on the mini, serially, from a copy of the tree (not `~/Code/althingi`): `set -a; . ~/althingi/.env; set +a; bun scripts/bench.ts --rounds 3` (prints p50/p95/max per query; `ALTHINGI_CACHE=1` includes the in-process LRU).
- First deploy of sql/0008 on a populated database: `migrate()` creates the tables and indexes (seconds, concurrently), then run `bun scripts/ingest.ts backfill-index` once (≈ 1 min for 255k speeches; the GINs fill incrementally). Already done on the mini (2026-11-11): the migration is a no-op there.
- Search ranks from `search_postings` / `search_sequence` / `search_segment` (PERFORMANCE §7), rebuilt per session by `post`. Switch back to SQL ranking: `ALTHINGI_SEARCH=sql` in `~/althingi/.env`, then restart the web service. Check against Postgres: `bun scripts/engine-parity.ts` on a dev copy.
- `post --quick` runs at the end of every poll (speech_index for the current session + corpus_state); the nightly/weekly `post` also refreshes the vocab MV.

## Backups and the public archive (live since 2026-12-23)

`ops/backup.sh` runs nightly at 04:10 (launchd `com.jokull.althingi-backup`, log `~/althingi/logs/backup.log`). Everything goes to R2 on the personal account; the mini keeps no copy, its disk is nearly full.

| What | Where | Kept |
|---|---|---|
| Full `pg_dump -Fc` (about 2.7 GB, 3 min) | private bucket `althingi-backups`, `nightly/` | 14 newest |
| Downloaded source files (`raw`, `xml-dump`, `igc`, `data`) | `althingi-backups`, `raw/`, weekly | 3 newest |
| Public archive: SQLite and a readme, zipped | public bucket `althingi-gogn`, `https://althingi-gogn.solberg.is/althingi.zip` | one file, replaced monthly |

- A dump lands under `incoming/`, is read back from start to end with `pg_restore`, and only then moved to `nightly/`. Old ones are deleted after that, by count, so backups that stop do not age away.
- The archive is built from the newest dump in R2, not from the live database (`ops/archive.sh`, `src/archive.ts`). `TABLES` in `src/archive.ts` decides what is public: everything in `althingi-gogn` can be downloaded by anyone, so never put a dump there. A build with over 1 % fewer rows in a table than last month is refused; if the drop is right, delete `~/althingi/archive.json` and run `ops/archive.sh`.
- `~/althingi/archive.json` holds the date and size shown on `/um`. Visitors and the edge may keep the old file for up to four hours after it is replaced.
- The watchdog alerts when there has been no good backup for 36 h or the archive is over 33 days old.
- The key is the account token `althingi-backup`, limited to these two buckets, in `~/althingi/.env` (`RCLONE_CONFIG_ALTHINGI_*`). `.env` itself is not backed up: `ops/mini-setup.sh` makes new passwords, and a new token is made with `cf accounts tokens create`.
- By hand: `ops/backup.sh`, `ops/archive.sh`. Change of schedule: edit the plist, copy it to `~/Library/LaunchAgents/`, `launchctl bootout` and `bootstrap`.

**Restore.** Test: `ops/restore-test.sh` on the laptop (30 GB free) restores the newest dump into a throw-away cluster; run it after schema changes. For real, on a machine with Postgres 17: run `ops/mini-setup.sh` (roles, empty database), then
`rclone cat althingi:althingi-backups/nightly/althingi-<date>.dump | pg_restore --exit-on-error -d althingi`. The dump holds the search indexes, so nothing needs to be rebuilt. Unpack the newest `raw/` file into `~/althingi`, and recreate `xml-mirror` from the `raedur/` folders of `xml-dump`.

## Public edge (live since 2026-11-11)

- `https://althingi.solberg.is` → named tunnel `9f7a5ed9…` on the mini (also serves lemma.solberg.is), ingress in
  `~/.cloudflared/config.yml` → `http://localhost:3050`. The tunnel runs from `~/Library/LaunchAgents/com.jokull.cloudflared-tunnel.plist`
  (`cloudflared tunnel run 9f7a5ed9…`). Do NOT use `brew services restart cloudflared`: brew's plist starts cloudflared
  without arguments and the tunnel goes down (happened once, ~1 min outage of both hosts).
- Zone solberg.is, cache rule (phase http_request_cache_settings): host althingi.solberg.is, not /mcp, not /healthz →
  cache eligible, edge + browser TTL respect origin (our `s-maxage` rules in src/web.tsx decide).
- Rate limit (phase http_ratelimit): /leit* and /mcp*, 40 req / 10 s per IP+colo, block 10 s.
- Agent surfaces (2026-11-11, docs/AGENTS.md), deploy notes:
  - `/mcp` stays excluded from the cache rule (GET in a browser = connect page, `no-store`). The rule's exclusion must be
    the exact path `/mcp`, NOT a `/mcp*` prefix, so `/mcp/server-card` (1 h `max-age`) and `/mcp.md` are cache-eligible; if it is a prefix, that is harmless (they are just uncached).
  - Rate-limit rule: add `http.request.method ne "OPTIONS"` so CORS preflights from browser clients do not eat the budget.
    The app limits `/mcp` POSTs to 60/min per `cf-connecting-ip` with 429 + Retry-After.
  - New cache-eligible paths (origin sets TTLs): `*.md`, `/llms.txt`, `/llms-full.txt`, `/sitemap.xml`, `/sitemaps/*`,
    `/openapi.json`, `/.well-known/ai-catalog.json`. Purge `/llms.txt` and `/sitemap.xml` after a session is added.
  - The edge does not key on `Accept`: the origin answers `Accept: text/markdown` with a 302 to `.md`, but only on an edge
    MISS (a cached HTML page is served regardless). `.md` URLs are the reliable path and the one we advertise; optional:
    a cache rule "bypass cache when `any(http.request.headers["accept"][*] contains "text/markdown")`" makes the 302 always fire (check the plan allows header fields in cache-rule expressions). Leave Cloudflare "Markdown for Agents" off (we serve our own Markdown).
  - Do NOT add any `/.well-known/oauth-*` route or a WAF challenge on `/mcp`: a 401/403 makes Claude/ChatGPT start OAuth.
  - Registry publish (not done): serve `/.well-known/mcp-registry-auth` (Ed25519 pubkey), then `mcp-publisher login http --domain althingi.solberg.is` + `publish` with `server.json`. The registry fetches from its cloud: no bot challenge on that path.
- After a deploy that changes HTML, headers or `<head>`: purge the cache for `althingi.solberg.is`. Pages of complete sessions
  are cached at the edge for a year (`s-maxage=31536000`), so without a purge they keep the old markup.
- Rollback: remove the althingi ingress line and restart via `launchctl kickstart -k gui/$(id -u)/com.jokull.cloudflared-tunnel`; delete the CNAME.

## Layered ingest (docs/INGEST.md; code in scripts/ingest.ts, src/{dump-ingest,derive,service,laws-ingest}.ts)

| Step | Network | Lock | Command |
|---|---|---|---|
| Dump drop (manual, ≈ monthly) | 0 | `dump` | `ops/ingest.sh dump-drop ~/althingi/xml-dump/<date>` (= `ingest.ts dump drop --drop PATH`: hash → speeches → misc → sittings → derive → post) |
| Derive | 0 | `derive` | `bun scripts/ingest.ts derive [--replay-raw]` (`--replay-raw` re-reads cached matter details / speech lists for member ids, 0 requests) |
| Laws | 0 with `--zip`, else 1 conditional GET | `laws` | `bun scripts/ingest.ts laws [--zip PATH]` |
| Service | XML, 5 s | `crawl` | `bun scripts/ingest.ts service lists\|members\|matters [--weekly\|--touched]\|texts [--provisional]\|poll\|index\|days` |
| Status | 0 | — | `bun scripts/ingest.ts status` (also shows how many sitting members have a photo) |

- Dump, derive and laws never take the crawl lock: they may run while the crawler runs. Every run writes an `ingest_runs` row.
- Re-running any dump step over an unchanged drop writes nothing (per-file sha in `dump_files`; equal speech sha = no-op).
  `PARSER_REV` in `src/dump-ingest.ts` forces a reparse of one directory type without a new drop.
- A 403/429 exits 4/5, sets `ingest_state.crawl_paused_until` (+24 h), and `ops/ingest.sh` alerts. Network steps refuse
  (exit 6) while paused. To resume after looking: `psql "$DATABASE_URL" -c "delete from ingest_state where key like 'crawl_paused%'"`.
- `ALTHINGI_OFFLINE=1` makes the fetcher refuse every request (use on the laptop).
- Schedules (launchd, plists in `ops/`, not installed by deploy): `com.jokull.althingi-ingest-poll` (every 30 min
  09:00–23:30; the code asks only when a day is due, docs/INGEST.md §5.1), `-nightly` (03:10), `-weekly` (Sun 02:00). Logs:
  `~/althingi/logs/ingest-<kind>.log`. "poll: nothing due" and "nothing new: skipping derive + post" are the normal quiet lines.
- Run one by hand (locks make it safe): `ssh mac-mini ~/Code/althingi/ops/ingest.sh poll|nightly|weekly`.
- What the poll remembers: `psql "$DATABASE_URL" -c "select jsonb_pretty(value) from ingest_state where key = 'poll_days'"`.
- **Never edit the code on the mini.** `ops/deploy-web.sh` is `rsync --delete`: on 2026-12-22 it erased fixes to the ingest that
  lived only there (texts in the nightly run, no derive/post after an empty poll). Commit first, then deploy.

### Watchdog alerts (`ops/watchdog.sh` every 15 min; rules in `watchProblems`, `src/schedule.ts`)
A lasting problem is sent once per 24 h, a returning one at most once per 6 h. An empty queue or a recess is never a problem.
See what it thinks now: `set -a; . ~/althingi/.env; set +a; bun scripts/ingest.ts watch` (no output = fine).

| Alert | Means | Do |
|---|---|---|
| waiting | a speech has a text link but 12 h later no text, although runs passed | run `ingest.sh poll`; read its log. A 404 is asked again every 12 h |
| stuck | a run holds the crawl lock and has not fetched for 30 min | `pgrep -fl scripts/ingest.ts`; kill that process, the next tick resumes |
| poll / nightly / weekly | the run has not started (poll) or not succeeded | `launchctl list \| grep althingi`; run it by hand |
| ingest | 403/429, crawler paused 24 h | look first; resume as described above |
| db / web / disk | database, site or disk | as named |

- `/healthz` reports `last_poll_at`, `last_dump_drop`, `unresolved_speakers`, `pending_texts`, `blocked_runs_24h`.
- Session pages become immutable only when no text is pending AND ≥ 95 % of the session's A-mál have matter detail.
