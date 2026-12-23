// The ingest half of the watchdog (ops/watchdog.sh runs `scripts/ingest.ts watch` every 15 min): facts from Postgres,
// judged by watchProblems. Read-only, no requests.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LOCKS, type Sql, crawlPausedUntil } from "./db.ts";
import { WAITING_HOURS, type WatchFacts, watchProblems } from "./schedule.ts";

export async function watchFacts(sql: Sql): Promise<WatchFacts> {
  const [r] = await sql<(Omit<WatchFacts, "pausedUntil" | "waiting">)[]>`
    with runs as (
      select kind, status, extract(epoch from now() - started)::float8 / 60 as min from ingest_runs where started > now() - interval '60 days')
    select
      (select extract(epoch from now() - max(fetched_at))::float8 / 60 from raw_fetch) as "lastFetchMin",
      (select min(min) from runs where kind like 'service %') as "lastServiceStartMin",
      (select min(min) from runs where kind = 'service poll') as "lastPollMin",
      (select min(min) from runs where kind = 'service lists' and status = 'ok') as "lastNightlyMin",
      (select min(min) from runs where kind = 'service index' and status = 'ok') as "lastWeeklyMin",
      exists (select 1 from pg_locks where locktype = 'advisory' and granted and classid = 0 and objid = ${LOCKS.crawl}
        and database = (select oid from pg_database where datname = current_database())) as "crawlLockHeld",
      (select count(*)::int from ingest_runs where status in ('blocked', 'rate-limited') and started > now() - interval '24 hours') as "blockedRuns"`;
  // 'error' rows count while they are recent: nothing retries them
  const [w] = await sql<{ n: number; id: string; since: string; error: string | null }[]>`
    select count(*) over ()::int as n, id, to_char(created_at, 'YYYY-MM-DD HH24:MI') as since, text_error as error from speeches
    where (text_state = 'pending' or (text_state = 'error' and speech_date > current_date - 28))
      and created_at < now() - make_interval(hours => ${WAITING_HOURS})
    order by created_at limit 1`;
  const until = await crawlPausedUntil(sql);
  return { ...r!, pausedUntil: until?.toISOString() ?? null, waiting: w ?? null };
}

/** The last lines of the log the problem is about, on one line; "" when there is none. */
export function logTail(kind: string, dir = join(homedir(), "althingi", "logs"), bytes = 250): string {
  try {
    const fd = openSync(join(dir, `ingest-${kind}.log`), "r");
    try {
      const { size, mtime } = fstatSync(fd);
      const buf = Buffer.alloc(Math.min(size, bytes));
      readSync(fd, buf, 0, buf.length, size - buf.length);
      const lines = buf.toString("utf8").trim().split("\n");
      const text = (lines.length > 1 && size > bytes ? lines.slice(1) : lines).join(" / ");
      return ` | ingest-${kind}.log (${mtime.toISOString().slice(0, 16).replace("T", " ")}): ${text}`;
    } finally { closeSync(fd); }
  } catch { return ""; }
}

export async function watchReport(sql: Sql, now = Date.now(), logDir?: string): Promise<string[]> {
  return watchProblems(now, await watchFacts(sql))
    .map((p) => `${p.kind}\t${(p.message + (p.log ? logTail(p.log, logDir) : "")).replace(/\s+/g, " ")}`);
}
