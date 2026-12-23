// Head metadata, JSON-LD, sitemaps, status codes and response headers, per page type.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Sql } from "../src/db.ts";
import { clip, count, headTitle, speechDescription } from "../src/seo.ts";
import { mdHref } from "../src/pages.tsx";
import { createApp } from "../src/web.tsx";
import { seed, type Seeded } from "./seed.ts";

let s: Seeded | null = null;
beforeAll(async () => { s = await seed(`althingi_seo_${process.pid}`); });
afterAll(async () => { await s?.drop(); });
const get = (path: string, headers: Record<string, string> = {}, app = createApp(s!.sql)) => app.request(`http://x${path}`, { headers, redirect: "manual" });
const unesc = (t: string) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const head = (html: string) => {
  const h = html.slice(0, html.indexOf("</head>"));
  const one = (re: RegExp) => { const m = h.match(re)?.[1]; return m === undefined ? undefined : unesc(m); };
  return {
    title: one(/<title>([^<]*)/), desc: one(/<meta name="description" content="([^"]*)"/), canonical: one(/<link rel="canonical" href="([^"]*)"/),
    robots: one(/<meta name="robots" content="([^"]*)"/), og: (p: string) => one(new RegExp(`<meta property="${p}" content="([^"]*)"`)),
    md: one(/<link rel="alternate" type="text\/markdown" href="([^"]*)"/), feeds: [...h.matchAll(/type="application\/atom\+xml" href="([^"]*)"/g)].map((m) => unesc(m[1]!)),
    ld: [...h.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]!) as any),
  };
};

describe("text helpers", () => {
  test("clip cuts at a word; count follows Icelandic number agreement; list titles become stand-alone titles", () => {
    expect(clip("stutt")).toBe("stutt");
    expect(clip("eitt tvö þrjú fjögur", 12)).toBe("eitt tvö …");
    expect([1, 2, 11, 21, 111].map((x) => count(x, "ræða", "ræður"))).toEqual(["1 ræða", "2 ræður", "11 ræður", "21 ræða", "111 ræður"]);
    expect(headTitle("þjóðaröryggi 2027--2031")).toBe("Þjóðaröryggi 2027–2031");
  });
  test("a speech is described by its own words, without the opening address", () => {
    expect(speechDescription(["Virðulegi forseti. Ég þakka svarið."])).toBe("Ég þakka svarið.");
    expect(speechDescription(["Frú forseti.", "Hér er málið."])).toBe("Hér er málið.");
    expect(speechDescription(["Hæstv. forseti! Já."])).toBe("Já.");
    expect(speechDescription(["Forseti Íslands er hér."])).toBe("Forseti Íslands er hér.");
    expect(speechDescription(["Herra forseti."])).toBe("Herra forseti."); // nothing else was said
  });
  test("only paths with a Markdown twin advertise one", () => {
    for (const p of ["/mal/157", "/thingskjol/157", "/log/1991", "/dagar/2026", "/mal/157/a/300/umraeda", "/nefndir/201", "/raedur"]) expect(mdHref(p), p).toBeNull();
    for (const p of ["/raedur/rad20180306T163325", "/mal/157/a/300", "/log/1991/34", "/dagar/2018-03-06", "/um"]) expect(mdHref(p), p).toBe(`${p}.md`);
  });
});

describe("head metadata", () => {
  test("every page type: unique title and description, absolute self-canonical, matching og tags, a share card that exists", async () => {
    if (!s) return;
    const [doc] = await s.sql<{ nr: number }[]>`select nr from documents where lthing = 157 order by nr limit 1`;
    const [topic] = await s.sql<{ id: number }[]>`select efnisflokkur_id as id from matter_efnisflokkar limit 1`;
    const [party] = await s.sql<{ id: number }[]>`select party_id as id from seats where party_id is not null limit 1`;
    const [com] = await s.sql<{ id: number }[]>`select committee_id as id from consultation_requests where committee_id is not null limit 1`;
    const paths = ["/", "/um", "/myndir", "/mcp", "/raedur", "/thingmenn", "/flokkar", "/mal", "/thingskjol", "/log", "/nefndir", "/efni", "/dagar", "/mal/157", "/thingskjol/157", "/log/1991", "/dagar/2018",
      `/raedur/${s.speechId}`, "/mal/157/a/300", "/mal/157/a/300/umraeda", "/thingmenn/633", `/flokkar/${party!.id}`, "/dagar/2018-03-06", "/log/1991/34", `/thingskjol/157/${doc!.nr}`, `/efni/${topic!.id}`, `/nefndir/${com!.id}`];
    const titles = new Set<string>(), descs = new Set<string>();
    for (const p of paths) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
      const h = head(await r.text());
      expect(h.canonical, p).toBe(`https://althingi.solberg.is${p}`);
      expect(h.desc!.length, p).toBeGreaterThan(30);
      expect(h.desc!.length, p).toBeLessThanOrEqual(302);
      expect([h.og("og:title"), h.og("og:description"), h.og("og:url")], p).toEqual([h.title, h.desc, h.canonical]);
      const img = h.og("og:image")!;
      const own = /^\/(raedur|thingmenn)\/./.test(p);
      expect(img, p).toMatch(own ? new RegExp(`^https://althingi\\.solberg\\.is/og${p}\\.png\\?v=[0-9a-f]{10}$`) : /^https:\/\/althingi\.solberg\.is\/og\/default\.png\?v=[0-9a-f]{10}$/);
      expect([h.og("og:image:width"), h.og("og:image:height"), h.og("og:image:type")], p).toEqual(["1200", "630", "image/png"]);
      expect(h.og("og:image:alt")!.length, p).toBeGreaterThan(20);
      const png = await get(img.slice("https://althingi.solberg.is".length));
      expect([png.status, png.headers.get("content-type"), png.headers.get("x-card") !== "default" || !own], p).toEqual([200, "image/png", true]);
      expect(h.robots, p).toBeUndefined();
      expect(h.feeds, p).toContain("/nyjast/atom");
      if (h.md) expect((await get(h.md)).status, h.md).toBe(200);
      titles.add(h.title!); descs.add(h.desc!);
    }
    expect(titles.size).toBe(paths.length);
    expect(descs.size).toBe(paths.length);
  });

  test("canonical ignores unknown query parameters; search is noindex, keeps its filters in og:url and names its feed", async () => {
    if (!s) return;
    expect(head(await (await get(`/raedur/${s.speechId}?utm_source=x`)).text()).canonical).toBe(`https://althingi.solberg.is/raedur/${s.speechId}`);
    const h = head(await (await get(`/leit?q=${encodeURIComponent(s.word)}&thing=148&utm_source=x`)).text());
    expect(h.robots).toBe("noindex");
    expect(h.og("og:url")).toBe(`https://althingi.solberg.is/leit?q=${encodeURIComponent(s.word)}&thing=148`);
    expect(h.feeds[0]).toBe(`/leit/atom?q=${encodeURIComponent(s.word)}&thing=148`);
  });

  test("JSON-LD: speech, matter, member, law, breadcrumbs to pages that exist; no licence claimed for Alþingi's data", async () => {
    if (!s) return;
    const ld = async (p: string) => { const t = await (await get(p)).text(); expect(t).not.toContain('"license"'); return head(t).ld; };
    const sp = await ld(`/raedur/${s.speechId}`);
    expect(sp[0]).toMatchObject({ "@type": "CreativeWork", isBasedOn: "https://www.althingi.is/altext/raeda/148/rad20180306T163325.html", datePublished: "2018-03-06" });
    expect((await ld("/mal/157/a/300"))[0]).toMatchObject({ "@type": "Legislation", legislationType: "Frumvarp til laga", legislationChanges: [{ legislationIdentifier: "34/1991" }] });
    const [q] = await s.sql<{ nr: number }[]>`select nr from matters where lthing = 157 and cls = 'A' and type_label not ilike 'frumvarp%' limit 1`;
    if (q) expect((await ld(`/mal/157/a/${q.nr}`)).map((x) => x["@type"])).toEqual(["BreadcrumbList"]);
    expect((await ld("/thingmenn/633"))[0]).toMatchObject({ "@type": "Person", sameAs: "https://www.althingi.is/altext/cv/?nfaerslunr=633" });
    expect((await ld("/log/1991/34"))[0]).toMatchObject({ "@type": "Legislation", legislationIdentifier: "34/1991" });
    for (const c of sp[1].itemListElement) expect((await get(c.item.replace("https://althingi.solberg.is", "")) ).status, c.item).toBe(200);
  });

  test("a speech without text is noindex", async () => {
    if (!s) return;
    const [r] = await s.sql<{ id: string }[]>`select id from speeches where text_state <> 'done' and id like 'rad%' limit 1`;
    expect(head(await (await get(`/raedur/${r!.id}`)).text()).robots).toBe("noindex");
  });
});

