// The search engine over sql/0009 (docs/PERFORMANCE.md §7): builds one segment per session (ingest `post`), keeps the
// speech facts of every segment in memory, and ranks the whole corpus from posting lists. No request reads `paragraphs`
// to rank. A segment and its postings share a `rev`; a reader that sees another rev reloads the segment and retries.
import { createHash } from "node:crypto";
import type { Sql } from "./db.ts";
import {
  MAX_LEMMAS, PostingsBuilder, type RankPart, type Segment, type SegmentMeta, decodeSegment, encodePar, lemmasOf, nearMatches, phraseMatches, rankSegment,
} from "./postings.ts";

// ---------------------------------------------------------------- build (ingest side)

const metaRows = (sql: Sql, lthing: number) => sql<{ id: string; started: string; member_id: number | null; party_id: number | null; type: string; debate: string; matter_cls: string | null; matter_nr: number | null; office: string | null; capacity: string | null }[]>`
  select si.id, si.started::text, si.member_id, si.party_id, si.type, si.debate, si.matter_cls, si.matter_nr, s.office, s.speaker_capacity as capacity
  from speech_index si join speeches s on s.id = si.id where si.lthing = ${lthing} order by si.id collate "C"`;

function encodeMeta(rows: Awaited<ReturnType<typeof metaRows>>): string {
  const dict = new Map<string, number>();
  const code = (s: string | null) => { if (s === null) return -1; let i = dict.get(s); if (i === undefined) dict.set(s, (i = dict.size)); return i; };
  const m: SegmentMeta = {
    id: rows.map((r) => r.id), started: rows.map((r) => r.started), member: rows.map((r) => r.member_id), party: rows.map((r) => r.party_id),
    cls: rows.map((r) => r.matter_cls), nr: rows.map((r) => r.matter_nr), dict: [],
    type: rows.map((r) => code(r.type)), debate: rows.map((r) => code(r.debate)), office: rows.map((r) => code(r.office)), capacity: rows.map((r) => code(r.capacity)),
  };
  m.dict = [...dict.keys()];
  return JSON.stringify(m);
}
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

