// Share cards: what is on them, and that every failure steps down (portrait -> initials -> default) instead of breaking.
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cardUrl, draw, renderCard, setDraw, stop, type Card, type CardJob } from "../src/cards.ts";
import type { Sql } from "../src/db.ts";
import { memberCard, speechCard } from "../src/pages.tsx";
import { photoPath, PHOTOS, readManifest, sha256, type Photo } from "../src/photos.ts";
import type { SpeechPage } from "../src/queries.ts";
import { creditLine, jpegSize, licenceOk, names, sameName } from "../scripts/photos.ts";
import { createApp } from "../src/web.tsx";
import { seed, type Seeded } from "./seed.ts";

const size = (b: Uint8Array) => { const v = new DataView(b.buffer, b.byteOffset); return [v.getUint32(16), v.getUint32(20)]; };
const speech = (o: Partial<SpeechPage> = {}) => ({
  id: "rad20180306T163325", memberId: null, memberName: "Jóna Þórðardóttir", party: "Samfylkingin", type: "flutningsræða", started: "2018-03-06 16:33:25", date: "2018-03-06",
  matter: { lthing: 148, cls: "A", nr: 345, title: "vantraust á dómsmálaráðherra" }, paragraphs: [], ...o,
}) as unknown as SpeechPage;

// a portrait of our own for the tests: member id 0 does not exist. Borrowed bytes from the first photo in the repo.
const ID = 999_999_001;
const donor = readManifest().photos[0]!;
const bytes = readFileSync(photoPath(donor.memberId));
const photo: Photo = { ...donor, memberId: ID, sha256: sha256(bytes), checked: true };
let undo = () => {};
beforeAll(() => { writeFileSync(photoPath(ID), bytes); });
afterEach(() => { undo(); undo = () => {}; PHOTOS.delete(ID); });
afterAll(() => { rmSync(photoPath(ID), { force: true }); });
let n = 0;
/** a card nobody has asked for before, so the memory cache cannot answer */
const fresh = (o: Partial<Card> = {}): Card => ({ ...speechCard(speech({ memberId: ID })), kicker: `prófun ${n++}`, ...o });

describe("what a card says", () => {
  test("a speech is led by its matter; without a matter by its kind; the alt text says the same", () => {
    const c = speechCard(speech());
    expect([c.title, c.kicker, c.name, c.party, c.initials, c.colour]).toEqual(["Vantraust á dómsmálaráðherra", "Flutningsræða á Alþingi, 6. mars 2018 kl. 16:33", "Jóna Þórðardóttir", "Samfylkingin", "JÞ", "#d7263d"]);
    expect(c.alt).toBe("Jóna Þórðardóttir, Samfylkingin. Flutningsræða á Alþingi, 6. mars 2018 kl. 16:33: Vantraust á dómsmálaráðherra");
    const u = speechCard(speech({ matter: null, type: "um fundarstjórn", party: null }));
    expect([u.title, u.kicker, u.party, u.unknownParty]).toEqual(["Um fundarstjórn á Alþingi", "6. mars 2018 kl. 16:33", "", undefined]);
    expect(speechCard(speech({ matter: { lthing: 148, cls: "B", nr: 7, title: null } })).title).toBe("7. mál á 148. þingi");
  });
  test("a member without seats still has a card", () => {
    const c = memberCard({ id: 1, name: "Jón Jónsson", born: null, althingiUrl: "", seats: [], speechCount: 1, recent: [] });
    expect([c.kicker, c.facts, c.alt]).toEqual(["Ræður á Alþingi", [["Ræður í safni", "1"]], "Jón Jónsson. Ræður á Alþingi. 1 ræða í safninu."]);
  });
  test("the URL changes with the text and with the portrait", () => {
    const c = fresh(), a = cardUrl(c);
    expect(cardUrl({ ...c, title: "annað" })).not.toBe(a);
    PHOTOS.set(ID, photo);
    const b = cardUrl(c);
    expect(b).not.toBe(a);
    PHOTOS.set(ID, { ...photo, crop: { x: 0.4, y: 0, zoom: 1 } });
    expect(cardUrl(c)).not.toBe(b);
  });
});

