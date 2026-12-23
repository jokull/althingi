// The poll schedule and the watchdog rules: pure functions, plus a replay of autumn 2026 as the mini recorded it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { type Sql, connect, getState, migrate, upsertSessions } from "../src/db.ts";
import { Fetcher } from "../src/fetcher.ts";
import { parseSessions } from "../src/parse.ts";
import { DAY, HOUR, type PollState, type WatchFacts, dayInterval, dueDays, recordLook, watchProblems } from "../src/schedule.ts";
import { ServiceClient, TERMINAL_STATUS, matters, poll } from "../src/service.ts";
import { watchReport } from "../src/watch.ts";

const T = (s: string) => Date.parse(`${s}Z`);
const look = (at: string, n = 0, texts = 0, moved?: string) => ({ at: `${at}Z`, n, texts, ...(moved ? { moved: `${moved}Z` } : {}) });

describe("poll schedule", () => {
  const sat = new Set(["2026-12-21", "2026-12-22"]);

  test("today: every 3 h while parliament sits, hourly then every tick when its list is live, every 6 h in a recess", () => {
    const now = T("2026-12-22T14:00:00");
    expect(dayInterval(now, "2026-12-22", false, undefined, "active")).toBe(3 * HOUR);
    expect(dayInterval(now, "2026-12-22", false, undefined, "live")).toBe(HOUR);
    expect(dayInterval(now, "2026-12-22", false, { ...look("2026-12-22T13:30:00", 5, 1, "2026-12-22T13:30:00"), live: true }, "live")).toBe(HOUR / 2);
    // overnight speeches listed in the morning, unchanged since: not live
    expect(dayInterval(now, "2026-12-22", false, look("2026-12-22T13:30:00", 50, 0, "2026-12-22T09:00:00"), "active")).toBe(3 * HOUR);
    expect(dayInterval(now, "2026-12-22", false, undefined, "quiet")).toBe(6 * HOUR);
  });

  test("a sitting day is asked about until every speech has a text, less often as it ages", () => {
    const now = T("2026-12-23T10:00:00");
    const part = look("2026-12-23T06:00:00", 10, 4);
    expect(dayInterval(now, "2026-12-22", true, part, "active")).toBe(4 * HOUR);
    expect(dayInterval(now, "2026-12-18", true, part, "active")).toBe(12 * HOUR);
    expect(dayInterval(now, "2026-12-08", true, part, "active")).toBe(DAY);
    expect(dayInterval(now, "2026-11-20", true, part, "active")).toBeNull();
    expect(dayInterval(now, "2026-12-15", true, look("2026-12-23T06:00:00", 10, 10), "active")).toBeNull();
    expect(dayInterval(now, "2026-12-22", true, look("2026-12-23T06:00:00", 10, 10), "active")).toBe(DAY);
    expect(dayInterval(now, "2026-12-24", true, undefined, "active")).toBeNull(); // the votes list has dates in 2042
  });

  test("nothing is due between ticks; a tick that starts seconds early still counts", () => {
    let st: PollState = {};
    const t0 = T("2026-12-23T09:00:05");
    for (const d of dueDays(t0, sat, st)) st = recordLook(st, t0, d, 0, 0);
    expect(dueDays(T("2026-12-23T09:30:03"), sat, st)).toEqual([]);
    expect(dueDays(T("2026-12-23T12:00:01"), sat, st)).toEqual(["2026-12-23"]);
  });

  test("a day list seen growing on its own day turns the fast pace on for that day and the week after", () => {
    let st = recordLook({}, T("2026-11-17T09:00:00"), "2026-11-17", 0, 0);
    st = recordLook(st, T("2026-11-17T14:00:00"), "2026-11-17", 8, 4);
    expect(st["2026-11-17"]!.live).toBe(true);
    expect(dueDays(T("2026-11-17T14:30:00"), new Set(), st)).toContain("2026-11-17");
    st = recordLook(st, T("2026-11-18T09:00:00"), "2026-11-18", 0, 0);
    expect(dueDays(T("2026-11-18T10:00:00"), new Set(), st)).toContain("2026-11-18");
    // speeches after midnight, already there at the first look, are not a live list
    expect(recordLook({}, T("2026-12-16T09:00:00"), "2026-12-16", 50, 0)["2026-12-16"]!.live).toBeUndefined();
  });

  test("no calendar, or a broken state row: ask", () => {
    const now = T("2026-12-23T14:00:00");
    expect(dueDays(now, null, {})).toContain("2026-12-16");
    expect(dueDays(now, new Set(), {})).toEqual(["2026-12-23", "2026-12-22", "2026-12-21", "2026-12-20"]);
    expect(dueDays(now, new Set(), { "2026-12-23": { at: "rubbish", n: 0, texts: 0 } })).toContain("2026-12-23");
    const hourAgo = Object.fromEntries(Array.from({ length: 29 }, (_, i) => [new Date(now - i * DAY).toISOString().slice(0, 10), look("2026-12-23T11:00:00")]));
    expect(dueDays(now, null, hourAgo)).toContain("2026-12-23");
    expect(dueDays(now, new Set(), hourAgo)).toEqual([]);
  });

  test("replay of 23 Nov – 20 Dec 2026: every text is met within a day, for about as many list requests as the old poll", () => {
    const h = JSON.parse(readFileSync(new URL("../fixtures/history/s158-autumn.json", import.meta.url), "utf8")) as { sat: string[]; texts: Record<string, Record<string, number>> };
    const arrivals = Object.entries(h.texts).map(([day, a]) => ({ day, a: Object.entries(a).map(([t, n]) => ({ t: T(`${t}:00:00`), n })) }));
    let st: PollState = {};
    let requests = 0;
    const found = new Map<string, number>();
    const waits: number[] = [];
    const from = T("2026-11-23T00:00:00"), to = T("2026-12-21T00:00:00");
    for (let now = T("2026-11-16T00:00:00"); now < to; now += HOUR / 2) {
      const hour = new Date(now).getUTCHours();
      if (hour < 9 && hour !== 3) continue; // launchd: 09:00–23:30, and the nightly run
      if (hour === 3 && now % HOUR) continue;
      const midnight = now - (now % DAY); // votes are known from the morning after, speeches once we have read them
      const sat = new Set([...h.sat.filter((d) => T(`${d}T00:00:00`) < midnight), ...found.keys()]);
      for (const day of dueDays(now, sat, st)) {
        if (now >= from) requests++;
        const x = arrivals.find((s) => s.day === day);
        const total = x && T(`${day}T00:00:00`) < midnight ? x.a.reduce((s, y) => s + y.n, 0) : 0;
        const met = x ? x.a.filter((y) => y.t <= now) : [];
        const texts = met.reduce((s, y) => s + y.n, 0);
        const before = found.get(day) ?? 0;
        if (texts > before) { found.set(day, texts); const last = Math.max(...met.map((y) => y.t)); waits.push((now - last) / HOUR); }
        st = recordLook(st, now, day, total, texts);
      }
    }
    const all = arrivals.filter((s) => s.day <= "2026-12-18").reduce((s, x) => s + x.a.filter((y) => y.t < to - DAY / 2).reduce((n, y) => n + y.n, 0), 0);
    const got = [...found.values()].reduce((a, b) => a + b, 0);
    console.log(`replay: ${requests} day-list requests in 28 days (old poll: 621), ${got}/${all} texts met, longest wait after they appeared ${Math.max(...waits).toFixed(1)} h`);
    expect(got).toBe(all);
    expect(requests).toBeLessThan(700);
    expect(Math.max(...waits)).toBeLessThanOrEqual(24);
  });
});