/** Rebuild one session's segment and postings from the stored vectors, swapped in one transaction. */
export async function buildSegment(sql: Sql, lthing: number, force = false): Promise<{ paragraphs: number; lemmas: number; unchanged: boolean }> {
  const builtAt = (await sql<{ t: Date }[]>`select now() as t`)[0]!.t; // before reading: rows refreshed meanwhile count as newer
  const speeches = await metaRows(sql, lthing);
  const ord = new Map(speeches.map((r, i) => [r.id, i]));
  const b = new PostingsBuilder(), sb = new PostingsBuilder();
  const hash = createHash("md5");
  const speech: number[] = [], seq: number[] = [], factor: number[] = [], seqFactor: number[] = [];
  for (let i = 0; i < speeches.length; i += 500) {
    const ids = speeches.slice(i, i + 500).map((r) => r.id);
    const rows = await sql<{ speech_id: string; seq: number; q: number; v: string; sv: string }[]>`
      select i.speech_id, i.seq, i.q, p.search_vector::text as v, p.seq_vector::text as sv from paragraph_index i
      join paragraphs p on p.speech_id = i.speech_id and p.seq = i.seq
      where i.speech_id = any(${ids}::text[]) order by i.speech_id collate "C", i.seq`;
    for (const r of rows) {
      hash.update(`${r.speech_id}/${r.seq}/${r.q}/${r.v}/${r.sv}\n`);
      const n = b.add(speech.length, r.v), m = sb.add(speech.length, r.sv);
      speech.push(ord.get(r.speech_id)!); seq.push(r.seq);
      factor.push(n > 0 ? Number(r.q) / Math.log(n + 1) : 0); // ts_rank_cd's length normalisation (flag 1) × the static score
      seqFactor.push(m > 0 ? Number(r.q) / Math.log(m + 1) : 0);
    }
  }
  const meta = encodeMeta(speeches), content = hash.update(meta).digest("hex");
  const same = await sql`update search_segment set built_at = ${builtAt} where lthing = ${lthing} and content_hash = ${content} returning lthing`;
  if (same.length && !force) return { paragraphs: speech.length, lemmas: b.size, unchanged: true };
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('search_segment'), ${lthing})`;
    const [s] = await tx<{ rev: number }[]>`
      insert into search_segment (lthing, rev, built_at, n_par, par, meta, meta_hash, content_hash)
      values (${lthing}, 1, ${builtAt}, ${speech.length}, ${Buffer.from(encodePar(speech, seq, factor, seqFactor))}, ${meta}, ${md5(meta)}, ${content})
      on conflict (lthing) do update set rev = search_segment.rev + 1, built_at = excluded.built_at, n_par = excluded.n_par,
        par = excluded.par, meta = excluded.meta, meta_hash = excluded.meta_hash, content_hash = excluded.content_hash returning rev`;
    for (const [table, src] of [["search_postings", b], ["search_sequence", sb]] as const) {
      await tx`delete from ${tx(table)} where lthing = ${lthing}`;
      let rows: { lemma: string; lthing: number; rev: number; data: Buffer }[] = [];
      const flush = async () => { if (rows.length) await tx`insert into ${tx(table)} ${tx(rows)}`; rows = []; };
      for (const [lemma, data] of src.entries()) {
        rows.push({ lemma, lthing, rev: s!.rev, data: Buffer.from(data) });
        if (rows.length === 5000) await flush();
      }
      await flush();
    }
  });
  return { paragraphs: speech.length, lemmas: b.size, unchanged: false };
}

/**
 * Bring segments up to date (ingest `post`): rebuild sessions whose index rows are newer than their segment, and unless
 * `quick` also rewrite the facts of closed sessions where a party, member or type fix changed them.
 */
export async function refreshSegments(sql: Sql, o: { log: (s: string) => void; quick?: boolean; force?: boolean }): Promise<number> {
  const state = await sql<{ lthing: number; stale: boolean }[]>`
    select x.lthing, (g.lthing is null or x.built > g.built_at or x.n <> json_array_length(g.meta::json -> 'id')) as stale
    from (select lthing, max(built_at) as built, count(*)::int as n from speech_index group by lthing) x
    left join search_segment g on g.lthing = x.lthing order by x.lthing desc`;
  let n = 0;
  for (const { lthing, stale } of state) {
    const t0 = Date.now();
    if (!stale && !o.force) {
      if (o.quick) continue;
      const meta = encodeMeta(await metaRows(sql, lthing));
      // ids are part of the hash: an unchanged id list is what keeps the ordinals of the postings valid
      const [g] = await sql<{ meta_hash: string; ids: string }[]>`select meta_hash, (meta::json -> 'id')::text as ids from search_segment where lthing = ${lthing}`;
      if (g!.meta_hash === md5(meta)) continue;
      if (JSON.stringify(JSON.parse(g!.ids)) === JSON.stringify((JSON.parse(meta) as SegmentMeta).id)) {
        await sql`update search_segment set meta = ${meta}, meta_hash = ${md5(meta)}, content_hash = null where lthing = ${lthing}`;
        o.log(`post: search facts ${lthing} updated`); n++;
        continue;
      }
    }
    const r = await buildSegment(sql, lthing, o.force);
    if (r.unchanged) continue;
    o.log(`post: search segment ${lthing}: ${r.paragraphs} paragraphs, ${r.lemmas} lemmas in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    n++;
  }
  const gone = await sql`delete from search_segment g where not exists (select 1 from speech_index si where si.lthing = g.lthing) returning lthing`;
  for (const t of ["search_postings", "search_sequence"]) if (gone.length) await sql`delete from ${sql(t)} where lthing = any(${gone.map((g) => g.lthing)}::int[])`;
  return n;
}

// ---------------------------------------------------------------- load (request side)

interface Loaded { version: number; segments: Map<number, Segment & { metaHash: string }>; loading: Promise<void> | null }
// one copy per database, not per pool: the web and MCP pools read the same corpus
const engines = new Map<string, Loaded>();
const dbKey = (sql: Sql) => `${sql.options.host}:${sql.options.port}/${sql.options.database}`;