describe("the fallback chain", () => {
  const tiers = async (c: Card) => { const d = await renderCard(c); return [d.tier, d.degraded]; };
  test("portrait, credit and crop reach the drawing; no portrait gives initials, as intended", async () => {
    const jobs: CardJob[] = [];
    undo = setDraw(async (j) => { jobs.push(j); return new Uint8Array(8); });
    expect(await tiers(fresh())).toEqual(["initials", false]);
    PHOTOS.set(ID, photo);
    expect(await tiers(fresh())).toEqual(["photo", false]);
    expect([jobs[0]!.photo, jobs[1]!.photo?.crop, jobs[1]!.credit]).toEqual([undefined, photo.crop, photo.credit]);
    expect(await tiers(fresh({ memberId: null }))).toEqual(["initials", false]); // a speaker not matched to a member
  });
  test("a missing or changed photo file: initials, logged once, not kept", async () => {
    undo = setDraw(async () => new Uint8Array(8));
    const log = spyOn(console, "error").mockImplementation(() => {});
    PHOTOS.set(ID, { ...photo, sha256: "0" });
    const c = fresh();
    expect(await tiers(c)).toEqual(["initials", true]);
    expect(await tiers(fresh())).toEqual(["initials", true]);
    PHOTOS.set(ID, { ...photo, memberId: ID + 1 }); // no such file
    expect(await tiers(fresh())).toEqual(["initials", true]);
    expect(log.mock.calls.length).toBeLessThanOrEqual(1);
    log.mockRestore();
    PHOTOS.set(ID, photo);
    expect(await tiers(c)).toEqual(["photo", false]); // the repaired file is used at once
  });
  test("a render error steps down once per tier; when nothing can be drawn, the default card", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    PHOTOS.set(ID, photo);
    undo = setDraw(async (j) => { if (j.photo) throw new Error("photo render"); return new Uint8Array(8); });
    expect(await tiers(fresh())).toEqual(["initials", true]);
    undo(); undo = setDraw(async () => { throw new Error("no renderer"); });
    expect(await tiers(fresh())).toEqual(["default", true]);
    log.mockRestore();
  });
  test("an unknown party is grey, logged once and not kept", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    undo = setDraw(async () => new Uint8Array(8));
    const c = speechCard(speech({ party: "Nýi flokkurinn" }));
    expect([c.colour, c.unknownParty]).toEqual(["#8a877d", "Nýi flokkurinn"]);
    expect(await tiers(c)).toEqual(["initials", true]);
    expect(await tiers(c)).toEqual(["initials", true]);
    expect(log.mock.calls.filter((x) => String(x[0]).includes("Nýi flokkurinn")).length).toBe(1);
    log.mockRestore();
  });
});

describe("drawing", () => {
  test("1200x630 with the longest texts, with and without a portrait; the web process stays free meanwhile", async () => {
    PHOTOS.set(ID, photo);
    let worst = 0, last = performance.now();
    const beat = setInterval(() => { const t = performance.now(); worst = Math.max(worst, t - last); last = t; }, 5);
    const title = "Endurskoðun tollameðferðar á matvælum, beiting öryggisákvæðis EES og tímabundin lækkun virðisaukaskatts af matvælum";
    const name = "Arndís Anna Kristínardóttir Gunnarsdóttir", party = "Vinstrihreyfingin - grænt framboð";
    const cards = [fresh({ title, name, party }), fresh({ title, name, party, memberId: null }), fresh({ title: name, facts: [["Þingseta", "139.–158. þing"], ["Ræður í safni", "1.759"]] })];
    const out = await Promise.all(cards.map((c) => renderCard(c)));
    clearInterval(beat);
    expect(out.map((d) => [d.tier, d.degraded, ...size(d.png)])).toEqual([["photo", false, 1200, 630], ["initials", false, 1200, 630], ["photo", false, 1200, 630]]);
    expect(worst).toBeLessThan(100); // 5–10 ms in practice; loose because the suite runs in parallel
    expect(await renderCard(cards[0]!)).toBe(out[0]!); // kept in memory
  }, 20_000);
  test("a broken picture file does not take the drawing process down", async () => {
    const job = { ...fresh(), photo: { path: "/nonexistent.jpg", w: 1, h: 1, crop: photo.crop } } as CardJob;
    expect(draw(job)).rejects.toThrow();
    expect(size((await draw({ ...job, photo: undefined })))).toEqual([1200, 630]);
  }, 20_000);
});

test("stopping the drawing process fails the waiting card at once, and the next one starts a new process", async () => {
  const { path: _p, alt: _a, memberId: _m, ...job } = fresh();
  const waiting = draw(job).then(() => "drawn", (e: Error) => e.message);
  await Bun.sleep(1);
  stop();
  expect(await waiting).toBe("the card process was stopped");
  expect(size(await draw(job))).toEqual([1200, 630]);
}, 20_000);

