import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aboutMd } from "../src/agent-docs.ts";
import { ARCHIVE_URL, TABLES, archiveInfo, buildArchive, pgArray, shrunk } from "../src/archive.ts";
import { AboutPage } from "../src/pages.tsx";

const dir = mkdtempSync(join(tmpdir(), "archive-"));
afterAll(() => rmSync(dir, { recursive: true }));

/** A dump with one row per table, columns in reverse and one extra, as pg_restore prints it. */
function dump(over: Record<string, Record<string, string>> = {}, skip = ""): string {
  let out = "--\n-- PostgreSQL database dump\n--\nSET client_encoding = 'UTF8';\n";
  for (const [name, t] of Object.entries(TABLES)) {
    if (name === skip) continue;
    const cols = [...t.cols.split(", ").map((c) => c.split(" ")[0]!), "internal"].reverse();
    out += `COPY public.${name} (${cols.map((c) => (c === "no" ? '"no"' : c)).join(", ")}) FROM stdin;\n`;
    out += `${cols.map((c) => over[name]?.[c] ?? (/id$/.test(c) ? "1" : "\\N")).join("\t")}\n\\.\n\n`;
  }
  return out;
}
/** Seven bytes at a time, so rows and letters are split between chunks. */
async function* bytes(s: string) { const b = new TextEncoder().encode(s); for (let i = 0; i < b.length; i += 7) yield b.subarray(i, i + 7); }
let n = 0;
const build = (s: string, file = join(dir, `${n++}.sqlite`)) => buildArchive(bytes(s), file, { date: "2026-12-23" }).then((rows) => ({ rows, db: new Database(file, { readonly: true }) }));

describe("the public archive", () => {
  test("text survives: tabs, line breaks, backslashes, Icelandic letters, interjections, booleans", async () => {
    const { rows, db } = await build(dump({
      paragraphs: { seq: "3", text: "Hæstv. forseti.\\tÞað\\ner \\\\ ðæö", interjections: '{Já.,"Jú, \\\\"jú\\\\"."}' },
      speeches: { provisional: "t", reply_to_inferred: "f", member_name: "Ögmundur" },
    }));
    expect(rows).toEqual(Object.fromEntries(Object.keys(TABLES).map((t) => [t, 1])));
    expect(db.query("select text, interjections, seq from paragraphs").get()).toEqual({ text: "Hæstv. forseti.\tÞað\ner \\ ðæö", interjections: '["Já.","Jú, \\"jú\\"."]', seq: 3 });
    expect(db.query("select member_name, provisional, reply_to_inferred, debate from speeches").get()).toEqual({ member_name: "Ögmundur", provisional: 1, reply_to_inferred: 0, debate: null });
    expect(db.query("select value from about where key = 'date'").get()).toEqual({ value: "2026-12-23" });
  });
  test("an incomplete dump is refused", async () => {
    const whole = dump();
    expect(build(whole.slice(0, whole.lastIndexOf("\\.")))).rejects.toThrow("ends inside paragraphs");
    expect(build(dump({}, "votes"))).rejects.toThrow("no rows for votes");
    expect(build(dump({ paragraphs: { speech_id: "rad-unknown" } }))).rejects.toThrow("without a speech");
    expect(build(whole.replace("audio_url", "other"))).rejects.toThrow("no column speeches.audio_url");
  });
  test("arrays, and a table that lost rows", () => {
    expect(pgArray("{}")).toEqual([]);
    expect(pgArray('{Já.,"a, b","c \\"d\\""}')).toEqual(["Já.", "a, b", 'c "d"']);
    expect(shrunk({ a: 100, b: 98 }, { a: 100, b: 100 })).toEqual(["b 100 → 98"]);
    expect(shrunk({ a: 1 })).toEqual([]);
  });
  test("/um links to it once it exists", async () => {
    const before = process.env.ARCHIVE_INFO;
    process.env.ARCHIVE_INFO = join(dir, "archive.json");
    try {
      expect(archiveInfo()).toBeNull();
      expect(String(await AboutPage({}))).not.toContain(ARCHIVE_URL);
      writeFileSync(process.env.ARCHIVE_INFO, JSON.stringify({ date: "2026-12-23", bytes: 412_300_000, sha256: "", rows: {} }));
      const page = String(await AboutPage({ archive: archiveInfo() }));
      expect(page).toContain(`href="${ARCHIVE_URL}"`); expect(page).toContain("412 MB"); expect(page).toContain('id="gogn"');
      expect(aboutMd(archiveInfo())).toContain(ARCHIVE_URL);
    } finally { if (before === undefined) delete process.env.ARCHIVE_INFO; else process.env.ARCHIVE_INFO = before; }
  });
});
