-- 0012: the word ORDER side of sql/0009, same encoding: every token of paragraphs.seq_vector, stopwords and numbers
-- included. Phrases ("hér á landi") and "fjárlög 2026" are answered from here, over the whole corpus, not by rechecking
-- candidate paragraphs one page at a time. Additive.
create table if not exists search_sequence (
  lemma  text not null,
  lthing int  not null,
  rev    int  not null,
  data   bytea not null,
  primary key (lemma, lthing)
);
alter table search_sequence alter column data set storage external;
create index if not exists search_sequence_lthing on search_sequence (lthing);