describe("watchdog rules", () => {
  const idle: WatchFacts = {
    lastFetchMin: 29, lastServiceStartMin: 29, lastPollMin: 29, lastNightlyMin: 380, lastWeeklyMin: 4700,
    crawlLockHeld: false, pausedUntil: null, blockedRuns: 0, waiting: null,
  };
  const now = T("2026-12-23T09:29:00");
  const kinds = (f: Partial<WatchFacts>, at = now) => watchProblems(at, { ...idle, ...f }).map((p) => p.kind);

  test("the false alarm of 2026-12-23 09:29 is quiet: one text 6 h old, last fetch 29 min ago", () => {
    expect(kinds({})).toEqual([]); // the waiting query returns nothing under 12 h
  });
  test("recess: nothing fetched for hours is not a problem while polls start", () => expect(kinds({ lastFetchMin: 600 }, T("2026-12-28T20:00:00"))).toEqual([]));
  test("a run that holds the lock and does not fetch is stuck; one that has just started is not", () => {
    expect(kinds({ crawlLockHeld: true, lastFetchMin: 45, lastServiceStartMin: 50 })).toEqual(["stuck"]);
    expect(kinds({ crawlLockHeld: true, lastFetchMin: 600, lastServiceStartMin: 1 })).toEqual([]);
  });
  test("texts passed over are reported with the id and a command, but not while a run is fetching", () => {
    const waiting = { n: 2, id: "rad20261222T111345", since: "2026-12-23 03:10", error: null };
    const [p] = watchProblems(now, { ...idle, waiting });
    expect(p!.kind).toBe("waiting");
    expect(p!.message).toContain("rad20261222T111345");
    expect(p!.message).toContain("ingest.sh poll");
    expect(kinds({ waiting, crawlLockHeld: true, lastFetchMin: 0 })).toEqual([]);
  });
  test("missed runs: polls only by day, nightly after 30 h, weekly after 8.5 days", () => {
    expect(kinds({ lastPollMin: 570 }, T("2026-12-23T08:59:00"))).toEqual([]);
    expect(kinds({ lastPollMin: 121 }, T("2026-12-23T11:01:00"))).toEqual(["poll"]);
    expect(kinds({ lastNightlyMin: 31 * 60, lastWeeklyMin: null })).toEqual(["nightly", "weekly"]);
  });
  test("a block is one message, not one per consequence", () => expect(kinds({ pausedUntil: "2026-12-24T09:00:00Z", lastNightlyMin: null })).toEqual(["ingest"]));
});