async function loadSegments(sql: Sql, e: Loaded): Promise<void> {
  const heads = await sql<{ lthing: number; rev: number; meta_hash: string }[]>`select lthing, rev, meta_hash from search_segment`;
  const next = new Map(e.segments);
  for (const l of next.keys()) if (!heads.some((h) => h.lthing === l)) next.delete(l);
  for (const h of heads) {
    const have = next.get(h.lthing);
    if (have && have.rev === h.rev && have.metaHash === h.meta_hash) continue;
    const [r] = await sql<{ lthing: number; rev: number; n_par: number; par: Uint8Array; meta: string; meta_hash: string }[]>`
      select lthing, rev, n_par, par, meta, meta_hash from search_segment where lthing = ${h.lthing}`;
    if (r) next.set(r.lthing, { ...decodeSegment(r), metaHash: r.meta_hash });
  }
  e.segments = next;
}

/** The loaded segments, refreshed when the corpus version moves. Null when none are built (the caller uses the SQL path). */
export async function segments(sql: Sql, version: number, force = false): Promise<Map<number, Segment> | null> {
  if (process.env.ALTHINGI_SEARCH === "sql") return null;
  let e = engines.get(dbKey(sql));
  if (!e) engines.set(dbKey(sql), (e = { version: -1, segments: new Map(), loading: null }));
  if (e.version !== version || force) {
    const cur = e;
    cur.loading ??= loadSegments(sql, cur).then(() => { cur.version = version; }).finally(() => { cur.loading = null; });
    await cur.loading;
  }
  return e.segments.size ? e.segments : null;
}

// ---------------------------------------------------------------- query

export interface EngineFilters {
  memberId?: number; type?: string; lthing?: number; matterCls?: string; matterNr?: number; partyId?: number;
  office?: string; capacity?: string; debate?: string[]; from?: string; to?: string;
}
export interface RankedSpeech { speech_id: string; started: string; score: number; seqs: number[]; scores: number[]; n_par: number }
/** A ranked list kept compact (typed arrays): 10,000 speeches are ~0.4 MB in the cache. */
export class Ranked {
  constructor(private segs: Segment[], private seg: Uint16Array, private sp: Int32Array, private s1: Float64Array, private s2: Float64Array,
    private q1: Int32Array, private q2: Int32Array, private n: Int32Array, readonly length: number, readonly total: number) {}
  at(i: number): RankedSpeech {
    const m = this.segs[this.seg[i]!]!.meta, k = this.sp[i]!, two = this.q2[i]! >= 0;
    return { speech_id: m.id[k]!, started: m.started[k]!, score: this.s1[i]!, seqs: two ? [this.q1[i]!, this.q2[i]!] : [this.q1[i]!],
      scores: two ? [this.s1[i]!, this.s2[i]!] : [this.s1[i]!], n_par: this.n[i]! };
  }
}

/** the ranked list kept per query; `total` still counts every matching speech */
export const LIST_CAP = 10_000;
/** phrase hits whose text is read for the as-written boost: batches until nothing below can reach the first page */
const BOOST_BATCH = 200, BOOST_PARALLEL = 3, BOOST_CAP = 3_000, BOOST_PAGE = 25;

function allowedSpeeches(s: Segment, f: EngineFilters): Uint8Array | null | "none" {
  if (f.lthing !== undefined && f.lthing !== s.lthing) return "none";
  const m = s.meta;
  const tests: ((i: number) => boolean)[] = [];
  if (f.memberId !== undefined) tests.push((i) => m.member[i] === f.memberId);
  if (f.partyId !== undefined) tests.push((i) => m.party[i] === f.partyId);
  const oneOf = (col: number[], ok: (v: string) => boolean) => { const set = new Set(m.dict.flatMap((v, i) => (ok(v) ? [i] : []))); tests.push((i) => set.has(col[i]!)); };
  if (f.type) oneOf(m.type, (v) => v === f.type);
  if (f.debate?.length) oneOf(m.debate, (v) => f.debate!.includes(v));
  if (f.capacity) oneOf(m.capacity, (v) => v === f.capacity);
  if (f.office) { const p = f.office.toLowerCase(); oneOf(m.office, (v) => v.toLowerCase().startsWith(p)); }
  if (f.matterCls && f.matterNr !== undefined) tests.push((i) => m.cls[i] === f.matterCls && m.nr[i] === f.matterNr);
  // `started` is 'YYYY-MM-DD hh:mm:ss': the date is its prefix
  if (f.from) tests.push((i) => m.started[i]!.slice(0, 10) >= f.from!);
  if (f.to) tests.push((i) => m.started[i]!.slice(0, 10) <= f.to!);
  if (!tests.length) return null;
  const out = new Uint8Array(s.nSpeech);
  let any = false;
  for (let i = 0; i < s.nSpeech; i++) if (tests.every((t) => t(i))) { out[i] = 1; any = true; }
  return any ? out : "none";
}

