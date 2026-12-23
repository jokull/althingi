-- 0009: posting lists for ranking (docs/PERFORMANCE.md §7). Additive; the SQL ranking path keeps working without them.
--
-- Ranking used to read the search_vector of every candidate paragraph: up to 3,000 random heap + TOAST reads per query.
-- Here a word's occurrences in one session are ONE value: which paragraphs, at which positions, at which weight. That is
-- everything ts_rank_cd needs, so a query reads a few dozen index-adjacent rows and never touches `paragraphs`.
create table if not exists search_segment (
  lthing    int primary key,
  rev       int not null,                -- bumped with every rebuild; search_postings.rev must match
  built_at  timestamptz not null default now(),
  n_par     int not null,
  par       bytea not null,              -- per paragraph ordinal: int32 speech ordinal[], int32 seq[], float32 factor[]
  meta      text not null,               -- columnar JSON of the speeches, in ordinal order (src/postings.ts SegmentMeta)
  meta_hash text not null                -- facts (party, member, type) change without the text changing
);
create table if not exists search_postings (
  lemma  text not null,
  lthing int  not null,
  rev    int  not null,
  data   bytea not null,                 -- src/postings.ts encodePostings: varint doc gap, count, position gaps + weight bit
  primary key (lemma, lthing)
);
alter table search_postings alter column data set storage external; -- varints do not compress; skip the attempt
create index if not exists search_postings_lthing on search_postings (lthing);