describe("ops/watchdog.sh", () => {
  test("alerts once while a problem lasts or flaps, and passes the message through", () => {
    const home = mkdtempSync(join(tmpdir(), "watchdog-"));
    mkdirSync(join(home, "althingi"));
    writeFileSync(join(home, "althingi", ".env"), "");
    for (const f of ["backup.ok", "archive.json"]) writeFileSync(join(home, "althingi", f), "");
    const out = join(home, "out"), sent = join(home, "sent"), send = join(home, "send.sh");
    writeFileSync(send, `#!/bin/bash\nprintf '%s\\n' "$1" >> ${sent}\n`); chmodSync(send, 0o755);
    writeFileSync(sent, "");
    const run = (report: string, cmd = `cat ${out}`) => {
      writeFileSync(out, report);
      Bun.spawnSync(["/bin/bash", fileURLToPath(new URL("../ops/watchdog.sh", import.meta.url))], { env: { ...process.env, HOME: home, WATCH_CMD: cmd, ALERT_CMD: send } });
      return readFileSync(sent, "utf8").split("\n").filter((l) => l && !/healthz|disk low/.test(l));
    };
    expect(run("")).toEqual([]);
    expect(run("waiting\t2 texts, try: this | log\n")).toEqual(["2 texts, try: this | log"]);
    expect(run("waiting\tstill\n")).toHaveLength(1);
    run(""); // one good check in between
    expect(run("waiting\tagain\n")).toHaveLength(1);
    writeFileSync(join(home, "althingi", "watchdog", "waiting"), String(Math.floor(Date.now() / 1000) - 7 * 3600));
    run("");
    expect(run("waiting\tnew\n")).toHaveLength(2);
    expect(run("", "false").at(-1)).toContain("ingest check failed");
    const old = Date.now() / 1000 - 37 * 3600;
    utimesSync(join(home, "althingi", "backup.ok"), old, old);
    expect(run("").at(-1)).toContain("no good backup");
    rmSync(join(home, "althingi", "archive.json"));
    expect(run("").at(-1)).toContain("public archive");
  });
});

// ---------------------------------------------------------------- against Postgres
const ADMIN = process.env.TEST_PG ?? "postgres://postgres:dev@localhost:5433/postgres";
const NAME = `althingi_schedule_test_${process.pid}`;
const fx = (p: string) => readFileSync(new URL(`../fixtures/${p}`, import.meta.url), "utf8");
let sql: Sql, admin: postgres.Sql, ok = false;

beforeAll(async () => {
  admin = postgres(ADMIN, { max: 1, onnotice: () => {} });
  try { await admin`select 1`; } catch (e) { console.warn("skipping schedule db tests (no Postgres):", (e as Error).message); return; }
  await admin.unsafe(`create database ${NAME}`);
  sql = connect(ADMIN.replace(/\/[^/]*$/, `/${NAME}`));
  await migrate(sql);
  await upsertSessions(sql, parseSessions(fx("lthing.xml")));
  ok = true;
});
afterAll(async () => {
  if (!ok) return;
  await sql.end();
  await admin.unsafe(`drop database ${NAME} with (force)`);
  await admin.end();
});