describe("status codes and headers", () => {
  test("404s have no canonical, no Markdown twin and a short TTL; an unknown law is a 404 that still links out", async () => {
    if (!s) return;
    for (const p of ["/nope", "/raedur/rad20000101T000000", "/log/1805/1", "/dagar/2000-01-01"]) {
      const r = await get(p);
      expect([p, r.status, r.headers.get("cache-control")]).toEqual([p, 404, "public, s-maxage=60"]);
      expect(r.headers.get("link"), p).not.toContain("rel=\"alternate\"");
      const h = head(await r.text());
      expect([h.canonical, h.md, h.og("og:url")], p).toEqual([undefined, undefined, undefined]);
    }
    expect(await (await get("/log/1805/1")).text()).toContain("https://www.althingi.is/lagas/");
  });

  test("an amending act outside the law collection is a page, and so is its Markdown twin", async () => {
    if (!s) return;
    await s.sql`insert into law_amendments (year, nr, by_year, by_nr) values (1991, 34, 1996, 46)`;
    const r = await get("/log/1996/46");
    expect(r.status).toBe(200);
    const md = await get(head(await r.text()).md!);
    expect(md.status).toBe(200);
    expect(await md.text()).toContain("34/1991");
    expect((await get("/log/1805/1.md")).status).toBe(404);
  });

  test("a database timeout is a 503 with Retry-After, any other failure a 500; neither is cached; feeds stay plain text", async () => {
    const broken = (code: string) => createApp((() => Promise.reject(Object.assign(new Error("x"), { code }))) as unknown as Sql);
    const err = console.error; console.error = () => {};
    try {
      const t = await get("/thingmenn/633", {}, broken("57014"));
      expect([t.status, t.headers.get("retry-after"), t.headers.get("cache-control")]).toEqual([503, "60", "no-store"]);
      const body = await t.text();
      expect(body).toContain("Villa kom upp");
      expect(body).toContain('<html lang="is">');
      const e = await get("/thingmenn/633", {}, broken("XX000"));
      expect([e.status, e.headers.get("retry-after")]).toEqual([500, null]);
      expect(e.headers.get("x-content-type-options")).toBe("nosniff");
      expect((await get("/nyjast/atom", {}, broken("57014"))).headers.get("content-type")).toContain("text/plain");
    } finally { console.error = err; }
  });

  test("security headers on pages, Markdown and 304s; CORS on open endpoints is untouched", async () => {
    if (!s) return;
    const page = await get("/um");
    const again = await get("/um", { "if-none-match": page.headers.get("etag")! });
    expect(again.status).toBe(304);
    for (const r of [page, again, await get("/um.md"), await get("/nope")]) {
      expect(r.headers.get("strict-transport-security")).toBe("max-age=31536000");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    }
    expect((await get("/um.md")).headers.get("access-control-allow-origin")).toBe("*");
    const css = (await page.text()).match(/href="(\/app\.css\?v=[^"]+)"/)![1]!;
    expect((await get(css)).headers.get("cache-control")).toContain("immutable");
    expect((await get("/app.css")).headers.get("cache-control")).toBe("public, max-age=86400");
  });
});

describe("sitemaps", () => {
  test("lists.xml holds the pages under each directory, session files hold their sitting days; every list page answers 200", async () => {
    if (!s) return;
    const locs = async (n: string) => [...(await (await get(`/sitemaps/${n}.xml`)).text()).matchAll(/<loc>https:\/\/althingi\.solberg\.is([^<]*)<\/loc>/g)].map((m) => m[1]!);
    const lists = await locs("lists");
    for (const p of ["/mal/157", "/thingskjol/157", "/log/1991", "/dagar/2018"]) expect(lists).toContain(p);
    for (const re of [/^\/flokkar\/\d+$/, /^\/efni\/\d+$/, /^\/nefndir\/\d+$/]) expect(lists.some((l) => re.test(l)), String(re)).toBe(true);
    expect(new Set(lists).size).toBe(lists.length);
    const app = createApp(s.sql);
    for (const l of lists) expect((await get(l, {}, app)).status, l).toBe(200);
    expect(await locs("148")).toContain("/dagar/2018-03-06");
  });
});
