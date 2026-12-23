#!/usr/bin/env bun
// Portraits for the share cards. Rules and when to run it: docs/RUNBOOK.md, "Member photos".
//   DATABASE_URL=… bun scripts/photos.ts            who has no photo, coverage, problems in the manifest (read-only)
//   DATABASE_URL=… bun scripts/photos.ts --fetch    look for new photos on Wikidata/Commons, download them as unchecked
//   bun scripts/photos.ts --preview [id …]          contact sheets of unchecked photos (or the ids given), cropped as on the card
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../src/db.ts";
import { MANIFEST, PHOTOS, photoCoverage, photoPath, readManifest, sha256, type Manifest, type Photo } from "../src/photos.ts";

const UA = "photo-credit-check/1.0"; // generic on purpose: no name, address or project in requests to other people's servers
const PAUSE = 2500; // at one request a second Commons starts answering 429
/** Nothing else is ever contacted; in particular not althingi.is, whose portraits need the owner's permission. */
const HOSTS = new Set(["query.wikidata.org", "commons.wikimedia.org", "upload.wikimedia.org", "thumb.wikimedia.org"]);
/** Free use with credit. No share-alike, non-commercial or no-derivatives: the card is a cropped, combined work. */
export const licenceOk = (l: string) => /^(Attribution|Public domain|CC0( 1\.0)?|CC BY \d\.\d( [a-z]{2})?)$/i.test(l.trim());

let last = 0;
async function get(url: string, tries = 4): Promise<Response> {
  if (!HOSTS.has(new URL(url).hostname)) throw new Error(`host not allowed: ${url}`);
  await Bun.sleep(Math.max(0, last + PAUSE - Date.now()));
  const r = await fetch(url, { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(90_000) });
  last = Date.now();
  if ((r.status === 429 || r.status >= 500) && tries > 1) {
    const wait = Math.min(120, Number(r.headers.get("retry-after")) || 15);
    console.log(`  ${r.status} from ${new URL(url).hostname}, waiting ${wait} s`);
    await Bun.sleep(wait * 1000);
    return get(url, tries - 1);
  }
  if (r.status !== 200) throw new Error(`${r.status} for ${url}`);
  return r;
}

const fold = (s: string) => s.toLocaleLowerCase("is").normalize("NFD").replace(/\p{M}/gu, "").replace(/ð/g, "d").replace(/þ/g, "th").replace(/æ/g, "ae").replace(/[^a-z]+/g, " ").trim();
/** First and last name agree. Middle names and initials differ between sources; the birth date must match as well. */
export const sameName = (a: string, b: string) => { const [x, y] = [fold(a).split(" "), fold(b).split(" ")]; return x[0] === y[0] && x.at(-1) === y.at(-1); };
/** The Commons file itself (name or description) names the person. */
export const names = (text: string, name: string) => { const t = ` ${fold(text)} `, n = fold(name).split(" "); return t.includes(` ${n[0]} `) && t.includes(` ${n.at(-1)}`); };

