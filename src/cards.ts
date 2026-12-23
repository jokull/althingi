// Share cards (og:image). Every page has one, and an image that cannot be made steps down, never breaks:
//   portrait card -> initials card -> the default card (a static file that needs no renderer).
// A step down is logged once and cached for a minute. Drawing happens in a child process (card-render.ts), one card at a
// time: the web process only reads a file and passes messages.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { photoPath, PHOTOS, sha256 } from "./photos.ts";

/** What a page says on its card. Built from the page's own data, so it can only state what the page states. */
export interface Card {
  /** route path without the version, e.g. /og/raedur/rad20180306T163325.png */
  path: string; alt: string; memberId: number | null;
  colour: string; kicker: string; title: string; name: string; party: string; initials: string;
  /** member pages: label and value pairs along the bottom */
  facts: [string, string][];
  /** the party has no known colour: drawn in grey, and worth fixing in PARTY (pages.tsx) */
  unknownParty?: string;
}
export interface CardJob extends Omit<Card, "path" | "alt" | "memberId" | "unknownParty"> {
  photo?: { path: string; w: number; h: number; crop: { x: number; y: number; zoom: number } }; credit?: string;
}
export type Tier = "photo" | "initials" | "default";

const hash = (...x: unknown[]) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 10);
/** Bump on any change to the drawing in card-render.ts: it is part of every card's URL. */
const DESIGN = 1;
export const DEFAULT_PNG = readFileSync(new URL("../public/og-default.png", import.meta.url));
export const DEFAULT_CARD = { url: `/og/default.png?v=${hash(DEFAULT_PNG.toString("base64"))}`, alt: "Leit í ræðum Alþingis. Ræður frá 1991, þingmál og lög. Finnur allar beygingarmyndir orða." };

const photoOf = (c: Card) => (c.memberId === null ? undefined : PHOTOS.get(c.memberId));
export const cardVersion = (c: Card): string => hash(DESIGN, c, photoOf(c) ?? null);
export const cardUrl = (c: Card): string => `${c.path}?v=${cardVersion(c)}`;

// ---------------------------------------------------------------- the drawing process

const MAX_WAITING = 20, TIMEOUT_MS = 8000, IDLE_MS = 60_000, RECYCLE_AFTER = 100;
interface Drawer { proc: Bun.Subprocess; drawn: number }
let drawer: Drawer | null = null;
let idle: Timer | undefined;
let waiting = 0, seq = 0;
let tail: Promise<unknown> = Promise.resolve();
const replies = new Map<number, { ok: (png: Uint8Array) => void; fail: (e: Error) => void }>();

const failAll = (why: string) => { for (const r of [...replies.values()]) r.fail(new Error(why)); };
export const stop = () => { drawer?.proc.kill(); drawer = null; failAll("the card process was stopped"); };
function start(): Drawer {
  const proc = Bun.spawn([process.execPath, new URL("./card-render.ts", import.meta.url).pathname], {
    stdin: "ignore", stdout: "ignore", stderr: "inherit", serialization: "advanced",
    ipc: (m: { id: number; png?: Uint8Array; error?: string }) => { const r = replies.get(m.id); if (m.png) r?.ok(m.png); else r?.fail(new Error(m.error ?? "no image")); },
    onExit: () => { if (drawer?.proc === proc) { drawer = null; failAll("the card process exited"); } },
  });
  proc.unref();
  return { proc, drawn: 0 };
}
const drawOne = (job: CardJob) => new Promise<Uint8Array>((ok, fail) => {
  clearTimeout(idle);
  // memory grows with the number of cards drawn: a fresh process now and then, none at all when idle
  if (drawer && drawer.drawn >= RECYCLE_AFTER) stop();
  drawer ??= start();
  drawer.drawn++;
  const id = ++seq;
  const timer = setTimeout(() => { replies.get(id)?.fail(new Error(`no card after ${TIMEOUT_MS} ms`)); stop(); }, TIMEOUT_MS);
  const done = () => { clearTimeout(timer); replies.delete(id); clearTimeout(idle); idle = setTimeout(stop, IDLE_MS); idle.unref(); };
  replies.set(id, { ok: (png) => { done(); ok(png); }, fail: (e) => { done(); fail(e); } });
  drawer.proc.send({ id, job });
});
/** One at a time; when too many wait, the next one gets the default card instead of a place in the queue. */
export let draw = (job: CardJob): Promise<Uint8Array> => {
  if (waiting >= MAX_WAITING) return Promise.reject(new Error(`${waiting} cards already waiting`));
  waiting++;
  const since = Date.now();
  const p = tail.then(() => { if (Date.now() - since > TIMEOUT_MS) throw new Error("waited too long for the card process"); return drawOne(job); }).finally(() => { waiting--; });
  tail = p.catch(() => {});
  return p;
};
/** For tests: replace the drawing and forget earlier cards; returns a function that undoes it. */
export const setDraw = (f: typeof draw) => {
  const was = draw, forget = () => { cache.clear(); cached = 0; };
  draw = f; forget();
  return () => { draw = was; forget(); };
};

