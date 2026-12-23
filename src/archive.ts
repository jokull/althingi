// The public archive (docs/RUNBOOK.md, "Backups and the public archive"): one SQLite file built from the text of a
// Postgres dump (`pg_restore --data-only -f -`), so building it also proves that the backup in R2 can be read.
// ops/archive.sh runs scripts/archive.ts with this; the site reads the description it leaves in ~/althingi/archive.json.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const ARCHIVE_URL = "https://althingi-gogn.solberg.is/althingi.zip";

interface Table { cols: string; key?: string; index?: string[] }
/** What the public file holds: "name TYPE" per column. Internal tables, lemmas and search indexes stay out. */
export const TABLES: Record<string, Table> = {
  sessions: { cols: "lthing INTEGER, period TEXT, starts TEXT, ends TEXT", key: "lthing" },
  parties: { cols: "id INTEGER, name TEXT", key: "id" },
  members: { cols: "id INTEGER, name TEXT, born TEXT, abbr TEXT, cv_url TEXT", key: "id" },
  seats: { cols: "member_id INTEGER, lthing INTEGER, kind TEXT, abbr TEXT, party_id INTEGER, constituency TEXT, from_date TEXT, to_date TEXT", index: ["member_id, from_date"] },
  committees: { cols: "id INTEGER, name TEXT, abbr TEXT, first_lthing INTEGER", key: "id" },
  sittings: { cols: "lthing INTEGER, fundur INTEGER, name TEXT, starts TEXT, ends TEXT", key: "lthing, fundur" },
  matters: { cols: "lthing INTEGER, cls TEXT, nr INTEGER, title TEXT, subtitle TEXT, type_label TEXT, status_text TEXT, question_to TEXT, html_url TEXT", key: "lthing, cls, nr" },
  matter_sponsors: { cols: "lthing INTEGER, cls TEXT, nr INTEGER, seq INTEGER, member_id INTEGER, abbr TEXT, office TEXT", key: "lthing, cls, nr, seq" },
  documents: { cols: "lthing INTEGER, nr INTEGER, matter_cls TEXT, matter_nr INTEGER, type TEXT, title TEXT, issued TEXT, html_url TEXT, pdf_url TEXT", key: "lthing, nr" },
  votes: { cols: "id INTEGER, lthing INTEGER, cls TEXT, nr INTEGER, voted_at TEXT, kind_label TEXT, doc_nr INTEGER, method TEXT, result TEXT, yes INTEGER, no INTEGER, abstain INTEGER, unanimous INTEGER, html_url TEXT", key: "id", index: ["lthing, cls, nr"] },
  ballots: { cols: "vote_id INTEGER, member_id INTEGER, choice TEXT", key: "vote_id, member_id", index: ["member_id"] },
  speeches: {
    cols: "id TEXT, lthing INTEGER, fundur INTEGER, member_id INTEGER, member_name TEXT, role_kind TEXT, role_title TEXT, office TEXT, speech_date TEXT, started TEXT, ended TEXT, type TEXT, debate TEXT, matter_cls TEXT, matter_nr INTEGER, reply_to_id TEXT, reply_to_inferred INTEGER, word_count INTEGER, text_state TEXT, text_source TEXT, provisional INTEGER, html_url TEXT, audio_url TEXT",
    key: "id", index: ["member_id, speech_date", "speech_date", "lthing, matter_cls, matter_nr"],
  },
  paragraphs: { cols: "speech_id TEXT, seq INTEGER, text TEXT, interjections TEXT", key: "speech_id, seq" },
};

const ESC: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
const field = (raw: string): string | null =>
  raw === "\\N" ? null : raw.includes("\\") ? raw.replace(/\\(.)/gs, (_, c: string) => ESC[c] ?? c) : raw;

/** A one-dimensional Postgres text[] literal. */
export function pgArray(s: string): string[] {
  const out: string[] = [];
  for (const m of s.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/gs)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/gs, "$1") : m[2]!);
  return out;
}