function client(routes: [RegExp, () => Response][]) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(url);
    return routes.find(([re]) => re.test(url))?.[1]() ?? new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  const f = new Fetcher({ minGapMs: 0, backoffMs: [], sleep: async () => {}, fetchImpl });
  return { c: new ServiceClient(sql, mkdtempSync(join(tmpdir(), "raw-")), f), calls };
}
const pendingRow = (id: string, day: string, ageHours: number) => sql`
  insert into speeches (id, lthing, fundur, member_id, member_name, speech_date, started, type, xml_url, text_state, created_at)
  values (${id}, 158, 1, null, 'X', ${day}, ${day}, 'ræða', ${`https://www.althingi.is/xml/158/raedur/${id}.xml`}, 'pending', now() - make_interval(hours => ${ageHours}))`;

describe("poll against Postgres", () => {
  test("a text linked by another step is fetched although it is not from today; then the poll goes quiet", async () => {
    if (!ok) return;
    const day = new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const id = "rad20180306T163325";
    await pendingRow(id, "2018-03-06", 6);
    const { c, calls } = client([
      [/raedulisti\/\?dagur=/, () => new Response("<ræðulisti></ræðulisti>")],
      [/\/raedur\/rad/, () => new Response(fx("sample/speech_d20180306_rad20180306T163325_xml.xml"))],
    ]);
    const lines: string[] = [];
    const n = await poll(c, { log: (l) => lines.push(l) });
    expect(lines.join("\n")).toContain("texts: 1 ok");
    expect(n).toBeGreaterThan(0);
    expect((await sql`select text_state from speeches where id = ${id}`)[0]!.text_state).toBe("done");
    expect(Object.keys((await getState<PollState>(sql, "poll_days"))!)).toContain(day);
    calls.length = 0;
    expect(await poll(c)).toBe(0);
    expect(calls).toEqual([]);
    await sql`delete from speeches where id = ${id}`;
  });

  test("a linked text that is missing stays pending without being asked for on every tick, and the watchdog names it", async () => {
    if (!ok) return;
    const id = `rad${new Date().toISOString().slice(0, 10).replace(/-/g, "")}T000001`;
    await pendingRow(id, new Date().toISOString().slice(0, 10), 13);
    const { c, calls } = client([[/raedulisti\/\?dagur=/, () => new Response("<ræðulisti></ræðulisti>")]]);
    await poll(c); await poll(c);
    expect(calls.filter((u) => u.includes(id))).toHaveLength(1);
    expect((await sql`select text_state from speeches where id = ${id}`)[0]!.text_state).toBe("pending");
    const report = await watchReport(sql);
    expect(report.find((l) => l.startsWith("waiting\t"))).toContain(id);
    await sql`delete from speeches where id = ${id}`;
    expect((await watchReport(sql)).some((l) => l.startsWith("waiting\t"))).toBe(false);
  });

  test("matters: --touched takes those with newer votes or documents; --weekly adds only open ones quiet for 4 weeks", async () => {
    if (!ok) return;
    expect(TERMINAL_STATUS.test("Fyrirspurninni var svarað skriflega.")).toBe(true);
    expect(TERMINAL_STATUS.test("Fyrirspurninni hefur ekki verið svarað.")).toBe(false);
    const cur = (await sql`select max(lthing) as l from sessions`)[0]!.l as number;
    const m = (nr: number, days: number, status: string) => sql`
      insert into matters (lthing, cls, nr, title, status_text, detail_fetched_at) values (${cur}, 'A', ${nr}, 't', ${status}, now() - make_interval(days => ${days}))`;
    await m(1, 1, "Bíður 1. umræðu."); await m(2, 10, "Bíður 1. umræðu."); await m(3, 30, "Bíður 1. umræðu."); await m(4, 30, "Fyrirspurninni var svarað skriflega.");
    await sql`insert into votes (id, lthing, cls, nr, voted_at, kind_label) values (1, ${cur}, 'A', 1, now() - interval '3 hours', 'x'), (2, ${cur}, 'A', 2, '2042-11-18', 'x')`;
    const asked = async (o: object) => {
      const { c, calls } = client([]);
      const before = await sql`select nr, detail_fetched_at from matters where cls = 'A'`;
      await matters(c, cur, cur, o);
      for (const b of before) await sql`update matters set detail_fetched_at = ${b.detail_fetched_at} where nr = ${b.nr} and cls = 'A'`;
      await sql`delete from raw_fetch where url like '%thingmal/%'`;
      return calls.map((u) => Number(/malnr=(\d+)/.exec(u)![1]));
    };
    expect(await asked({ touched: true })).toEqual([1]);
    expect(await asked({ weekly: true })).toEqual([1, 3]);
  });
});
