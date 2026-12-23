// The posting-list engine against Postgres (docs/PERFORMANCE.md §7): same matches, same scores, never stale facts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { type Sql, connect, migrate, refreshCorpusState, upsertSessions, upsertSpeechIndex } from "../src/db.ts";
import { PLAIN, refreshSegments, spread } from "../src/engine.ts";
import { resetCorpusState } from "../src/corpus.ts";
import { ingestSpeechXml } from "../src/ingest.ts";
import { lemmaText } from "../src/lemma.ts";
import { parseSessions, parseSpeechList } from "../src/parse.ts";
import { PostingsBuilder, type RankPart, type Segment, decodeSegment, encodePar, nearMatches, parseTsVector, phraseMatches, rankSegment } from "../src/postings.ts";
import { search } from "../src/search.ts";

const ADMIN = process.env.TEST_PG ?? "postgres://postgres:dev@localhost:5433/postgres";
const dir = new URL("../fixtures/sample/", import.meta.url);
const fx = (p: string) => readFileSync(new URL(`../fixtures/${p}`, import.meta.url), "utf8");

const segmentOf = (vectors: string[]): { seg: Segment; postings: Map<string, Uint8Array> } => {
  const b = new PostingsBuilder();
  const factor = vectors.map((v, i) => 1 / Math.log(b.add(i, v) + 1));
  const meta = { id: vectors.map((_, i) => `s${i}`), started: vectors.map(() => "2026-01-01 00:00:00"), member: [], party: [], cls: [], nr: [], dict: [], type: [], debate: [], office: [], capacity: [] };
  return { postings: new Map(b.entries()), seg: decodeSegment({ lthing: 1, rev: 1, n_par: vectors.length, par: encodePar(vectors.map((_, i) => i), vectors.map(() => 0), factor, factor), meta: JSON.stringify(meta) }) };
};

describe("postings (pure)", () => {
  test("tsvector text: weights, repeats, quotes and backslashes", () => {
    const got: [string, number[]][] = [];
    parseTsVector(String.raw`'a':1A,300A '''it''s':2 'b\\c':3A,4 'nopos'`, (l, p) => got.push([l, p]));
    expect(got).toEqual([["a", [2, 600]], ["'it's", [5]], ["b\\c", [6, 9]], ["nopos", []]]);
  });
  test("filters by speech, needs every part, accepts a compound by its parts", () => {
    const { seg, postings } = segmentOf(["'a':1A 'b':2A", "'a':1A", "'p':1A 'q':9A 'b':3A"]);
    const par = (parts: RankPart[], allowed?: Uint8Array) => [...rankSegment(seg, parts, postings, { allowed }).par];
    expect(par([{ lemmas: ["a"] }])).toEqual([0, 1]);
    expect(par([{ lemmas: ["a"] }], Uint8Array.of(0, 1, 1))).toEqual([1]);
    expect(par([{ lemmas: ["a"] }, { lemmas: ["b"] }])).toEqual([0]);
    expect(par([{ lemmas: ["a"], allOf: [["p"], ["q", "zz"]] }, { lemmas: ["b"] }])).toEqual([0, 2]);
    expect(par([{ lemmas: ["zz"] }])).toEqual([]);
  });
});

describe("word order (pure)", () => {
  const { postings } = segmentOf(["'a':1,5 'b':2,9 'c':3", "'a':2 'b':1", "'a':1 'b':2,4 'n':12", "'a':1,2,3 'n':9"]);
  test("phrases: consecutive and in order, every occurrence counted, repeated words, several phrases", () => {
    expect([...phraseMatches([["a", "b"]], postings)]).toEqual([[0, 1], [2, 1]]);
    expect([...phraseMatches([["a", "a"]], postings)]).toEqual([[3, 2]]);
    expect([...phraseMatches([["a", "b"], ["b", "c"]], postings)]).toEqual([[0, 2]]);
    expect(phraseMatches([["a", "zz"]], postings).size).toBe(0);
  });
  test("a number must be within the gap of a word", () => {
    expect([...nearMatches(["n"], ["a", "b"], 8, postings)].sort()).toEqual([2, 3]);
    expect([...nearMatches(["n"], ["a"], 8, postings)]).toEqual([3]);
    expect(nearMatches(["zz"], ["a"], 8, postings).size).toBe(0);
  });
});