const plain = (html: string) => html.replace(/<style.*?<\/style>/gs, "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
/** Portraits released by the parliament itself are credited to it, with the photographer when one is named. */
export function creditLine(artist: string, licence: string): string {
  if (/public domain|cc0/i.test(licence)) return `Mynd: ${artist}`;
  if (!/^Attribution$/i.test(licence)) return `Mynd: ${artist}, ${licence}`;
  const who = artist.replace(/\s*(fyrir|\/|,|for)\s*Al(þ|th)ingi\.?/i, "").replace(/\((photographer unspecified|no photographer credited)\)/i, "").trim();
  return !who || /^Al(þ|th)ingi$/i.test(who) ? "Mynd: Alþingi" : `Mynd: ${who} / Alþingi`;
}

const README = [
  "Portraits for the share cards. Members missing, or adding one? Run: bun scripts/photos.ts (rules: docs/RUNBOOK.md, \"Member photos\").",
  "A photo is used only when \"checked\" is true: look at it with --preview, set crop x/y (0-1, as CSS object-position) and zoom (1 or more), then set it.",
  "Unusable or doubtful: delete the .jpg and move the entry to \"dropped\" with a reason, so that --fetch does not offer it again.",
];
const save = (m: Manifest) => {
  m._readme = README;
  m.photos.sort((a, b) => a.memberId - b.memberId);
  m.dropped.sort((a, b) => a.memberId - b.memberId);
  writeFileSync(MANIFEST, `${JSON.stringify(m, null, 1)}\n`);
};
const load = (): Manifest => existsSync(MANIFEST) ? readManifest() : { _readme: [], photos: [], dropped: [] };

function problems(m: Manifest): string[] {
  const out: string[] = [];
  for (const p of m.photos) {
    const id = `${p.memberId} ${p.name}`, f = photoPath(p.memberId);
    if (!p.checked) out.push(`needs a look: ${id} (bun scripts/photos.ts --preview, then set the crop and "checked": true, or move it to "dropped")`);
    if (!existsSync(f)) out.push(`file missing: ${id}: ${f}`);
    else if (sha256(readFileSync(f)) !== p.sha256) out.push(`file changed since it was recorded: ${id}: ${f}`);
    if (!licenceOk(p.licence)) out.push(`licence not on the allow-list: ${id}: ${p.licence}`);
    if (!p.credit) out.push(`no credit: ${id}`);
  }
  return out;
}

async function report() {
  const m = load();
  if (process.env.DATABASE_URL) {
    const sql = connect();
    const c = await photoCoverage(sql).finally(() => sql.end());
    const pct = (a: number, b: number) => `${a} of ${b} (${b ? Math.round((100 * a) / b) : 0} %)`;
    console.log(`with a photo, session ${c.lthing}: ${pct(c.sittingWithPhoto, c.sitting)} sitting members\nin the whole collection: ${pct(c.membersWithPhoto, c.members)} speakers, ${pct(c.speechesWithPhoto, c.speeches)} speeches`);
    console.log("\nwithout a photo (sitting members first, then by number of speeches):");
    for (const x of c.missing.slice(0, 60)) console.log(`${x.sitting ? "sitting" : "       "} ${String(x.speeches).padStart(6)}  ${x.id}  ${x.name}`);
    if (c.missing.length > 60) console.log(`        … and ${c.missing.length - 60} more`);
    if (c.sittingWithPhoto < c.sitting) console.log("\nnext: bun scripts/photos.ts --fetch");
  } else console.log("DATABASE_URL is not set: checking the manifest only, not who is missing");
  const bad = problems(m);
  console.log(`\nmanifest: ${m.photos.length} photos (${PHOTOS.size} in use), ${m.dropped.length} turned down${bad.length ? `\n${bad.join("\n")}` : ", no problems"}`);
}

// Members of the Althing (Q21272959, with the per-term subclasses) and, since that is patchy, every Icelandic politician.
// A wide net is safe: a hit must also match a member's birth date and name.
const SPARQL = `SELECT DISTINCT ?p ?pLabel ?img ?b WHERE {
  { ?p wdt:P39/wdt:P279* wd:Q21272959 } UNION { ?p wdt:P27 wd:Q189 ; wdt:P106 wd:Q82955 }
  ?p wdt:P18 ?img ; wdt:P569 ?b .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "is,en". } }`;

async function fetchNew() {
  if (!process.env.DATABASE_URL) throw new Error("--fetch needs DATABASE_URL: names and birth dates come from the members table");
  const sql = connect();
  const members = await sql<{ id: number; name: string; born: string }[]>`
    select id, name, born::text from members m where born is not null
    and (exists (select 1 from seats s where s.member_id = m.id) or exists (select 1 from speech_index s where s.member_id = m.id)) order by id`.finally(() => sql.end());
  const m = load();
  type B = Record<"p" | "pLabel" | "img" | "b", { value: string }>;
  const rows = ((await (await get(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(SPARQL)}`)).json()) as { results: { bindings: B[] } }).results.bindings;
  if (rows.length < 100) throw new Error(`Wikidata returned only ${rows.length} people with a picture; the query is probably broken`);
  const found: { mem: { id: number; name: string }; file: string; wikidata: string }[] = [];
  for (const mem of members) {
    if (m.photos.some((p) => p.memberId === mem.id)) continue;
    const hits = rows.filter((r) => r.b.value.slice(0, 10) === mem.born && sameName(r.pLabel.value, mem.name));
    if (new Set(hits.map((r) => r.p.value)).size > 1) { console.log(`skipped ${mem.id} ${mem.name}: several people on Wikidata share this name and birth date`); continue; }
    for (const hit of new Map(hits.map((r) => [r.img.value, r])).values()) {
      const file = decodeURIComponent(hit.img.value.split("/").pop()!).replace(/_/g, " ");
      if (!m.dropped.some((d) => d.memberId === mem.id && d.file === file)) found.push({ mem, file, wikidata: hit.p.value });
    }
  }
  // a crop that was zoomed in after the download needs a larger file
  const resize = m.photos.filter((p) => { const w = widthFor(p.h / p.w, p.crop.zoom); return existsSync(photoPath(p.memberId)) ? STEPS.includes(p.w) && p.w !== w : true; });
  console.log(`${found.length} pictures to look up, ${resize.length} to download again in another size`);
  const files = [...found.map((f) => f.file), ...resize.map((p) => p.file)];
  const sizes = new Map<number, Map<string, Info>>();
  for (const w of STEPS) sizes.set(w, files.length ? await infos(files, w) : new Map());
  for (const p of resize) {
    try {
      const { bytes, size } = await download(sizes, p.file, p.crop.zoom);
      writeFileSync(photoPath(p.memberId), bytes);
      Object.assign(p, size, { sha256: sha256(bytes) });
      save(m);
      console.log(`resized ${p.memberId} ${p.name}: ${size.w}x${size.h}`);
    } catch (e) { console.log(`failed ${p.memberId} ${p.name}: ${(e as Error).message}`); }
  }
  let added = 0;
  for (const { mem, file, wikidata } of found) {
    if (m.photos.some((p) => p.memberId === mem.id)) continue;
    try { if (await take(m, mem, file, wikidata, sizes)) added++; } catch (e) { console.log(`failed ${mem.id} ${mem.name}: ${(e as Error).message}`); }
  }
  console.log(`\n${added} new. They are not used until checked:\n${problems(m).join("\n")}`);
}

interface Info { url: string; thumburl?: string; descriptionurl: string; width: number; height: number; mime: string; extmetadata: Record<string, { value: string } | undefined> }
/** Sizes, licence and credit of many files at once: 50 to a request, the API's limit. */
async function infos(files: string[], width: number): Promise<Map<string, Info>> {
  const out = new Map<string, Info>();
  for (let i = 0; i < files.length; i += 50) {
    const q = new URLSearchParams({ action: "query", format: "json", prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: String(width), titles: files.slice(i, i + 50).map((f) => `File:${f}`).join("|") });
    const j = (await (await get(`https://commons.wikimedia.org/w/api.php?${q}`)).json()) as { query: { normalized?: { from: string; to: string }[]; pages: Record<string, { title: string; imageinfo?: Info[] }> } };
    const asked = new Map((j.query.normalized ?? []).map((n) => [n.to, n.from]));
    for (const p of Object.values(j.query.pages)) if (p.imageinfo?.[0]) out.set((asked.get(p.title) ?? p.title).replace(/^File:/, ""), p.imageinfo[0]);
  }
  return out;
}

/** The widths Commons keeps ready. */
const STEPS = [500, 960, 1280, 1920];
/** The smallest that still fills 400x630. Not larger: the renderer shrinks without averaging, which leaves hard edges. */
export const widthFor = (ratio: number, zoom: number) => STEPS.find((w) => Math.min(w / 400, (w * ratio) / 630) >= zoom * 0.98) ?? STEPS.at(-1)!;
async function download(sizes: Map<number, Map<string, Info>>, file: string, zoom: number) {
  const any = sizes.get(STEPS[0]!)!.get(file);
  if (!any) throw new Error("not on Wikimedia Commons");
  const w = widthFor(any.height / any.width, zoom), i = sizes.get(w)!.get(file) ?? any;
  const bytes = new Uint8Array(await (await get((i.width <= w ? i.url : i.thumburl ?? i.url).replace(/\?.*$/, ""))).arrayBuffer());
  return { bytes, size: jpegSize(bytes) };
}

async function take(m: Manifest, mem: { id: number; name: string }, file: string, wikidata: string, sizes: Map<number, Map<string, Info>>): Promise<boolean> {
  const i = sizes.get(STEPS[0]!)!.get(file);
  const drop = (reason: string) => { m.dropped.push({ memberId: mem.id, name: mem.name, file, reason }); save(m); console.log(`turned down ${mem.id} ${mem.name}: ${reason}`); return false; };
  if (!i) return drop("not on Wikimedia Commons");
  const meta = (k: string) => plain(i!.extmetadata[k]?.value ?? "");
  const licence = meta("LicenseShortName") || "none stated";
  if (!licenceOk(licence)) return drop(`licence: ${licence}`);
  if (i.mime !== "image/jpeg") return drop(`not a JPEG (${i.mime})`);
  if (Math.max(400 / i.width, 630 / i.height) > 1.3) return drop(`too small: ${i.width}x${i.height}`);
  const { bytes, size } = await download(sizes, file, 1);
  const artist = meta("Artist") || "ókunnur ljósmyndari";
  const p: Photo = {
    memberId: mem.id, name: mem.name, wikidata, file, page: i.descriptionurl, licence, licenceUrl: i.extmetadata.LicenseUrl?.value ?? null, artist, credit: creditLine(artist, licence),
    ...size, sha256: sha256(bytes), crop: { x: 0.5, y: 0.15, zoom: 1 }, checked: false,
  };
  writeFileSync(photoPath(mem.id), bytes);
  m.photos.push(p);
  save(m); // after every file: an interrupted run continues where it stopped
  const says = `${file} | ${meta("ObjectName")} | ${meta("ImageDescription")}`;
  console.log(`new ${mem.id} ${mem.name}: ${size.w}x${size.h}, ${licence}, ${p.credit}${names(says, mem.name) ? "" : "  !! THE FILE DOES NOT NAME THIS PERSON"}\n    ${says.slice(0, 300)}`);
  return true;
}

/** Width and height from the JPEG frame header. */
export function jpegSize(b: Uint8Array): { w: number; h: number } {
  for (let i = 2; b[0] === 0xff && b[1] === 0xd8 && i + 9 < b.length && b[i] === 0xff;) {
    const t = b[i + 1]!;
    if (t >= 0xc0 && t <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(t)) return { h: b[i + 5]! * 256 + b[i + 6]!, w: b[i + 7]! * 256 + b[i + 8]! };
    i += 2 + b[i + 2]! * 256 + b[i + 3]!;
  }
  throw new Error("not a readable JPEG");
}

async function preview(ids: number[]) {
  const { contactSheet } = await import("../src/card-render.ts");
  const list = load().photos.filter((p) => (ids.length ? ids.includes(p.memberId) : !p.checked));
  const dir = join(tmpdir(), "althingi-photos");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < list.length; i += 18) {
    const out = join(dir, `sheet-${i / 18 + 1}.png`);
    writeFileSync(out, await contactSheet(list.slice(i, i + 18).map((p) => ({ label: `${p.memberId} ${p.name}`, photo: { path: photoPath(p.memberId), w: p.w, h: p.h, crop: p.crop } }))));
    console.log(out);
  }
  if (!list.length) console.log("nothing to look at");
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd) await report();
  else if (cmd === "--fetch") await fetchNew();
  else if (cmd === "--preview") await preview(rest.map(Number));
  else { console.error("usage: photos.ts [--fetch | --preview [memberId …]]"); process.exit(2); }
}