/**
 * The default order's judgement beyond word statistics (docs/DECISIONS.md "Default ranking"). Both only reorder: nothing is
 * hidden and totals do not change.
 * - recency: a speech keeps `floor` of its score however old it is; the rest halves every `halfLife` years. Smooth, so a
 *   strong old speech still beats a weak new one (Icesave, stóriðja).
 * - variety: each further speech on the same matter counts `repeat` times the one before, never below `repeatFloor`.
 */
export interface Taste { floor: number; halfLife: number; repeat: number; repeatFloor: number }
export const TASTE: Taste = { floor: 0.55, halfLife: 5, repeat: 0.85, repeatFloor: 0.5 };
export const PLAIN: Taste = { floor: 1, halfLife: 1, repeat: 1, repeatFloor: 1 };

export interface EngineQuery {
  taste: Taste;
  /** recall words (AND of parts); empty for a phrase-only query */
  words: RankPart[];
  /** quoted phrases as lemma sequences: consecutive, in order */
  phrases: string[][];
  /** every number must stand within `gap` tokens of one of these words */
  near: { numbers: string[]; words: string[]; gap: number } | null;
  filters: EngineFilters;
  order: "score" | "newest" | "oldest";
  currentLthing: number;
  /** speeches on a matter whose title matches the words score higher */
  titleMatters: Set<string>;
  /** the text-dependent multiplier (phrase as written) per key index, 1 to maxBoost; null when there is none */
  boost: ((ids: string[], seqs: number[]) => Promise<Map<number, number>>) | null;
  maxBoost: number;
}