async function* lines(input: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of input) {
    const buf = rest.length ? Buffer.concat([rest, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let at = 0;
    for (let nl; (nl = buf.indexOf(10, at)) !== -1; at = nl + 1) yield buf.subarray(at, nl);
    rest = Buffer.from(buf.subarray(at));
  }
  if (rest.length) yield rest;
}

/** Fills `file` from the COPY blocks in `input` and returns the rows per table. Throws unless every table arrived whole. */
export async function buildArchive(input: AsyncIterable<Uint8Array>, file: string, about: Record<string, string>): Promise<Record<string, number>> {
  const db = new Database(file, { create: true });
  db.run("pragma journal_mode = off"); db.run("pragma synchronous = off");
  const counts: Record<string, number> = {};
  for (const [name, t] of Object.entries(TABLES)) db.run(`create table ${name} (${t.cols}${t.key ? `, primary key (${t.key})` : ""})`);
  let open: { name: string; insert: (row: Buffer) => void } | null = null;
  db.run("begin");
  for await (const line of lines(input)) {
    if (open) {
      if (line.length === 2 && line[0] === 92 && line[1] === 46) { open = null; continue; } // "\."
      open.insert(line); counts[open.name]!++;
      continue;
    }
    const m = line[0] === 67 ? /^COPY public\.(\w+) \((.*)\) FROM stdin;$/.exec(line.toString()) : null; // "C"
    if (!m) continue;
    const name = m[1]!, t = TABLES[name];
    if (!t) throw new Error(`unexpected table ${name} in the dump`);
    const have = m[2]!.split(", ").map((c) => c.replaceAll('"', ""));
    const want = t.cols.split(", ").map((c) => c.split(" ") as [string, string]);
    const at = want.map(([c]) => { const i = have.indexOf(c); if (i < 0) throw new Error(`the dump has no column ${name}.${c}`); return i; });
    const stmt = db.prepare(`insert into ${name} values (${want.map(() => "?").join(", ")})`);
    counts[name] = 0;
    open = { name, insert: (row) => {
      const cells: Buffer[] = [];
      let from = 0;
      for (let tab; (tab = row.indexOf(9, from)) !== -1; from = tab + 1) cells.push(row.subarray(from, tab));
      cells.push(row.subarray(from));
      if (cells.length !== have.length) throw new Error(`${name}: ${cells.length} fields, expected ${have.length}`);
      stmt.run(...want.map(([c, type], i) => {
        const v = field(cells[at[i]!]!.toString());
        if (v === null) return null;
        if (c === "interjections") { const a = pgArray(v); return a.length ? JSON.stringify(a) : null; }
        return type === "INTEGER" ? (v === "t" ? 1 : v === "f" ? 0 : Number(v)) : v;
      }));
    } };
  }
  if (open) throw new Error(`the dump ends inside ${open.name}`);
  const missing = Object.keys(TABLES).filter((t) => !counts[t]);
  if (missing.length) throw new Error(`the dump has no rows for ${missing.join(", ")}`);
  db.run("commit");
  for (const [name, t] of Object.entries(TABLES)) t.index?.forEach((c, i) => db.run(`create index ${name}_${i + 1} on ${name} (${c})`));
  db.run("create table about (key text primary key, value text)");
  for (const [k, v] of Object.entries(about)) db.run("insert into about values (?, ?)", [k, v]);
  const check = db.query("pragma quick_check").get() as { quick_check: string };
  if (check.quick_check !== "ok") throw new Error(`sqlite: ${check.quick_check}`);
  const orphans = db.query("select count(*) as n from paragraphs where speech_id not in (select id from speeches)").get() as { n: number };
  if (orphans.n) throw new Error(`${orphans.n} paragraphs without a speech`);
  db.close();
  return counts;
}

/** Tables that lost more than 1 % of their rows since the last archive: a reason not to replace it. */
export function shrunk(now: Record<string, number>, before: Record<string, number> = {}): string[] {
  return Object.entries(before).filter(([t, n]) => (now[t] ?? 0) < n * 0.99).map(([t, n]) => `${t} ${n} → ${now[t] ?? 0}`);
}

export interface ArchiveInfo { date: string; bytes: number; sha256: string; rows: Record<string, number> }
export const archiveInfoPath = () => process.env.ARCHIVE_INFO ?? join(homedir(), "althingi", "archive.json");
/** The archive now online, as the last upload described it; null when there is none. */
export function archiveInfo(): ArchiveInfo | null {
  try { return JSON.parse(readFileSync(archiveInfoPath(), "utf8")) as ArchiveInfo; } catch { return null; }
}