describe("variety", () => {
  test("a repeated matter steps back, order by score holds, nothing is lost", () => {
    const s = [10, 9.9, 9.8, 9, 8, 1], g = ["a", "a", "a", "b", null, "a"], got: number[] = [];
    const out = spread([0, 1, 2, 3, 4, 5], (i) => s[i]!, (i) => g[i]!, { floor: 1, halfLife: 1, repeat: 0.85, repeatFloor: 0.5 }, (i, v) => { got[i] = v; });
    expect(out).toEqual([0, 3, 1, 4, 2, 5]);
    for (let k = 1; k < out.length; k++) expect(got[out[k]!]!).toBeLessThanOrEqual(got[out[k - 1]!]!);
  });
});

let sql: Sql, admin: postgres.Sql, ok = false;
const name = `althingi_postings_${process.pid}`;
beforeAll(async () => {
  admin = postgres(ADMIN, { max: 1, onnotice: () => {} });
  try { await admin`select 1`; } catch (e) { console.warn("skipping postings db tests (no Postgres at TEST_PG):", (e as Error).message); return; }
  await admin.unsafe(`create database ${name}`);
  sql = connect(ADMIN.replace(/\/[^/]*$/, `/${name}`));
  await migrate(sql);
  await upsertSessions(sql, parseSessions(fx("lthing.xml")));
  await upsertSpeechIndex(sql, parseSpeechList(fx("days/d20180306.xml")), lemmaText);
  for (const f of readdirSync(dir)) {
    const id = f.match(/^speech_.*_(rad20180306T\d{6})_xml\.xml$/)?.[1];
    if (id) await ingestSpeechXml(sql, id, readFileSync(new URL(f, dir), "utf8"));
  }
  // a second session, so ranking has to merge segments
  await sql`update speeches set lthing = 147 where id in (select id from speeches where text_state = 'done' order by id limit 2)`;
  await sql`select speech_index_refresh(array(select id from speeches where text_state = 'done'))`;
  await refreshSegments(sql, { log: () => {} });
  await refreshCorpusState(sql);
  ok = true;
}, 60_000);
afterAll(async () => { if (sql) await sql.end(); if (ok) await admin.unsafe(`drop database ${name} with (force)`); await admin?.end(); });
const reload = async () => { await refreshCorpusState(sql); resetCorpusState(sql); };

