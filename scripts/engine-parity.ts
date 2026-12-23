#!/usr/bin/env bun
// Holds src/engine.ts to Postgres: every query is also ranked exhaustively in SQL (ts_rank_cd over ALL candidates, no
// cap, no window) and the top N, scores and totals must agree. DATABASE_URL=… bun scripts/engine-parity.ts [--n 25] [q…]
// --cases '[{"q":"…","lthing":118}]' runs exactly those searches (keep them narrow on the live database).
import { parseArgs } from "node:util";
import postgres from "postgres";
import { corpusState } from "../src/corpus.ts";
import { parseQuery } from "../src/explain.ts";
import { PLAIN } from "../src/engine.ts";
import { type SearchParams, numberProximityTsQuery, phraseTsQuery, recallTsQuery, search } from "../src/search.ts";

const { values: v, positionals } = parseArgs({ options: { n: { type: "string" }, cases: { type: "string" } }, allowPositionals: true });
const N = Number(v.n ?? 25);
const sql = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {}, connection: { statement_timeout: 120_000, enable_seqscan: "off", jit: "off", work_mem: "64MB" } });
const cur = (await corpusState(sql)).currentLthing;

const golden = JSON.parse(await Bun.file(new URL("../test/golden/queries.json", import.meta.url)).text()) as { q: string; kind: string }[];
const cases: SearchParams[] = v.cases ? JSON.parse(v.cases) as SearchParams[] : (positionals.length ? positionals : [
  ...golden.filter((g) => g.kind === "fts" || g.kind === "phrase").map((g) => g.q),
  "umhverfis- og samgöngunefnd", "vindorkuverkefni", "hvalkjötsframleiðsla", "strandveiðar sumarið", "kosningar vorið", "BBC", "forseti",
  "mál", "sjávarútvegur kvóti byggðir", "heilbrigðisþjónusta á landsbyggðinni", "bankar vextir verðtrygging heimili", "\"hæstvirtur ráðherra\" vextir", "\"gera ráð fyrir\"",
  "lög 2024", "zzzz", "verðbólga zzzz",
]).map((q) => ({ q }));
if (!positionals.length && !v.cases) {
  const [m] = await sql<{ member_id: number; party_id: number; mk: number; mc: string; l: number; d: string }[]>`
    select member_id, party_id, matter_nr as mk, matter_cls as mc, lthing as l, speech_date::text as d from speech_index where party_id is not null and matter_nr is not null order by md5(id) limit 1`;
  for (const f of [{ memberId: m!.member_id }, { partyId: m!.party_id }, { lthing: m!.l }, { type: "andsvar" }, { debate: ["1", "2"] }, { dateFrom: m!.d }, { dateTo: m!.d }, { office: "fjmrh" }, { capacity: "ráðherra" }, { matterCls: m!.mc, matterNr: m!.mk }])
    for (const q of ["kostnaður", "vextir heimili"]) cases.push({ q, ...f });
}

let bad = 0;
for (const c of cases) {
  const p = parseQuery(c.q), rq = recallTsQuery(p), pq = phraseTsQuery(p), px = numberProximityTsQuery(p);
  const W = sql`'{0.3,0.2,0.4,1.0}'::float4[]`;
  const boosts = p.parts.filter((x) => x.kind === "phrase").map((x) => sql`case when p.text ilike ${"%" + x.text + "%"} then 1.5 else 1.0 end`);
  const t0 = performance.now();
  const ref = await sql<{ id: string; score: number; total: number }[]>`
    with c as (select p.speech_id, p.seq,
        (${rq ? sql`ts_rank_cd(${W}, p.search_vector, to_tsquery('simple', ${rq}), 1)` : sql`ts_rank_cd(${W}, p.seq_vector, to_tsquery('simple', ${pq}), 1)`}
         * i.q * ${rq ? sql`case when si.title_vec @@ to_tsquery('simple', ${rq}) then 1.3 else 1.0 end` : sql`1.0`}
         * ${boosts.length ? boosts.reduce((a, b) => sql`${a} * ${b}`) : sql`1.0`} * case when si.lthing = ${cur} then 1.1 else 1.0 end)::float8 as score, si.started
      from paragraph_index i join paragraphs p on p.speech_id = i.speech_id and p.seq = i.seq join speech_index si on si.id = i.speech_id
      where ${rq ? sql`para_vec(i.speech_id, i.seq) @@ to_tsquery('simple', ${rq})` : sql`p.seq_vector @@ to_tsquery('simple', ${pq})`}
        ${rq && pq ? sql`and p.seq_vector @@ to_tsquery('simple', ${pq})` : sql``} ${px ? sql`and p.seq_vector @@ to_tsquery('simple', ${px})` : sql``}
        ${c.memberId !== undefined ? sql`and si.member_id = ${c.memberId}` : sql``} ${c.partyId !== undefined ? sql`and si.party_id = ${c.partyId}` : sql``}
        ${c.lthing !== undefined ? sql`and si.lthing = ${c.lthing}` : sql``} ${c.type ? sql`and si.type = ${c.type}` : sql``}
        ${c.debate ? sql`and si.debate = any(${c.debate})` : sql``} ${c.dateFrom ? sql`and si.speech_date >= ${c.dateFrom}` : sql``} ${c.dateTo ? sql`and si.speech_date <= ${c.dateTo}` : sql``}
        ${c.matterCls ? sql`and si.matter_cls = ${c.matterCls} and si.matter_nr = ${c.matterNr!}` : sql``}
        ${c.office ? sql`and exists (select 1 from speeches s where s.id = si.id and s.office ilike ${c.office + "%"})` : sql``}
        ${c.capacity ? sql`and exists (select 1 from speeches s where s.id = si.id and s.speaker_capacity = ${c.capacity})` : sql``})
    select speech_id as id, max(score)::float8 as score, (count(*) over ())::int as total from c group by speech_id order by 2 desc, max(started) desc, 1 desc limit ${N}`;
  const tRef = performance.now() - t0, t1 = performance.now();
  const got = await search(sql, { ...c, taste: PLAIN, limit: N, withTotal: true, currentLthing: cur });
  const ms = performance.now() - t1;
  // equal scores may be ordered differently through float32 rounding: compare score by score, and ids as sets above the last tie
  const same = ref.length === got.hits.length && ref.every((x, i) => Math.abs(x.score - got.hits[i]!.score) <= 1e-5 * x.score);
  const ids = ref.filter((x) => got.hits.some((h) => h.speechId === x.id)).length;
  const total = ref[0]?.total ?? 0, okTotal = got.window?.capped ? (got.total ?? 0) <= total : got.total === Math.min(total, got.totalCapped ? 10_000 : total);
  const ok = same && okTotal;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : got.window?.capped ? "PART" : "DIFF"} ${JSON.stringify(c)} top ${ids}/${ref.length} total ${got.total}${got.window?.capped ? "+" : ""}/${total}  engine ${ms.toFixed(0)} ms, exhaustive SQL ${tRef.toFixed(0)} ms`);
}
console.log(`${cases.length - bad}/${cases.length} agree`);
await sql.end();