describe("routes", () => {
  let s: Seeded | null = null;
  beforeAll(async () => { s = await seed(`althingi_cards_${process.pid}`); });
  afterAll(async () => { await s?.drop(); });
  const get = (p: string, app = createApp(s!.sql)) => app.request(`http://x${p}`);
  test("a year for the current version, minutes for an old one; ids that do not exist are 404", async () => {
    if (!s) return;
    undo = setDraw(async () => new Uint8Array(8));
    for (const p of [`/raedur/${s.speechId}`, "/thingmenn/633"]) {
      const url = (await (await get(p)).text()).match(/og:image" content="https:\/\/althingi\.solberg\.is([^"]+)"/)![1]!;
      expect((await get(url)).headers.get("cache-control"), url).toBe("public, max-age=31536000, immutable");
      const old = await get(url.replace(/v=.*/, "v=0"));
      expect([old.status, old.headers.get("cache-control")]).toEqual([200, "public, s-maxage=300, stale-while-revalidate=3600, stale-if-error=86400"]);
    }
    for (const p of ["/og/raedur/rad19000101T000000.png", "/og/raedur/..%2Fx.png", "/og/raedur/x.png", "/og/thingmenn/99999999.png", "/og/thingmenn/x.png", "/og/annad.png"]) expect((await get(p)).status, p).toBe(404);
  });
  test("failures answer 200 with a lower card and a one-minute cache", async () => {
    if (!s) return;
    const log = spyOn(console, "error").mockImplementation(() => {});
    undo = setDraw(async () => { throw new Error("down"); });
    const r = await get(`/og/raedur/${s.speechId}.png`);
    expect([r.status, r.headers.get("x-card"), r.headers.get("cache-control"), ...size(new Uint8Array(await r.arrayBuffer()))]).toEqual([200, "default", "public, max-age=60", 1200, 630]);
    // the database fails only for the card's own query
    const broken = new Proxy(s.sql, { apply: (t, self, a) => (String(a[0]?.[0] ?? "").includes("s.speech_date::text, s.started::text") ? Promise.reject(new Error("db down")) : Reflect.apply(t as never, self, a)) }) as Sql;
    const b = await get(`/og/raedur/${s.speechId}.png`, createApp(broken));
    expect([b.status, b.headers.get("x-card"), b.headers.get("cache-control")]).toEqual([200, "default", "public, max-age=60"]);
    log.mockRestore();
  });
  test("icons and the web manifest", async () => {
    if (!s) return;
    const m = await (await get("/site.webmanifest")).json() as { icons: { src: string }[] };
    for (const p of ["/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", ...m.icons.map((i) => i.src)]) expect((await get(p)).status, p).toBe(200);
  });
});

describe("the photo manifest and its script", () => {
  test("every photo has its file, an allowed licence, a source and a credit; none is also turned down", () => {
    const m = readManifest();
    for (const p of m.photos) {
      const f = photoPath(p.memberId), id = `${p.memberId} ${p.name}`;
      expect(existsSync(f), id).toBe(true);
      const b = readFileSync(f);
      expect([sha256(b), jpegSize(b)], id).toEqual([p.sha256, { w: p.w, h: p.h }]);
      expect(licenceOk(p.licence) && p.page.startsWith("https://commons.wikimedia.org/") && p.credit.startsWith("Mynd: "), id).toBe(true);
      expect(p.crop.zoom >= 1 && p.crop.x >= 0 && p.crop.x <= 1 && p.crop.y >= 0 && p.crop.y <= 1, id).toBe(true);
      expect(m.dropped.some((d) => d.memberId === p.memberId && d.file === p.file), id).toBe(false);
    }
    expect(new Set(m.photos.map((p) => p.memberId)).size).toBe(m.photos.length);
  });
  test("licence allow-list, name match, credits", () => {
    expect(["Attribution", "CC BY 4.0", "CC BY 2.5 dk", "CC0", "Public domain"].filter(licenceOk).length).toBe(5);
    expect(["CC BY-SA 4.0", "CC BY-NC 2.0", "CC BY-ND 4.0", "Fair use", "none stated", "Copyrighted free use"].filter(licenceOk)).toEqual([]);
    expect([sameName("Logi Einarsson", "Logi Már Einarsson"), sameName("Þorsteinn B Sæmundsson", "Þorsteinn B. Sæmundsson"), sameName("Jón Jónsson", "Jón Jónasson")]).toEqual([true, true, false]);
    expect([names("Asta R. Johannesdottir talman.jpg", "Ásta R. Jóhannesdóttir"), names("Björt Ólafsdóttir 2016.jpg", "Bjarni Ólafsson")]).toEqual([true, false]);
    expect([creditLine("Bragi Þór Jósefsson fyrir Alþingi", "Attribution"), creditLine("Alþingi", "Attribution"), creditLine("Johannes Jansson", "CC BY 2.5 dk")]).toEqual(["Mynd: Bragi Þór Jósefsson / Alþingi", "Mynd: Alþingi", "Mynd: Johannes Jansson, CC BY 2.5 dk"]);
  });
});
