#!/usr/bin/env bun
// pg_restore --data-only -f - … | bun scripts/archive.ts DATE DIR   (run by ops/archive.sh)
// Writes DIR/althingi.sqlite, DIR/LESTUMIG.txt and DIR/rows.json. DATE is the day of the dump.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ATTRIBUTION } from "../src/agent-docs.ts";
import { archiveInfo, buildArchive, shrunk } from "../src/archive.ts";

const [date, dir] = process.argv.slice(2);
if (!date || !dir) { console.error("usage: archive.ts DATE DIR < sql"); process.exit(2); }
const rows = await buildArchive(Bun.stdin.stream(), join(dir, "althingi.sqlite"), { date, source: "https://althingi.solberg.is", attribution: ATTRIBUTION });
const less = shrunk(rows, archiveInfo()?.rows);
if (less.length) { console.error(`fewer rows than in the last archive, not replacing it: ${less.join(", ")}`); process.exit(1); }
writeFileSync(join(dir, "rows.json"), JSON.stringify(rows));
writeFileSync(join(dir, "LESTUMIG.txt"), `Ræður Alþingis – gagnasafn
Gögn til og með ${date}. Skráin er endurnýjuð mánaðarlega og kemur þá í stað þeirrar eldri.
https://althingi.solberg.is/um

althingi.sqlite er SQLite-gagnagrunnur. Hann má opna með DB Browser for SQLite, DuckDB, Python (sqlite3) og fleiri forritum.

  speeches         ræður (${rows.speeches}); text_state = 'done' ef textinn fylgir
  paragraphs       texti ræðnanna, ein lína á málsgrein; interjections = framíköll (JSON)
  members, seats   þingmenn og þingseta þeirra: flokkur, kjördæmi og tímabil
  parties          þingflokkar
  matters, matter_sponsors, documents   þingmál, flutningsmenn og þingskjöl
  votes, ballots   atkvæðagreiðslur og atkvæði hvers þingmanns
  sessions, sittings, committees        þing, þingfundir og nefndir
  about            dagsetning og heimildir

Ræðutexti er til frá október 1991. provisional = 1 merkir bráðabirgðatexta Alþingis.
reply_to_inferred = 1 merkir að tengingin við fyrri ræðu er áætluð en ekki úr gögnum Alþingis.

Dæmi: ræður eftir flokki ræðumanns á ræðudegi

  select p.name, count(*) from speeches s
  join seats t on t.member_id = s.member_id and t.lthing = s.lthing and t.kind <> 'með varamann'
    and s.speech_date between t.from_date and coalesce(t.to_date, '9999')
  join parties p on p.id = t.party_id
  group by 1 order by 2 desc;

Heimildir og réttindi

Gögnin koma frá Alþingi (https://www.althingi.is). Um þau gilda skilmálar Alþingis og beri textum ekki saman gildir það
sem stendur á vef þess. Vefurinn er ekki á vegum Alþingis og gerir ekki tilkall til réttinda yfir gögnunum.

Ræður með text_source = 'igc-parla-2026' (1991–2004) eru úr Íslensku risamálheildinni, þingræðumálheild (IGC-Parla 2026),
Stofnun Árna Magnússonar í íslenskum fræðum, http://hdl.handle.net/20.500.12537/393, með leyfinu CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/). Textinn er klipptur úr TEI-skrám og skipt í málsgreinar.
Þeirra þarf að geta ef textinn er notaður.

In English: speeches, votes, bills and members of the Icelandic parliament as one SQLite database, replaced monthly.
Source: Alþingi, whose terms apply. Speech texts from 1991–2004 (text_source = 'igc-parla-2026') are from IGC-Parla 2026,
The Árni Magnússon Institute for Icelandic Studies, CC BY 4.0, cut from TEI files and split into paragraphs.
`);
console.log(JSON.stringify(rows));