/** Null when the engine cannot answer (nothing built, or too many lemmas). */
export async function rankCorpus(sql: Sql, version: number, q: EngineQuery): Promise<Ranked | null> {
  let segs = await segments(sql, version);
  if (!segs) return null;
  const lemmas = lemmasOf(q.words);
  if (lemmas.length > MAX_LEMMAS) return null;
  const seqLemmas = [...new Set([...q.phrases.flat(), ...(q.near ? [...q.near.numbers, ...q.near.words] : [])])];
  if (!lemmas.length && !q.phrases.length) return null;
  type Row = { lemma: string; lthing: number; rev: number; data: Uint8Array };
  const fetch = (table: string, ls: string[]) => ls.length ? sql<Row[]>`
    select lemma, lthing, rev, data from ${sql(table)} where lemma = any(${ls}::text[])
      ${q.filters.lthing !== undefined ? sql`and lthing = ${q.filters.lthing}` : sql``}` : Promise.resolve([] as Row[]);
  const read = () => Promise.all([fetch("search_postings", lemmas), fetch("search_sequence", seqLemmas)]);
  const stale = (rows: Row[][]) => rows.some((t) => t.some((r) => segs!.get(r.lthing)?.rev !== r.rev));
  let rows = await read();
  if (stale(rows)) { // a session was rebuilt since the facts were loaded
    segs = await segments(sql, version, true);
    if (!segs) return null;
    rows = await read();
    if (stale(rows)) throw new Error("search segments changed twice during a query");
  }
  const group = (rs: Row[]) => {
    const m = new Map<number, Map<string, Uint8Array>>();
    for (const r of rs) { let x = m.get(r.lthing); if (!x) m.set(r.lthing, (x = new Map())); x.set(r.lemma, r.data); }
    return m;
  };
  const words = group(rows[0]!), sequence = group(rows[1]!), none = new Map<string, Uint8Array>();

  const list = [...segs.values()];
  const byTime = q.order !== "score";
  // matching paragraphs over all segments
  const hits: { g: number; par: Int32Array; score: Float64Array }[] = [];
  list.forEach((s, g) => {
    const allowed = allowedSpeeches(s, q.filters);
    if (allowed === "none") return;
    const sq = sequence.get(s.lthing) ?? none;
    const phrase = q.phrases.length ? phraseMatches(q.phrases, sq) : null;
    if (phrase && !phrase.size) return;
    const near = q.near ? nearMatches(q.near.numbers, q.near.words, q.near.gap, sq) : null;
    if (near && !near.size) return;
    let h: { par: Int32Array; score: Float64Array };
    if (q.words.length) {
      h = rankSegment(s, q.words, words.get(s.lthing) ?? none, { allowed });
      if (phrase || near) {
        const keep: number[] = [];
        h.par.forEach((d, i) => { if ((!phrase || phrase.has(d)) && (!near || near.has(d))) keep.push(i); });
        const from = h;
        h = { par: Int32Array.from(keep, (i) => from.par[i]!), score: Float64Array.from(keep, (i) => from.score[i]!) };
      }
    } else {
      const par = [...phrase!.keys()].filter((d) => (!allowed || allowed[s.parSpeech[d]!]) && (!near || near.has(d))).sort((a, b) => a - b);
      h = { par: Int32Array.from(par), score: Float64Array.from(par, (d) => 0.3 * phrase!.get(d)! * s.parSeqFactor[d]!) };
    }
    if (h.par.length) hits.push({ g, par: h.par, score: h.score });
  });
  const day = (t: string) => Date.parse(`${t.slice(0, 10)}T00:00:00Z`) / 86_400_000;
  // age counts from the newest speech in the corpus, not from today: the same corpus version always ranks the same
  const newestDay = Math.max(...list.map((s) => (s.nSpeech ? day(s.meta.started.reduce((a, b) => (a > b ? a : b))) : 0)));
  // query-dependent boosts that hold for a whole speech
  for (const h of hits) {
    const s = list[h.g]!, m = s.meta, now = s.lthing === q.currentLthing ? 1.1 : 1;
    let lastK = -1, recency = 1;
    for (let i = 0; i < h.par.length; i++) {
      const k = s.parSpeech[h.par[i]!]!;
      if (!byTime && q.taste.floor < 1) {
        if (k !== lastK) { lastK = k; recency = q.taste.floor + (1 - q.taste.floor) * 0.5 ** ((newestDay - day(m.started[k]!)) / 365.25 / q.taste.halfLife); }
        h.score[i]! *= recency;
      }
      if (now !== 1) h.score[i]! *= now;
      if (q.titleMatters.size && m.nr[k] !== null && q.titleMatters.has(`${s.lthing}/${m.cls[k]}/${m.nr[k]}`)) h.score[i]! *= 1.3;
    }
  }
  if (q.boost && !byTime) await applyBoost(list, hits, q);

  // best two paragraphs per speech (a speech's paragraphs are adjacent ordinals)
  const seg: number[] = [], sp: number[] = [], s1: number[] = [], s2: number[] = [], q1: number[] = [], q2: number[] = [], n: number[] = [];
  for (const h of hits) {
    const s = list[h.g]!;
    for (let i = 0; i < h.par.length; ) {
      const k = s.parSpeech[h.par[i]!]!;
      let a = -1, b = -1, sa = -Infinity, sb = -Infinity, c = 0;
      for (; i < h.par.length && s.parSpeech[h.par[i]!] === k; i++, c++) {
        const v = byTime ? 1 : h.score[i]!;
        if (v > sa) { sb = sa; b = a; sa = v; a = h.par[i]!; } else if (v > sb) { sb = v; b = h.par[i]!; }
      }
      seg.push(h.g); sp.push(k); s1.push(sa); s2.push(b < 0 ? 0 : sb); q1.push(s.parSeq[a]!); q2.push(b < 0 ? -1 : s.parSeq[b]!); n.push(c);
    }
  }
  const total = seg.length;
  let order = Array.from({ length: total }, (_, i) => i);
  const started = (i: number) => list[seg[i]!]!.meta.started[sp[i]!]!, id = (i: number) => list[seg[i]!]!.meta.id[sp[i]!]!;
  const late = (a: number, b: number) => { const x = started(a), y = started(b); return x < y ? 1 : x > y ? -1 : id(a) < id(b) ? 1 : -1; };
  if (!byTime && total > LIST_CAP) { // keep the best LIST_CAP before the full sort
    const floor = Float64Array.from(s1).sort()[total - LIST_CAP]!;
    order = order.filter((i) => s1[i]! >= floor);
  }
  order.sort(q.order === "newest" ? late : q.order === "oldest" ? (a, b) => late(b, a) : (a, b) => s1[b]! - s1[a]! || late(a, b));
  if (!byTime && q.taste.repeat < 1) {
    order = spread(order, (i) => s1[i]!, (i) => { const m = list[seg[i]!]!.meta, k = sp[i]!; return m.nr[k] === null ? null : `${seg[i]}/${m.cls[k]}/${m.nr[k]}`; }, q.taste, (i, v) => { s1[i] = v; });
  }
  if (order.length > LIST_CAP) order.length = LIST_CAP;
  const pick = <T extends { from(a: number[], f: (i: number) => number): InstanceType<any> }>(t: T, src: number[]) => t.from(order, (i) => src[i]!);
  return new Ranked(list, pick(Uint16Array, seg), pick(Int32Array, sp), pick(Float64Array, s1), pick(Float64Array, s2), pick(Int32Array, q1), pick(Int32Array, q2), pick(Int32Array, n), order.length, total);
}