describe("engine vs Postgres", () => {
  test("ts_rank_cd is reproduced for random one- to three-part queries over real vectors", async () => {
    if (!ok) return;
    const rows = await sql<{ v: string }[]>`select search_vector::text as v from paragraphs order by speech_id, seq`;
    const { seg, postings } = segmentOf(rows.map((r) => r.v));
    const words = [...postings.keys()].filter((w) => /^\p{L}+$/u.test(w)).sort((a, b) => postings.get(b)!.length - postings.get(a)!.length).slice(0, 150);
    let seed = 7, compared = 0;
    const pick = () => words[(seed = (seed * 1103515245 + 12345) & 0x7fffffff) % words.length]!;
    for (let k = 0; k < 120; k++) {
      const parts: RankPart[] = Array.from({ length: (k % 3) + 1 }, (_, i) => ({ lemmas: k % 2 ? [pick()] : [pick(), pick()], ...(k % 5 === 0 && i === 0 ? { allOf: [[pick()], [pick(), pick()]] } : {}) }));
      const g = (l: string[]) => `(${l.map((x) => `'${x}'`).join(" | ")})`;
      const q = parts.map((p) => `(${g(p.lemmas)}${p.allOf ? ` | (${p.allOf.map(g).join(" & ")})` : ""})`).join(" & ");
      const want = await sql<{ i: number; r: number }[]>`
        select (row_number() over (order by speech_id, seq))::int - 1 as i, case when search_vector @@ to_tsquery('simple', ${q})
          then ts_rank_cd('{0.3,0.2,0.4,1.0}', search_vector, to_tsquery('simple', ${q}), 1) end::float8 as r from paragraphs`;
      const hits = want.filter((x) => x.r !== null);
      const got = rankSegment(seg, parts, postings);
      expect([...got.par], q).toEqual(hits.map((x) => x.i));
      hits.forEach((x, i) => { compared++; expect(Math.abs(got.score[i]! - x.r)).toBeLessThan(1e-5 * x.r + 1e-9); });
    }
    expect(compared).toBeGreaterThan(300);
  }, 30_000);

  test("search(): engine and SQL path return the same page, filters, orders and paging included", async () => {
    if (!ok) return;
    const day = "2018-03-06";
    for (const p of [{ q: "forseti" }, { q: "mál" }, { q: "ráðherra spurning" }, { q: '"virðulegi forseti"' }, { q: "forseti", lthing: 147 }, { q: "forseti", type: "andsvar" },
      { q: "forseti", dateFrom: day, dateTo: day }, { q: "forseti", dateTo: "2018-03-05" }, { q: "forseti", sort: "newest" as const }, { q: "forseti", sort: "oldest" as const }]) {
      const pages = async () => {
        const out: unknown[] = [];
        let cursor: string | undefined, total: number | undefined;
        do {
          const r = await search(sql, { ...p, taste: PLAIN, limit: 2, cursor, withTotal: !cursor, currentLthing: 148 });
          total ??= r.total;
          out.push(...r.hits.map((h) => [h.speechId, h.matchingParagraphs, h.score.toFixed(4), h.paragraphs.map((x) => x.seq)]));
          cursor = r.nextCursor ?? undefined;
        } while (cursor);
        return { total, out };
      };
      const engine = await pages();
      process.env.ALTHINGI_SEARCH = "sql"; await reload(); // a version bump empties the caches
      try { expect(engine, JSON.stringify(p)).toEqual(await pages()); } finally { delete process.env.ALTHINGI_SEARCH; await reload(); }
    }
    expect((await search(sql, { q: "forseti", withTotal: true })).total).toBeGreaterThan(2);
  });

  test("refresh: rebuilds only stale sessions, carries fact fixes, and a reader with old facts recovers", async () => {
    if (!ok) return;
    const log: string[] = [];
    const run = async (quick = false) => { log.length = 0; await refreshSegments(sql, { log: (s) => log.push(s), quick }); return [...log]; };
    expect(await run()).toEqual([]);
    // a poll refreshes the running session's rows to the same values: no rewrite, no reload
    const revs = () => sql`select lthing, rev from search_segment order by lthing`;
    const before = await revs();
    await sql`select speech_index_refresh(array(select id from speech_index))`;
    expect(await run(true)).toEqual([]);
    expect(await revs()).toEqual(before);
    // a fact changes without the text changing
    await sql`update speech_index set party_id = 99 where lthing = 147`;
    expect(await run(true)).toEqual([]); // quick leaves closed sessions alone
    expect((await run()).length).toBe(1);
    await reload();
    expect((await search(sql, { q: "forseti", partyId: 99 })).hits.length).toBeGreaterThan(0);
    // text changes; the web process has NOT seen a new corpus version yet and still answers correctly
    const [s] = await sql<{ id: string }[]>`select id from speech_index where lthing = 147 order by id limit 1`;
    await sql`update paragraphs set lemma_text = 'einstaktorð' where speech_id = ${s!.id} and seq = 0`;
    await sql`select speech_index_refresh(array[${s!.id}])`;
    expect((await run(true))[0]).toContain("segment 147");
    expect((await search(sql, { q: "einstaktorð" })).hits.map((h) => h.speechId)).toEqual([s!.id]);
  });
});
