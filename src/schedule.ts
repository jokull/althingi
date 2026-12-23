// When to ask Alþingi, and when to worry. Pure functions (no clock, no database): scripts/ingest.ts feeds them, tests and
// a replay of recorded history (test/schedule.test.ts) run them against recorded dates.
//
// What the logs of 17 Nov – 23 Dec 2026 say about the service (docs/INGEST.md §5):
//   - the day list of a sitting in progress is empty (since 18 Nov 16:00); the speeches show up in it afterwards
//   - a listed speech gets its <xml> text link hours to ~3 weeks later (known to the nearest Sunday run); once linked, the text has always been there (no 404 seen)
//   - Last-Modified is the time of the response and a 304 was never seen: every request costs a full answer
// So a day is asked about again, less and less often, until every speech in it has a text.

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** launchd ticks every 30 min; "due" allows for a tick that starts a little early. */
const SLACK = 5 * 60_000;
export const HORIZON_DAYS = 28;

/** What the last look at one day's speech list said. */
export interface DayState {
  /** when it was last asked (ISO) */
  at: string;
  /** speeches listed, and how many of them had a text link */
  n: number; texts: number;
  /** when the list last changed (ISO); absent while it has always been empty */
  moved?: string;
  /** the list changed between two looks on the day itself: the service shows sittings in progress */
  live?: boolean;
}
export type PollState = Record<string, DayState>;

export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10); // Iceland is UTC all year
const ageDays = (now: number, day: string) => Math.round((Date.parse(isoDay(now)) - Date.parse(day)) / DAY);

/**
 * How long to wait between two looks at `day`'s speech list; null = never again.
 * `sat`: a vote or a speech is dated that day. `pace`: "live" = a day list was live on its own day in the last week,
 * "active" = parliament sat in the last few days, "quiet" = neither.
 */
export function dayInterval(now: number, day: string, sat: boolean, st: DayState | undefined, pace: "live" | "active" | "quiet"): number | null {
  const age = ageDays(now, day);
  if (age < 0 || age > HORIZON_DAYS) return null;
  if (age === 0) {
    if (st?.n && st.moved && now - Date.parse(st.moved) < 3 * HOUR && st.live) return 0.5 * HOUR; // every tick
    return pace === "live" ? HOUR : pace === "active" ? 3 * HOUR : 6 * HOUR;
  }
  if (sat || st?.n) {
    if (st?.n && st.texts >= st.n) return age > 4 ? null : DAY; // complete; the first days a list can still grow
    return age <= 2 ? 4 * HOUR : age <= 7 ? 12 * HOUR : DAY;
  }
  return age <= 3 ? DAY : null; // no sign of a sitting (they happen without votes); the weekly reconcile covers the rest
}

/**
 * Days whose speech list should be asked for now, today first. `sittingDays` null = the calendar could not be read: assume
 * parliament is sitting (ask, rather than go quiet).
 */
export function dueDays(now: number, sittingDays: ReadonlySet<string> | null, state: PollState): string[] {
  const days = Array.from({ length: HORIZON_DAYS + 1 }, (_, i) => isoDay(now - i * DAY));
  const sat = (d: string) => sittingDays === null ? ageDays(now, d) <= 7 : sittingDays.has(d);
  const pace = days.slice(0, 8).some((d) => state[d]?.live) ? "live"
    : days.slice(0, 6).some((d) => sat(d) || (state[d]?.n ?? 0) > 0) ? "active" : "quiet";
  return days.filter((d) => {
    const every = dayInterval(now, d, sat(d), state[d], pace);
    if (every === null) return false;
    const last = state[d] ? Date.parse(state[d]!.at) : Number.NEGATIVE_INFINITY;
    return !(now - last < every - SLACK); // a broken date also means "ask"
  });
}

