// Member portraits for the share cards: assets/photos/<memberId>.jpg, listed in assets/photos/photos.json with source,
// licence and credit. Upkeep and rules: `bun scripts/photos.ts` (docs/RUNBOOK.md, "Member photos").
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Sql } from "./db.ts";

export const PHOTO_DIR = new URL("../assets/photos/", import.meta.url).pathname;
export const MANIFEST = `${PHOTO_DIR}photos.json`;

export interface Photo {
  memberId: number; name: string; wikidata: string;
  /** Wikimedia Commons file name and page */
  file: string; page: string;
  licence: string; licenceUrl: string | null; artist: string;
  /** the line on the card: "Mynd: <photographer> / Alþingi", or the CC credit with its licence */
  credit: string;
  w: number; h: number; sha256: string;
  /** x and y as in CSS object-position (0 = left/top, 1 = right/bottom); zoom ≥ 1 enlarges a small face */
  crop: { x: number; y: number; zoom: number };
  /** true only after somebody has looked at the picture and its crop; nothing else is shown */
  checked: boolean;
}
/** Files looked at and turned down, so that --fetch does not offer them again. */
export interface Dropped { memberId: number; name: string; file: string; reason: string }
export interface Manifest { _readme: string[]; photos: Photo[]; dropped: Dropped[] }

export const readManifest = (): Manifest => JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
export const photoPath = (memberId: number) => `${PHOTO_DIR}${memberId}.jpg`;
export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function load(): Map<number, Photo> {
  try {
    return new Map(readManifest().photos.filter((p) => p.checked).map((p) => [p.memberId, p]));
  } catch (e) {
    console.error(`photos: ${MANIFEST} is unreadable, all cards fall back to initials: ${(e as Error).message}`);
    return new Map();
  }
}
/** Checked photos by member id. Read once at start: a change needs a deploy or restart. */
export const PHOTOS = load();

export interface Coverage {
  lthing: number; sitting: number; sittingWithPhoto: number; members: number; membersWithPhoto: number; speeches: number; speechesWithPhoto: number;
  missing: { id: number; name: string; sitting: boolean; speeches: number }[];
}
/** Who has a photo, over everyone with a speech in the collection or a seat in the latest session. */
export async function photoCoverage(sql: Sql): Promise<Coverage> {
  const rows = await sql<{ id: number; name: string; sitting: boolean; speeches: number; lthing: number }[]>`
    with cur as (select max(lthing) as l from seats),
         sit as (select distinct member_id as id from seats, cur where lthing = cur.l),
         sp as (select member_id as id, count(*)::int as n from speech_index where member_id is not null group by 1)
    select m.id, m.name, sit.id is not null as sitting, coalesce(sp.n, 0) as speeches, cur.l as lthing
    from members m cross join cur left join sit on sit.id = m.id left join sp on sp.id = m.id
    where sit.id is not null or sp.n > 0 order by 3 desc, 4 desc, m.id`;
  const has = (r: { id: number }) => PHOTOS.has(r.id);
  const sum = (rs: typeof rows[number][]) => rs.reduce((a, r) => a + r.speeches, 0);
  const sitting = rows.filter((r) => r.sitting);
  return {
    lthing: rows[0]?.lthing ?? 0, sitting: sitting.length, sittingWithPhoto: sitting.filter(has).length, members: rows.length, membersWithPhoto: rows.filter(has).length,
    speeches: sum(rows), speechesWithPhoto: sum(rows.filter(has)), missing: rows.filter((r) => !has(r)).map(({ id, name, sitting, speeches }) => ({ id, name, sitting, speeches })),
  };
}
/** One line for routine output (`bun scripts/ingest.ts status`). */
export const coverageLine = (c: Coverage) => `photos: ${c.sittingWithPhoto} of ${c.sitting} sitting members; bun scripts/photos.ts`;