/** Greedy re-order of a list sorted by score: the n-th item of a group counts repeat^n. Output scores never increase. */
export function spread(order: number[], score: (i: number) => number, group: (i: number) => string | null, t: Taste, set: (i: number, v: number) => void): number[] {
  // demoted items wait in one queue per penalty step; within a step they arrive in falling score order, so heads suffice
  const steps: { i: number; v: number }[][] = [], heads: number[] = [], seen = new Map<string, number>(), out: number[] = [];
  const max = Math.ceil(Math.log(t.repeatFloor) / Math.log(t.repeat));
  const take = (i: number, v: number) => { out.push(i); set(i, v); };
  const drain = (bar: number) => {
    for (;;) {
      let b = -1;
      for (let k = 0; k < steps.length; k++) { const x = steps[k]?.[heads[k]!]; if (x && x.v > bar && (b < 0 || x.v > steps[b]![heads[b]!]!.v)) b = k; }
      if (b < 0) return;
      const x = steps[b]![heads[b]!++]!;
      take(x.i, x.v);
    }
  };
  for (const i of order) {
    const s = score(i), g = group(i), n = g === null ? 0 : seen.get(g) ?? 0;
    if (g !== null) seen.set(g, n + 1);
    drain(s); // everything demoted that still beats this one goes first
    if (n === 0) { take(i, s); continue; }
    const k = Math.min(n, max);
    while (steps.length <= k) { steps.push([]); heads.push(0); }
    steps[k]!.push({ i, v: s * Math.max(t.repeatFloor, t.repeat ** n) });
  }
  drain(-1);
  return out;
}

/** The only part of a score that needs the text: read it for the best candidates, stop when no other can reach page 1. */
async function applyBoost(list: Segment[], hits: { g: number; par: Int32Array; score: Float64Array }[], q: EngineQuery): Promise<void> {
  const cand: { h: number; i: number; score: number }[] = [];
  hits.forEach((x, h) => { for (let i = 0; i < x.par.length; i++) cand.push({ h, i, score: x.score[i]! }); });
  cand.sort((a, b) => b.score - a.score);
  const best = new Map<number, number>(); // speech → its best final score so far
  for (let at = 0; at < Math.min(cand.length, BOOST_CAP); ) {
    const batches = Array.from({ length: BOOST_PARALLEL }, (_, k) => cand.slice(at + k * BOOST_BATCH, at + (k + 1) * BOOST_BATCH)).filter((b) => b.length);
    at += BOOST_PARALLEL * BOOST_BATCH;
    await Promise.all(batches.map(async (b) => {
      const where = b.map((c) => { const s = list[hits[c.h]!.g]!, d = hits[c.h]!.par[c.i]!; return { id: s.meta.id[s.parSpeech[d]!]!, seq: s.parSeq[d]!, key: hits[c.h]!.g * 1e7 + s.parSpeech[d]! }; });
      const mult = await q.boost!(where.map((w) => w.id), where.map((w) => w.seq));
      b.forEach((c, i) => {
        const v = c.score * (mult.get(i) ?? 1);
        hits[c.h]!.score[c.i] = v;
        if (v > (best.get(where[i]!.key) ?? 0)) best.set(where[i]!.key, v);
      });
    }));
    const page = [...best.values()].sort((a, b) => b - a)[BOOST_PAGE];
    if (page !== undefined && at < cand.length && cand[at]!.score * q.maxBoost <= page) break;
  }
}