/** Record one look; days past the horizon are dropped. */
export function recordLook(state: PollState, now: number, day: string, n: number, texts: number): PollState {
  const old = state[day];
  const at = new Date(now).toISOString();
  const moved = n > 0 && (old?.n !== n || old.texts !== texts) ? at : old?.moved;
  const live = old?.live || (day === isoDay(now) && old !== undefined && isoDay(Date.parse(old.at)) === day && old.n !== n);
  const next: PollState = { ...state, [day]: { at, n, texts, ...(moved ? { moved } : {}), ...(live ? { live } : {}) } };
  return Object.fromEntries(Object.entries(next).filter(([d]) => ageDays(now, d) <= HORIZON_DAYS));
}

// ---------------------------------------------------------------- watchdog

export interface WatchFacts {
  /** minutes since …; null = never */
  lastFetchMin: number | null; lastServiceStartMin: number | null; lastPollMin: number | null;
  lastNightlyMin: number | null; lastWeeklyMin: number | null;
  crawlLockHeld: boolean;
  pausedUntil: string | null; blockedRuns: number;
  /** speeches with a text link but no text, first seen more than WAITING_HOURS ago */
  waiting: { n: number; id: string; since: string; error: string | null } | null;
}
export interface Problem { kind: string; message: string; log?: "poll" | "nightly" | "weekly" }

/** Every problem kind the check can report: the shell clears the ones not reported. */
export const WATCH_KINDS = ["ingest", "stuck", "waiting", "poll", "nightly", "weekly"] as const;
/** Every poll and the nightly run fetch all linked texts, so 12 h means several runs passed a speech by. */
export const WAITING_HOURS = 12;

const RUN = (kind: string) => `ssh mac-mini ~/Code/althingi/ops/ingest.sh ${kind}`;
const ago = (min: number | null) => min === null ? "never" : min < 120 ? `${Math.round(min)} min ago` : min < 2880 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;

/** Stuck or broken, never merely idle: an empty queue and a recess are both quiet. */
export function watchProblems(now: number, f: WatchFacts): Problem[] {
  if (f.pausedUntil || f.blockedRuns > 0) {
    // everything below follows from the pause: one message, not five
    return [{ kind: "ingest", message: `Alþingi blocked or rate-limited the crawler; paused until ${f.pausedUntil ?? "(pause already over)"}. Do not force it: look at the ingest logs, then see "To resume" in docs/RUNBOOK.md.` }];
  }
  const out: Problem[] = [];
  const over = (min: number | null, limit: number) => min === null || min > limit;
  if (f.crawlLockHeld && over(f.lastFetchMin, 30) && over(f.lastServiceStartMin, 30)) {
    out.push({ kind: "stuck", message: `a crawl run holds the lock but last fetched ${ago(f.lastFetchMin)}. Find it: ssh mac-mini pgrep -fl scripts/ingest.ts` });
  }
  if (f.waiting && !f.crawlLockHeld) {
    const w = f.waiting;
    out.push({ kind: "waiting", log: "poll", message: `${w.n} speech text(s) not fetched although runs have passed; oldest ${w.id}, known since ${w.since}${w.error ? `, error: ${w.error}` : ""}. Try: ${RUN("poll")}` });
  }
  const min = new Date(now).getUTCHours() * 60 + new Date(now).getUTCMinutes();
  if (min >= 11 * 60 && over(f.lastPollMin, 100)) {
    out.push({ kind: "poll", log: "poll", message: `no poll has started since ${ago(f.lastPollMin)} (due every 30 min, 09:00-23:30). Is the job loaded? ssh mac-mini launchctl list | grep althingi` });
  }
  if (over(f.lastNightlyMin, 30 * 60)) out.push({ kind: "nightly", log: "nightly", message: `the nightly run last succeeded ${ago(f.lastNightlyMin)}. Run it: ${RUN("nightly")}` });
  if (over(f.lastWeeklyMin, 8.5 * 1440)) out.push({ kind: "weekly", log: "weekly", message: `the weekly run last succeeded ${ago(f.lastWeeklyMin)}. Run it: ${RUN("weekly")}` });
  return out;
}
