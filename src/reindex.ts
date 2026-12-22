// Re-derive lemma_text, lemma_seq and paragraph_tokens from the stored paragraph text. No recrawl, ever.
// Targets paragraphs whose token row is missing or was built by another lemma-is version; newest speeches first.
// The stale speeches are listed once up front: asking for "the next stale batch" re-reads the whole table every time.
// Interrupted runs resume where they stopped. Shards (`shard: [i, n]`) split the speeches between parallel processes.
import type { Sql } from "./db.ts";
import { refreshSpeechIndex, writeTokens } from "./db.ts";
import { analyze, lemmaVersion } from "./lemma.ts";

export interface ReindexStats { paragraphs: number; speechesMarked: number; version: string }

export async function reindex(sql: Sql, opts: { batch?: number; limit?: number; shard?: [number, number]; log?: (s: string) => void } = {}): Promise<ReindexStats> {
  const version = lemmaVersion();
  const batch = opts.batch ?? 2000;
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const [shard, shards] = opts.shard ?? [0, 1];
  const stale = (await sql<{ id: string }[]>`
    select s.id from speeches s
    where abs(hashtext(s.id)::bigint) % ${shards} = ${shard}
      and exists (
        select 1 from paragraphs p left join paragraph_tokens t on t.speech_id = p.speech_id and t.seq = p.seq
        where p.speech_id = s.id and (t.speech_id is null or t.lemma_is_version <> ${version}))
    order by s.started desc, s.id`).map((r) => r.id);
  opts.log?.(`reindex: ${stale.length} stale speeches`);
  const speechesPerBatch = Math.max(1, Math.ceil(batch / 4)); // about 4 paragraphs a speech
  let done = 0;
  for (let i = 0; i < stale.length && done < limit; i += speechesPerBatch) {
    const rows = await sql<{ speech_id: string; seq: number; text: string }[]>`
      select p.speech_id, p.seq, p.text
      from paragraphs p
      left join paragraph_tokens t on t.speech_id = p.speech_id and t.seq = p.seq
      where p.speech_id = any(${stale.slice(i, i + speechesPerBatch)}::text[])
        and (t.speech_id is null or t.lemma_is_version <> ${version})
      order by p.speech_id desc, p.seq
      limit ${Number.isFinite(limit) ? limit - done : null}`;
    if (rows.length === 0) continue;
    const out = rows.map((r) => ({ r, a: analyze(r.text) }));
    await sql.begin(async (tx) => {
      await tx`
        update paragraphs p set lemma_text = v.lt, lemma_parts = v.lp, lemma_seq = v.ls
        from unnest(${out.map((o) => o.r.speech_id)}::text[], ${out.map((o) => o.r.seq)}::int[],
                    ${out.map((o) => o.a.lemmaText)}::text[], ${out.map((o) => o.a.lemmaParts)}::text[],
                    ${out.map((o) => o.a.lemmaSeq)}::text[]) as v(sid, sq, lt, lp, ls)
        where p.speech_id = v.sid and p.seq = v.sq`;
      await writeTokens(tx, out.map((o) => ({ speechId: o.r.speech_id, seq: o.r.seq, tokens: o.a.tokens })), version);
      await refreshSpeechIndex(tx, [...new Set(out.map((o) => o.r.speech_id))]);
    });
    done += rows.length;
    opts.log?.(`reindex: ${done} paragraphs, ${Math.min(i + speechesPerBatch, stale.length)}/${stale.length} speeches`);
  }
  const marked = await sql`
    update speeches s set lemma_is_version = ${version}
    where s.text_state = 'done' and s.lemma_is_version is distinct from ${version}
      and not exists (
        select 1 from paragraphs p left join paragraph_tokens t on t.speech_id = p.speech_id and t.seq = p.seq
        where p.speech_id = s.id and (t.speech_id is null or t.lemma_is_version <> ${version}))
    returning s.id`;
  return { paragraphs: done, speechesMarked: marked.length, version };
}