// ---------------------------------------------------------------- memory cache and the fallback chain

export interface Drawn { png: Uint8Array; tier: Tier; /** a card further down the chain than this page should have */ degraded: boolean }
const CACHE_BYTES = 32 * 1024 * 1024;
const cache = new Map<string, Drawn>();
let cached = 0;
const keep = (k: string, d: Drawn) => {
  cache.set(k, d); cached += d.png.byteLength;
  for (const [old, v] of cache) { if (cached <= CACHE_BYTES) break; cache.delete(old); cached -= v.png.byteLength; }
};
const logged = new Set<string>();
export const logOnce = (key: string, msg: string) => { if (logged.has(key) || logged.size > 5000) return; logged.add(key); console.error(`${new Date().toISOString()} cards: ${msg}`); };
export const defaultCard = (): Drawn => ({ png: DEFAULT_PNG, tier: "default", degraded: true });

const busy = new Map<string, Promise<Drawn>>();
export function renderCard(c: Card): Promise<Drawn> {
  const key = `${c.path}?${cardVersion(c)}`;
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return Promise.resolve(hit); }
  let p = busy.get(key);
  if (!p) { p = chain(c).then((d) => { if (!d.degraded) keep(key, d); return d; }).finally(() => busy.delete(key)); busy.set(key, p); }
  return p;
}

async function chain(c: Card): Promise<Drawn> {
  const { path: _p, alt: _a, memberId, unknownParty, ...job } = c;
  if (unknownParty) logOnce(`party ${unknownParty}`, `no colour for the party "${unknownParty}": grey card; add it to PARTY in src/pages.tsx`);
  const photo = photoOf(c);
  if (photo) {
    try {
      const path = photoPath(photo.memberId);
      if (sha256(await readFile(path)) !== photo.sha256) throw new Error("the file is not the one in the manifest");
      return { png: await draw({ ...job, photo: { path, w: photo.w, h: photo.h, crop: photo.crop }, credit: photo.credit }), tier: "photo", degraded: !!unknownParty };
    } catch (e) {
      logOnce(`photo ${memberId}`, `portrait card for ${memberId} ${photo.name} failed, using initials: ${(e as Error).message}; check with: bun scripts/photos.ts`);
    }
  }
  // Nobody has added a (checked) portrait for this member, or it just failed. To find and add one: bun scripts/photos.ts
  // (docs/RUNBOOK.md, "Member photos").
  try {
    return { png: await draw(job), tier: "initials", degraded: !!photo || !!unknownParty };
  } catch (e) {
    logOnce(`draw ${(e as Error).message}`, `initials card failed for ${c.path}, using the default card: ${(e as Error).message}`);
    return defaultCard();
  }
}
