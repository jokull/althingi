// Server-rendered pages (Hono JSX). No client framework: htmx plus one small inline script (typeahead keys, copy). Icelandic UI.
import { ARCHIVE_URL, type ArchiveInfo } from "./archive.ts";
import { cardUrl, DEFAULT_CARD, type Card } from "./cards.ts";
import type { Photo } from "./photos.ts";
import { KINDS, personLike, topResult, type EntityHit, type EntityResult, type Kind } from "./entities.ts";
import type { Child } from "hono/jsx";
import { raw } from "hono/html";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { CommitteeMatter, DayPage, DocPage, LawPage, ListedMatter, MatterExtras, MatterPage, MemberPage, PartyPage, SpeechPage, TranscriptSpeech } from "./queries.ts";
import { lawKnown } from "./queries.ts";
import { lawUrl } from "./laws.ts";
import { partyHref } from "./party-ids.ts";
import type { DocRow, LawRow, MemberRow, PartyRow, SessionRow } from "./indexes.ts";
import type { SearchResult, SpeechHit } from "./search.ts";
import type { Suggestion } from "./suggest.ts";
import { type Crumb, SITE, breadcrumbs, clip, count, headTitle, speechDescription } from "./seo.ts";

/** cache-busting version for the stylesheet (it is served with a day-long max-age) */
export const CSS_V = createHash("sha1").update(readFileSync(new URL("../public/app.css", import.meta.url))).digest("hex").slice(0, 10);

export { SITE };
const MONTHS = ["janúar", "febrúar", "mars", "apríl", "maí", "júní", "júlí", "ágúst", "september", "október", "nóvember", "desember"];

/** "2026-06-12" -> "12. júní 2026" */
export const fmtDate = (iso: string): string => {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[3])}. ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso;
};
/** "2026-06-12 14:19:33" | "2026-06-12T14:19:33" -> "14:19" */
export const fmtTime = (ts: string): string => ts.match(/[T ](\d{2}:\d{2})/)?.[1] ?? "";
export const fmtDateTime = (ts: string): string => `${fmtDate(ts)} kl. ${fmtTime(ts)}`;
/** "2026-06-12" -> "12.6.2026" (citation style) */
const shortDate = (iso: string): string => { const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : iso; };
const n = (x: number) => x.toLocaleString("is-IS");

export const debateLabel = (d: string): string | null => (d === "1" || d === "2" || d === "3" ? `${d}. umræða` : null);
export const matterUrl = (lthing: number, cls: string, nr: number): string => `/mal/${lthing}/${cls.toLowerCase()}/${nr}`;
export const speechUrl = (id: string, seq?: number): string => `/raedur/${id}${seq !== undefined ? `#mgr-${seq + 1}` : ""}`;

export function citation(p: SpeechPage, seq?: number): string {
  const who = `${p.memberName}${p.party ? ` (${p.party})` : ""}`;
  const m = p.matter ? `, ${p.matter.nr}. mál${p.matter.cls === "B" ? " (B)" : ""} á ${p.matter.lthing}. lþ.` : "";
  const para = seq !== undefined ? `, mgr. ${seq + 1}` : "";
  return `${who}, ${p.type} ${shortDate(p.date)} kl. ${fmtTime(p.started)}${m}${para} — ${SITE}/raedur/${p.id}${seq !== undefined ? `#mgr-${seq + 1}` : ""}`;
}

/** What the speech corpus covers, said plainly. */
export function coverageText(first: number, last: number): string {
  if (!last) return "Safnið er enn tómt; ræður bætast við.";
  const span = first === last ? `nær nú aðeins til ${last}. löggjafarþings` : `nær nú frá ${first}. til ${last}. löggjafarþings`;
  return `Safnið ${span}${first > 131 ? "; eldri þing bætast við" : ""}.`;
}

// ---------------------------------------------------------------- parties: colour + list letter (listabókstafur)

const PARTY: Record<string, { c: string; l: string }> = {
  "Sjálfstæðisflokkur": { c: "#1f5fae", l: "D" },
  "Samfylkingin": { c: "#d7263d", l: "S" },
  "Viðreisn": { c: "#f08a24", l: "C" },
  "Flokkur fólksins": { c: "#e8b62c", l: "F" },
  "Miðflokkurinn": { c: "#24375f", l: "M" },
  "Framsóknarflokkur": { c: "#2e8b48", l: "B" },
  "Vinstrihreyfingin - grænt framboð": { c: "#4f7d3a", l: "V" },
  "Píratar": { c: "#6b3fa0", l: "P" },
  "Björt framtíð": { c: "#8e5bb5", l: "A" },
  "Sósíalistaflokkur Íslands": { c: "#b3122e", l: "J" },
  "Frjálslyndi flokkurinn": { c: "#2f7fb8", l: "F" },
  "Alþýðubandalag": { c: "#a8322d", l: "G" },
  "Alþýðuflokkur": { c: "#c8423a", l: "A" },
  "Samtök um kvennalista": { c: "#c2508a", l: "V" },
  "Borgarahreyfingin": { c: "#d06a2a", l: "O" },
  "Hreyfingin": { c: "#d06a2a", l: "H" },
  "Dögun": { c: "#8a6d1f", l: "T" },
  "utan þingflokka": { c: "#8a877d", l: "–" },
};
const hash = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
export const partyColor = (name: string | null | undefined): string =>
  !name ? "#8a877d" : PARTY[name]?.c ?? `hsl(${hash(name) % 360} 45% 45%)`;
/** The colour for a share card, as #rrggbb. A party that is missing from PARTY is drawn in grey and logged (cards.ts). */
const cardColour = (name: string | null | undefined): { colour: string; unknownParty?: string } =>
  !name ? { colour: "#8a877d" } : PARTY[name] ? { colour: PARTY[name].c } : { colour: "#8a877d", unknownParty: name };
const partyLetter = (name: string) => PARTY[name]?.l ?? name.replace(/^[^\p{L}]+/u, "")[0]?.toUpperCase() ?? "?";
/** dark ink on light party colours (Flokkur fólksins yellow, Viðreisn orange) */
const lightParty = (name: string) => ["Flokkur fólksins", "Viðreisn"].includes(name);
const pc = (party: string | null | undefined) => `--pc:${partyColor(party)}`;
const initials = (name: string) => name.replace(/[^\p{L} ]/gu, "").split(" ").filter(Boolean).filter((w, i, a) => i === 0 || i === a.length - 1).map((w) => w[0]).join("").toUpperCase();

const Avatar = ({ name, party, size }: { name: string; party?: string | null; size?: "s" | "l" }) => (
  <span class={`ava${size ? ` ava-${size}` : ""}`} style={pc(party)} aria-hidden="true">{initials(name)}</span>
);
const PartyMark = ({ name, size }: { name: string; size?: "s" | "l" }) => (
  <span class={`pmark${size ? ` pmark-${size}` : ""}${lightParty(name) ? " on-light" : ""}`} style={pc(name)} aria-hidden="true">{partyLetter(name)}</span>
);
/** Party chip; links to /flokkar/:id unless `plain` (inside another link, e.g. a search entity row). */
const Party = ({ name, plain }: { name: string | null | undefined; plain?: boolean }) => {
  if (!name) return null;
  const href = plain ? undefined : partyHref(name);
  return href ? <a class="party" href={href} style={pc(name)}>{name}</a> : <span class="party" style={pc(name)}>{name}</span>;
};

// ---------------------------------------------------------------- layout

interface LayoutProps {
  title: string; desc?: string;
  /** site path; leave out on an error page (no canonical, og:url or Markdown alternate then) */
  canonical?: string;
  q?: string; jsonld?: object; wide?: boolean; children?: Child; md?: string;
  /** the path down to this page, for BreadcrumbList */
  crumbs?: Crumb[];
  ogType?: "website" | "article" | "profile"; published?: string;
  /** an Atom feed for this page, besides the site-wide one */
  feed?: { href: string; title: string };
  noindex?: boolean;
  /** the page's own share card; without one the page gets the default card */
  card?: Card;
}

/** Typeahead keys (↑ ↓ Enter Esc), "/" to focus search, copy buttons, and showing 404/500 pages reached by a boosted link (htmx drops them). Delegated, so it survives hx-boost swaps. */
const UI_JS = `(()=>{if(window.__ui)return;window.__ui=1;var D=document;
var box=function(){return D.getElementById('sug')},inp=function(){return D.getElementById('q')};
var opts=function(){var b=box();return b?[].slice.call(b.querySelectorAll('[role=option]')):[]};
var cur=function(){return opts().findIndex(function(x){return x.getAttribute('aria-selected')==='true'})};
function sel(i){var o=opts(),q=inp();o.forEach(function(x,j){x.setAttribute('aria-selected',j===i?'true':'false')});
 if(o[i]){q.setAttribute('aria-activedescendant',o[i].id);o[i].scrollIntoView({block:'nearest'})}else q.removeAttribute('aria-activedescendant')}
function close(){var b=box(),q=inp();if(b)b.innerHTML='';if(q){q.setAttribute('aria-expanded','false');q.removeAttribute('aria-activedescendant')}}
D.addEventListener('keydown',function(e){var t=e.target;
 if(t.id==='q'){var o=opts(),i=cur();
  if(e.key==='ArrowDown'&&o.length){e.preventDefault();sel((i+1)%o.length)}
  else if(e.key==='ArrowUp'&&o.length){e.preventDefault();sel(i<=0?o.length-1:i-1)}
  else if(e.key==='Enter'&&i>=0){e.preventDefault();var a=o[i];close();a.click()}
  else if(e.key==='Escape'){if(o.length){e.preventDefault();close()}else t.blur()}
  return}
 if(e.key==='/'&&!e.metaKey&&!e.ctrlKey&&!/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)&&!t.isContentEditable){var q=inp();if(q){e.preventDefault();q.focus();q.select()}}});
D.addEventListener('htmx:afterSwap',function(e){if(e.target.id==='sug'){var q=inp();if(q)q.setAttribute('aria-expanded',opts().length?'true':'false')}});
D.addEventListener('htmx:beforeSwap',function(e){var d=e.detail;if(d.boosted&&d.xhr.status>=400&&/^text\\/html/.test(d.xhr.getResponseHeader('content-type')||'')){d.shouldSwap=true;d.isError=false}});
D.addEventListener('mousemove',function(e){var o=e.target.closest&&e.target.closest('#sug [role=option]');if(o)sel(opts().indexOf(o))});
D.addEventListener('focusout',function(e){if(e.target.id==='q')setTimeout(function(){var a=D.activeElement;if(!a||!a.closest||!a.closest('.omni'))close()},150)});
D.addEventListener('click',function(e){var c=e.target.closest&&e.target.closest('[data-copy]');if(!c)return;
 var src=D.getElementById(c.getAttribute('data-copy'));var txt=src?(src.value||src.textContent):c.getAttribute('data-copy');
 navigator.clipboard.writeText(txt).then(function(){var l=c.textContent;c.textContent='Afritað';c.setAttribute('data-done','');setTimeout(function(){c.textContent=l;c.removeAttribute('data-done')},1600)})});
})();`;

/** The Markdown twin of a page path, when it has one (see md-routes.ts). */
export const mdHref = (path: string): string | null =>
  path === "/" ? "/index.md" : /^\/(?:raedur\/[^/.]+|mal\/\d+\/[ab]\/\d+|thingmenn\/\d+|flokkar\/\d+|log\/\d{4}\/\d+|thingskjol\/\d+\/\d+|dagar\/\d{4}-\d{2}-\d{2}|um|mcp)$/.test(path) ? `${path}.md` : null;

export const Layout = ({ title, desc, canonical, q, jsonld, wide, children, md, crumbs, ogType, published, feed, noindex, card }: LayoutProps) => (
  <html lang="is">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
      <meta name="color-scheme" content="light dark" />
      <meta name="theme-color" content="#f6f5f1" media="(prefers-color-scheme: light)" />
      <meta name="theme-color" content="#131312" media="(prefers-color-scheme: dark)" />
      <title>{title}</title>
      {desc && <meta name="description" content={desc} />}
      {noindex && <meta name="robots" content="noindex" />}
      {canonical && <link rel="canonical" href={`${SITE}${canonical}`} />}
      {/* link previews; the image never 404s for a page that exists (src/cards.ts) */}
      <meta property="og:site_name" content="Alþingi · leit" />
      <meta property="og:locale" content="is_IS" />
      <meta property="og:type" content={ogType ?? "website"} />
      <meta property="og:title" content={title} />
      {desc && <meta property="og:description" content={desc} />}
      {canonical && <meta property="og:url" content={`${SITE}${canonical}`} />}
      {published && <meta property="article:published_time" content={published} />}
      <meta property="og:image" content={`${SITE}${card ? cardUrl(card) : DEFAULT_CARD.url}`} />
      <meta property="og:image:type" content="image/png" />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content={card?.alt ?? DEFAULT_CARD.alt} />
      <meta name="twitter:card" content="summary_large_image" />
      <link rel="icon" href="/favicon.ico" sizes="32x32" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      <link rel="manifest" href="/site.webmanifest" />
      {feed && <link rel="alternate" type="application/atom+xml" href={feed.href} title={feed.title} />}
      <link rel="alternate" type="application/atom+xml" href="/nyjast/atom" title="Nýjustu ræður á Alþingi" />
      {(md ?? (canonical ? mdHref(canonical) : null)) && <link rel="alternate" type="text/markdown" href={md ?? mdHref(canonical!)!} />}
      {/* agent discovery: llms.txt, MCP connect docs, server card, OpenAPI (RFC 8631 link relations) */}
      <link rel="help" type="text/markdown" href="/llms.txt" title="llms.txt" />
      <link rel="service-doc" href="/mcp" title="MCP: https://althingi.solberg.is/mcp" />
      <link rel="service-meta" type="application/mcp-server-card+json" href="/mcp/server-card" />
      <link rel="service-desc" type="application/openapi+json" href="/openapi.json" />
      <link rel="stylesheet" href={`/app.css?v=${CSS_V}`} />
      <script src="/htmx.min.js" defer></script>
      <script>{raw(UI_JS)}</script>
      <script type="speculationrules">{raw(JSON.stringify({ prefetch: [{ where: { href_matches: "/raedur/*" }, eagerness: "moderate" }, { where: { href_matches: "/mal/*" }, eagerness: "moderate" }, { where: { href_matches: "/thingmenn/*" }, eagerness: "moderate" }] }))}</script>
      {[jsonld, crumbs && breadcrumbs(crumbs)].filter(Boolean).map((j) => <script type="application/ld+json">{raw(JSON.stringify(j).replace(/</g, "\\u003c"))}</script>)}
    </head>
    <body hx-boost="true">
      <a class="skip" href="#main">Beint í efni</a>
      <header class="top">
        <div class="bar">
          <a class="brand" href="/" aria-label="Alþingi · leit, forsíða"><span class="brand-mark" aria-hidden="true"></span>Alþingi<span class="brand-sub">leit</span></a>
          <form class="omni" action="/leit" method="get" role="search">
            <svg class="omni-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg>
            <input id="q" type="search" name="q" value={q ?? ""} placeholder="Þingmenn, mál, lög eða orð…" aria-label="Leita"
              autocomplete="off" autocapitalize="off" spellcheck={false} enterkeyhint="search"
              role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="sug"
              hx-get="/leit/forslag" hx-trigger="input changed delay:110ms, focus" hx-target="#sug" hx-swap="innerHTML" hx-sync="this:replace" hx-boost="false" />
            <kbd class="omni-kbd" aria-hidden="true">/</kbd>
            <div id="sug" class="sug" role="listbox" aria-label="Tillögur"></div>
          </form>
          <a class="toplink" href="/um">Um vefinn</a>
        </div>
      </header>
      <main id="main" class={wide ? "page wide" : "page"}>{children}</main>
      <footer class="foot">
        <div>
          <p>Ræðutexti frá 115. þingi (október 1991). Eldri ræður eru ekki í þessu safni. Gögn: <a href="https://www.althingi.is">Alþingi</a> · <a href="/um">Um vefinn</a> · <a href="/um#ordskyringar">Orðskýringar</a> · <a href="/nyjast/atom">Nýjustu ræður (Atom)</a> · <a href="/um#gogn">Sækja gögnin</a> · <a href="/mcp">Fyrir gervigreind (MCP)</a></p>
          <p class="dirs">Skrár: <a href="/thingmenn">Þingmenn</a> · <a href="/flokkar">Flokkar</a> · <a href="/mal">Þingmál</a> · <a href="/thingskjol">Þingskjöl</a> · <a href="/log">Lög</a> · <a href="/nefndir">Nefndir</a> · <a href="/efni">Efnisflokkar</a> · <a href="/dagar">Þingdagar</a> · <a href="/raedur">Ræður</a></p>
          <p>Lemmun byggir á Beygingarlýsingu íslensks nútímamáls (BÍN), © Stofnun Árna Magnússonar í íslenskum fræðum, CC BY-SA 4.0, um lemma-is.</p>
          <p>Ljósmyndir af þingmönnum sem fylgja tenglum á samfélagsmiðlum: <a href="/myndir">höfundar og leyfi</a>.</p>
        </div>
      </footer>
    </body>
  </html>
);

const Marked = ({ segs }: { segs: { text: string; highlight: boolean }[] }) => (
  <>{segs.map((s) => (s.highlight ? <mark>{s.text}</mark> : s.text))}</>
);

// ---------------------------------------------------------------- search

export interface SearchView {
  q: string;
  result: SearchResult;
  parties: Map<string, string | null>; // speechId -> party on that date
  suggestions: Suggestion[];
  baseQuery: string; // url-encoded filters (without cursor)
  corpusFrom: string | null;
  /** first and last session with speech text */
  coverage?: { first: number; last: number };
  /** parties sitting in the current session, for filter chips */
  partyList?: { id: number; name: string; seats: number }[];
  entities?: EntityResult;
  tab?: Kind | "raedur" | "allt";
  /** the question as typed, when parts of it were read as filters (see intent.ts) */
  asked?: string;
  interpreted?: string[];
  /** an offered (never applied) filter when the keywords contain a known member, party or matter */
  refine?: { href: string; label: string };
  /** last date with speech text, and the first */
  corpusTo?: string | null;
  /** display names for filter chips */
  memberName?: string;
}

const Hit = ({ h, party }: { h: SpeechHit; party: string | null | undefined }) => (
  <article class="hit">
    <header class="hit-h">
      {h.memberId === null ? <span class="who">{h.memberName}</span> : <a class="who" href={`/thingmenn/${h.memberId}`}>{h.memberName}</a>}
      {party && <Party name={party} />}
      <span class="hit-when">{h.speechType}{h.provisional ? " · bráðabirgðatexti" : ""} · <a href={speechUrl(h.speechId)}><time datetime={h.started.replace(" ", "T")}>{fmtDateTime(h.started)}</time></a>{h.althingiUrl && <> · <a href={h.althingiUrl} rel="noopener">Á vef Alþingis →</a></>}</span>
    </header>
    {h.matter && (
      <a class="hit-matter" href={matterUrl(h.matter.lthing, h.matter.cls, h.matter.nr)}>{h.matter.title ?? `${h.matter.nr}. mál`}</a>
    )}
    {h.paragraphs.map((p) => {
      const sn = p.snippets[0];
      return sn ? (
        <p class="snip"><a href={speechUrl(h.speechId, p.seq)}><span class="pn" aria-label={`málsgrein ${p.seq + 1}`}>{p.seq + 1}</span><Marked segs={sn.segments} /></a></p>
      ) : null;
    })}
    {h.matchingParagraphs > h.paragraphs.length && <a class="hit-more" href={speechUrl(h.speechId)}>+{h.matchingParagraphs - h.paragraphs.length} {h.matchingParagraphs - h.paragraphs.length === 1 ? "málsgrein í viðbót" : "málsgreinar í viðbót"} í ræðunni</a>}
  </article>
);

export const Rows = ({ v }: { v: SearchView }) => (
  <>
    {v.result.hits.map((h) => <Hit h={h} party={v.parties.get(h.speechId)} />)}
    {v.result.nextCursor && (
      <div id="more" class="more">
        <a class="btn-quiet" href={`/leit?${v.baseQuery}&c=${v.result.nextCursor}`} hx-get={`/leit/rows?${v.baseQuery}&c=${v.result.nextCursor}`} hx-target="#more" hx-swap="outerHTML" hx-boost="false" hx-indicator="#more">Sýna fleiri ræður</a>
      </div>
    )}
  </>
);

const kindLabel = (k: Kind) => KINDS.find((x) => x.id === k)!.label;
const KIND_ONE: Record<Kind, string> = { thingmenn: "Þingmaður", flokkar: "Flokkur", mal: "Mál", atkvaedi: "Atkvæðagreiðsla", umsagnir: "Umsögn", nefndir: "Nefnd", efni: "Efnisflokkur", log: "Lög" };

const ICON: Record<string, string> = {
  mal: '<path d="M5 2.75h6.5L15 6.25v11H5z"/><path d="M11.5 2.75v3.5H15M7.5 10h5M7.5 13h5"/>',
  atkvaedi: '<rect x="3" y="3" width="14" height="14" rx="3"/><path d="m6.5 10.5 2.5 2.5 4.5-5.5"/>',
  umsagnir: '<rect x="2.75" y="4.75" width="14.5" height="10.5" rx="2"/><path d="m3.5 6 6.5 5 6.5-5"/>',
  nefndir: '<circle cx="7" cy="7.5" r="2.5"/><circle cx="13.5" cy="8" r="2"/><path d="M2.75 16c.5-2.6 2.2-4 4.25-4s3.75 1.4 4.25 4M12 12.4c.5-.25 1-.4 1.5-.4 1.7 0 3 1.2 3.5 3.5"/>',
  efni: '<path d="M3 3.75h6.5l7.5 7.5-5.75 5.75-7.5-7.5z"/><circle cx="6.75" cy="7.25" r="1.25"/>',
  log: '<path d="M4 3.5h9.5a2 2 0 0 1 2 2v11H6a2 2 0 0 1-2-2z"/><path d="M4 14.5a2 2 0 0 1 2-2h9.5"/>',
  raedur: '<path d="M3.5 4.5h13v9H10l-4 3v-3H3.5z"/>',
};
const KindMark = ({ k }: { k: string }) => (
  <span class={`kmark k-${k}`} aria-hidden="true"><svg viewBox="0 0 20 20">{raw(ICON[k] ?? ICON.mal!)}</svg></span>
);
const Lead = ({ e }: { e: EntityHit }) =>
  e.kind === "thingmenn" ? <Avatar name={e.title} party={e.member?.party} /> : e.kind === "flokkar" ? <PartyMark name={e.title} /> : <KindMark k={e.kind} />;

/** a compact typed result row (rail groups, kind tabs) */
export const EntityRow = ({ e, weak }: { e: EntityHit; weak?: boolean }) => (
  <a class={`erow k-${e.kind}`} href={e.href}>
    <Lead e={e} />
    <span class="erow-b">
      <span class="erow-t">{e.title}</span>
      <span class="erow-m">
        {e.kind === "thingmenn" && e.member?.party && <><Party name={e.member.party} plain />{e.meta && " · "}</>}
        {e.kind !== "thingmenn" && e.badge && e.kind !== "flokkar" && e.kind !== "nefndir" && e.kind !== "log" && <>{e.badge} · </>}
        {e.meta}
        {e.status && <> · {e.status}</>}
        {weak && <> · <em>líkt nafn, ekki nákvæm samsvörun</em></>}
      </span>
    </span>
    {e.stats && <span class="erow-s">{e.stats[0]}</span>}
  </a>
);
/** kept for callers that render a single card */
export const EntityCard = EntityRow;

const statusTone = (s: string | null | undefined) =>
  !s ? "" : /samþykkt|afgreidd|svarað(?!.*ekki)|svar barst/i.test(s) && !/ekki/i.test(s) ? "ok" : /fellt|ekki|dregin/i.test(s) ? "no" : "mid";

const TopCard = ({ e }: { e: EntityHit }) => {
  if (e.kind === "thingmenn" && e.member) {
    const m = e.member;
    return (
      <section class="top-card" style={pc(m.party)} aria-label="Besta samsvörun">
        <Avatar name={e.title} party={m.party} size="l" />
        <div class="tc-b">
          <h2 class="tc-t"><a href={e.href}>{e.title}</a></h2>
          <p class="tc-m">{m.party && <Party name={m.party} />}{m.constituency && <> · {m.constituency}</>}</p>
          <dl class="facts">
            {m.first && m.last && <div><dt>Þingseta</dt><dd>{m.first === m.last ? `${m.last}. þing` : `${m.first}.–${m.last}. þing`}</dd></div>}
            <div><dt>Ræður í safni</dt><dd>{n(m.speeches)}</dd></div>
            {m.lastSpeech && <div><dt>Síðasta ræða</dt><dd><a href={speechUrl(m.lastSpeech.id)}>{fmtDate(m.lastSpeech.started)}</a></dd></div>}
          </dl>
          <p class="tc-act"><a href={e.href}>Prófíll og ræður →</a></p>
        </div>
      </section>
    );
  }
  if (e.kind === "flokkar" && e.party) {
    const p = e.party;
    return (
      <section class="top-card" style={pc(e.title)} aria-label="Besta samsvörun">
        <PartyMark name={e.title} size="l" />
        <div class="tc-b">
          <h2 class="tc-t"><a href={e.href}>{e.title}</a></h2>
          <dl class="facts">
            {p.lthing && <div><dt>Þingmenn á {p.lthing}. þingi</dt><dd>{p.seats}</dd></div>}
            <div><dt>Ræður í safni</dt><dd>{n(p.speeches)}</dd></div>
          </dl>
          <p class="tc-act"><a href={e.href}>Þingmenn og ræður flokksins →</a></p>
        </div>
      </section>
    );
  }
  return (
    <section class="top-card" aria-label="Besta samsvörun">
      <div class="tc-b">
        <h2 class="tc-t"><a href={e.href}>{e.title}</a></h2>
        <p class="tc-m">{e.meta}{e.status && <> · <span class={`status ${statusTone(e.status)}`}>{e.status}</span></>}</p>
      </div>
    </section>
  );
};

/** One option row in the typeahead. */
const SugRow = ({ e, i }: { e: EntityHit; i: number }) => (
  <a id={`sug-${i}`} href={e.href} role="option" aria-selected="false" class="so">
    <Lead e={e} />
    <span class="so-b"><span class="so-t">{e.title}</span><span class="so-m">{e.kind === "thingmenn" ? [e.member?.party, e.meta].filter(Boolean).join(" · ") : e.meta}</span></span>
    <span class="so-k">{KIND_ONE[e.kind]}</span>
  </a>
);

export const Suggest = ({ ents, q }: { ents: EntityResult; q: string }) => {
  const strong = ents.thingmenn.filter((m) => m.strong);
  const people = strong.length ? strong : ents.thingmenn.slice(0, 2);
  const groups = KINDS.map((k) => ({ k, items: (k.id === "thingmenn" ? people : ents[k.id]).slice(0, k.id === "thingmenn" || k.id === "mal" ? 3 : 2) }))
    .filter((g) => g.items.length > 0).slice(0, 5);
  let i = 0;
  return (
    <>
      {groups.map((g) => (
        <div class="sg" role="group" aria-label={g.k.label}>
          <div class="sgh" aria-hidden="true">{g.k.id === "thingmenn" && !strong.length ? "Svipuð nöfn" : g.k.label}</div>
          {g.items.map((e) => <SugRow e={e} i={i++} />)}
        </div>
      ))}
      <a id={`sug-${i}`} class="so so-all" href={`/leit?q=${encodeURIComponent(q)}`} role="option" aria-selected="false">
        <KindMark k="raedur" />
        <span class="so-b"><span class="so-t">Leita að „{q}“ í ræðum</span></span>
        <kbd aria-hidden="true">↵</kbd>
      </a>
    </>
  );
};

const qs = (base: string, set: Record<string, string | null>) => {
  const u = new URLSearchParams(base);
  for (const [k, v] of Object.entries(set)) v === null ? u.delete(k) : u.set(k, v);
  return `/leit?${u.toString()}`;
};

const Tabs = ({ v }: { v: SearchView }) => {
  const e = v.entities;
  if (!e) return null;
  const href = (t?: string) => `/leit?q=${encodeURIComponent(v.q)}${t ? `&t=${t}` : ""}`;
  const tab = v.tab ?? "allt";
  const count = (k: Kind) => (k === "thingmenn" ? e.thingmenn.filter((m) => m.strong).length || e.thingmenn.length : e[k].length);
  return (
    <nav class="tabs" aria-label="Tegund niðurstaðna">
      <div class="tabs-in">
        <a href={href()} aria-current={tab === "allt" ? "page" : undefined}>Allt</a>
        <a href={href("raedur")} aria-current={tab === "raedur" ? "page" : undefined}>Ræður</a>
        {KINDS.filter((k) => e[k.id].length > 0).map((k) => (
          <a href={href(k.id)} aria-current={tab === k.id ? "page" : undefined}>{k.label} <span class="n">{count(k.id)}</span></a>
        ))}
      </div>
    </nav>
  );
};

const Filters = ({ v }: { v: SearchView }) => {
  const u = new URLSearchParams(v.baseQuery);
  const on = (k: string, val: string) => u.get(k) === val;
  const types: [string, string][] = [["ræða", "Ræður"], ["andsvar", "Andsvör"], ["flutningsræða", "Flutningsræður"], ["svar", "Svör ráðherra"], ["um fundarstjórn", "Fundarstjórn"]];
  const active: { label: string; key: string }[] = [];
  if (u.get("thm")) active.push({ label: v.memberName ?? "Einn þingmaður", key: "thm" });
  if (u.get("tegund") && !types.some(([t]) => t === u.get("tegund"))) active.push({ label: u.get("tegund")!, key: "tegund" });
  if (u.get("hlutverk")) active.push({ label: u.get("hlutverk")!, key: "hlutverk" });
  if (u.get("mal")) active.push({ label: `Innan máls ${u.get("mal")}`, key: "mal" });
  if (u.get("thing")) active.push({ label: `${u.get("thing")}. þing`, key: "thing" });
  if (u.get("fra")) active.push({ label: `frá ${fmtDate(u.get("fra")!)}`, key: "fra" });
  if (u.get("til")) active.push({ label: `til ${fmtDate(u.get("til")!)}`, key: "til" });
  if (u.get("embaetti")) active.push({ label: u.get("embaetti")!, key: "embaetti" });
  if (u.get("umraeda")) active.push({ label: `Umræða ${u.get("umraeda")}`, key: "umraeda" });
  return (
    <div class="filters" role="group" aria-label="Síur">
      <span class="seg" role="group" aria-label="Röðun">
        {v.q.trim() && <a href={qs(v.baseQuery, { nyjast: null })} aria-current={!u.get("nyjast") ? "true" : undefined}>Mikilvægast</a>}
        <a href={qs(v.baseQuery, { nyjast: "1" })} aria-current={u.get("nyjast") && u.get("nyjast") !== "elst" ? "true" : undefined}>Nýjast</a>
        <a href={qs(v.baseQuery, { nyjast: "elst" })} aria-current={u.get("nyjast") === "elst" ? "true" : undefined}>Elst</a>
      </span>
      {types.map(([val, label]) => (
        <a class="chip" href={qs(v.baseQuery, { tegund: on("tegund", val) ? null : val })} aria-current={on("tegund", val) ? "true" : undefined}>{label}</a>
      ))}
      {(v.partyList ?? []).map((p) => (
        <a class="chip" href={qs(v.baseQuery, { flokkur: on("flokkur", String(p.id)) ? null : String(p.id) })} aria-current={on("flokkur", String(p.id)) ? "true" : undefined} title={p.name}>
          <span class="dot" style={pc(p.name)} aria-hidden="true"></span>{partyLetter(p.name) === "–" ? "Utan flokka" : p.name.replace(/flokkur(inn)?$/, "fl.")}
        </a>
      ))}
      {active.map((a) => (
        <a class="chip" aria-current="true" href={qs(v.baseQuery, { [a.key]: null })} aria-label={`Fjarlægja síu: ${a.label}`}>{a.label} <span aria-hidden="true">×</span></a>
      ))}
    </div>
  );
};

const Coverage = ({ v }: { v: SearchView }) => (v.coverage ? <>{coverageText(v.coverage.first, v.coverage.last)}</> : null);

export const SearchPage = ({ v }: { v: SearchView }) => {
  const { result: r } = v;
  const parsed = r.query.parsed;
  const e = v.entities;
  const tab = v.tab ?? "allt";
  const strong = e ? e.thingmenn.filter((m) => m.strong) : [];
  const weak = e ? e.thingmenn.filter((m) => !m.strong) : [];
  // a query that mixes a name with topic words is rewritten by intent.ts before it gets here, so this only fires for names
  const nameMiss = !!e && strong.length === 0 && personLike(v.q) && (weak.length > 0 || /(son|dóttir)$/iu.test(v.q.trim()));
  const years = r.query.parsed.numbers.filter((x) => /^(19|20)\d{2}$/.test(x) && v.corpusFrom && Number(x) < Number(v.corpusFrom.slice(0, 4)));
  const u = new URLSearchParams(v.baseQuery);
  const after = v.corpusTo && u.get("fra") && u.get("fra")! > v.corpusTo;
  const before = v.corpusFrom && u.get("til") && u.get("til")! < v.corpusFrom;
  const words = r.query.parsed.parts.filter((x) => x.kind === "word");
  const top = e && tab === "allt" ? topResult(e, v.q) : null;
  const showHits = tab === "allt" || tab === "raedur";
  const order: Kind[] = ["thingmenn", "flokkar", "mal", "nefndir", "log", "efni", "umsagnir", "atkvaedi"];
  const groups = e && tab === "allt"
    ? order.map((k) => ({ k, items: (k === "thingmenn" ? strong : e[k]).filter((x) => x !== top) })).filter((g) => g.items.length > 0).slice(0, 4)
    : [];
  const empty = r.hits.length === 0 && (!e || KINDS.every((k) => e[k.id].length === 0));
  return (
    <Layout title={`${v.asked ?? v.q} – leit í ræðum Alþingis`} q={v.asked ?? v.q} canonical={`/leit?${v.baseQuery}`} noindex wide
      desc="Ræður, þingmál, þingmenn og lög sem leitin finnur. Allar beygingarmyndir orðanna eru teknar með."
      feed={v.q.trim() ? { href: `/leit/atom?${v.baseQuery}`, title: `Leit: ${v.q}` } : undefined}>
      <div class="sr-head">
        <h1 class="sr-q">{v.asked ? <>„{v.asked}“</> : v.q ? <>„{v.q}“</> : "Leit"}</h1>
        {v.interpreted && v.interpreted.length > 0 && (
          <p class="sr-how">Lesið sem: {v.interpreted.join(" · ")}{v.q.trim() ? <> · orð: <span class="interp">{r.query.description || v.q}</span></> : null} · <a href={`/leit?q=${encodeURIComponent(v.asked ?? v.q)}&ordrett=1`}>Leita orðrétt í staðinn</a></p>
        )}
        {v.refine && <p class="sr-how">Sía: <a href={v.refine.href}>{v.refine.label}</a></p>}
        {!v.interpreted && r.query.description && (
          <p class="sr-how">
            Leitað að: <span class="interp">{r.query.description}</span>
            {parsed.dropped.length > 0 && <> · slepptum: {parsed.dropped.join(", ")}</>}
          </p>
        )}
      </div>
      <Tabs v={v} />
      {glossaryHit(v.asked ?? v.q) && (() => { const g = glossaryHit(v.asked ?? v.q)!; return <p class="notice notice-soft"><strong>{g[0]}</strong> ({g[1]}): {g[2]} <a href="/um#ordskyringar">Fleiri orðskýringar</a></p>; })()}

      {nameMiss && (
        <div class="notice" role="status">
          <p><strong>Enginn þingmaður í safninu heitir „{v.q}“.</strong> <Coverage v={v} /></p>
          {weak.length > 0 && <p class="notice-m">Svipuð nöfn sem eru ekki sama manneskjan: {weak.slice(0, 4).map((w, i) => <>{i > 0 && ", "}<a href={w.href}>{w.title}</a></>)}.</p>}
        </div>
      )}
      {!nameMiss && v.suggestions.filter((s) => s.suggestions.length > 0).map((s) => (
        <p class="notice notice-soft">Orðið „{s.word}“ finnst ekki í safninu. Áttirðu við {s.suggestions.map((w, i) => <>{i > 0 && (i === s.suggestions.length - 1 ? " eða " : ", ")}<a href={`/leit?q=${encodeURIComponent(w)}`}>{w}</a></>)}?</p>
      ))}

      {e && tab !== "allt" && tab !== "raedur" && (
        <section class="klist" aria-label={kindLabel(tab)}>
          {(tab === "thingmenn" ? [...strong, ...weak] : e[tab]).map((x) => <EntityRow e={x} weak={tab === "thingmenn" && !x.strong} />)}
          {e[tab].length === 0 && <p class="empty">Ekkert fannst í flokknum {kindLabel(tab)}.</p>}
        </section>
      )}

      {showHits && (
        <div class={top || groups.length ? "sr-grid" : "sr-grid one"}>
          {(top || groups.length > 0) && (
            <aside class="side" aria-label="Aðrar niðurstöður">
              {top && <TopCard e={top} />}
              {groups.map((g) => (
                <section class="group">
                  <h2 class="group-h"><span>{kindLabel(g.k)}</span>{g.items.length > 3 && <a href={`/leit?q=${encodeURIComponent(v.q)}&t=${g.k}`}>Sjá allt ({g.items.length})</a>}</h2>
                  {g.items.slice(0, 3).map((x) => <EntityRow e={x} />)}
                </section>
              ))}
            </aside>
          )}
          <section class="hits" aria-label="Ræður">
            <div class="hits-h">
              <h2>Ræður{r.total !== undefined && r.total > 0 && <span class="n"> {r.totalCapped ? `${n(r.total)}+` : n(r.total)}</span>}</h2>
              {r.hits.length > 0 && <span class="hits-x"><a href={`/leit/atom?${v.baseQuery}`} hx-boost="false">Fylgjast með (Atom)</a> · <a href={`/leit.csv?${v.baseQuery}`} hx-boost="false" download>Sækja CSV</a></span>}
            </div>
            {(r.hits.length > 0 || /(^|&)(tegund|flokkur|nyjast|thm|mal|thing|fra|til|embaetti|umraeda|hlutverk)=/.test(v.baseQuery)) && <Filters v={v} />}
            {r.window && (
              <p class="hint">
                Algengt orð: raðað {r.window.from ? `frá ${fmtDate(r.window.from)}` : r.window.to ? `til ${fmtDate(r.window.to)}` : "innan efnismestu málsgreinanna"}
                {r.window.capped && r.window.from ? " (efnismestu málsgreinarnar)" : ""}. Þrengdu með dagsetningum, þingmanni eða flokki til að leita utan þess.
              </p>
            )}
            {r.matterCards.length > 0 && !e && (
              <div class="mcards">
                {r.matterCards.map((c) => (
                  <div class="erow k-mal"><KindMark k="mal" /><span class="erow-b"><a class="erow-t" href={matterUrl(c.lthing, c.cls, c.nr)}>{c.title}</a><span class="erow-m">{c.nr}. mál á {c.lthing}. þingi</span></span><a class="erow-s" href={c.althingiUrl} rel="noopener">Á vef Alþingis →</a></div>
                ))}
              </div>
            )}
            {years.length > 0 && r.hits.length > 0 && <p class="notice notice-soft">Ræður frá {years.join(", ")} eru ekki í safninu (það nær aftur til {fmtDate(v.corpusFrom!)}); hér er leitað að ártalinu í textanum.</p>}
            {r.hits.length === 0 ? (
              <div class="empty-state">
                <p class="es-t"><strong>Engar niðurstöður{empty ? "" : " í ræðum"}.</strong></p>
                {after && <p>Nýjustu ræður í safninu eru frá {fmtDate(v.corpusTo!)}; ræður eftir það hafa ekki verið sóttar enn. <a href={`/dagar/${v.corpusTo}`}>Síðasti þingdagur í safninu</a> · <a href={qs(v.baseQuery, { fra: null, til: null })}>sama leit án dagsetninga</a></p>}
                {before && <p>Ræður fyrir {fmtDate(v.corpusFrom!)} eru ekki komnar í safnið. <a href={qs(v.baseQuery, { fra: null, til: null })}>Sama leit án dagsetninga</a></p>}
                {!after && !before && years.length > 0 && <p>Ræður frá {years.join(", ")} eru ekki í safninu enn (það nær aftur til {fmtDate(v.corpusFrom!)}).</p>}
                {words.length > 1 && <p>Öll orðin þurfa að koma fyrir í sömu málsgrein. Prófaðu eitt í einu: {words.map((w, i) => <>{i > 0 && " · "}<a href={qs(v.baseQuery, { q: w.text })}>{w.text}</a></>)}</p>}
                {!nameMiss && <p><Coverage v={v} /></p>}
                <ul>
                  <li>Leitin nær til ræðna frá 115. þingi (október 1991){v.corpusFrom ? ` (safnið sem er sótt nú nær aftur til ${fmtDate(v.corpusFrom)})` : ""}.</li>
                  <li>Framíköll eru ekki leitarbær.</li>
                  {parsed.numbers.length > 0 && <li>Tölur ({parsed.numbers.join(", ")}) eru bornar saman við textann sjálfan, ekki beygingarmyndir.</li>}
                  <li>Prófaðu færri orð eða eina orðmynd; leitin finnur allar beygingarmyndir orðs.</li>
                </ul>
              </div>
            ) : (
              <div class="hit-list"><Rows v={v} /></div>
            )}
          </section>
        </div>
      )}
    </Layout>
  );
};

// ---------------------------------------------------------------- speech

/** The share card of a speech: led by the matter, or by the kind of speech when it belongs to no matter. */
export const speechCard = (s: SpeechPage): Card => {
  const type = headTitle(s.type), when = fmtDateTime(s.started), name = s.memberName || "Óþekktur ræðumaður", party = s.party ?? "";
  const title = s.matter ? headTitle(s.matter.title ?? `${s.matter.nr}. mál á ${s.matter.lthing}. þingi`) : `${type} á Alþingi`;
  return {
    path: `/og/raedur/${s.id}.png`, memberId: s.memberId, ...cardColour(s.party), title, kicker: s.matter ? `${type} á Alþingi, ${when}` : headTitle(when), name, party, initials: initials(name), facts: [],
    alt: `${[name, party].filter(Boolean).join(", ")}. ${type} á Alþingi, ${when}${s.matter ? `: ${title}` : ""}`,
  };
};

export const SpeechPageView = ({ s }: { s: SpeechPage }) => {
  const deb = debateLabel(s.debate);
  const cite = citation(s);
  return (
    <Layout
      title={`${s.memberName} – ${s.type} ${fmtDateTime(s.started)}${s.matter?.title ? ` – ${headTitle(s.matter.title)}` : ""}`}
      desc={s.paragraphs.length ? speechDescription(s.paragraphs.map((p) => p.text)) : undefined}
      canonical={`/raedur/${s.id}`} noindex={s.paragraphs.length === 0} card={speechCard(s)} ogType="article" published={`${s.started.replace(" ", "T")}Z`}
      crumbs={s.matter
        ? [["Þingmál", "/mal"], [`${s.matter.lthing}. þing`, `/mal/${s.matter.lthing}`], [headTitle(s.matter.title ?? `${s.matter.nr}. mál`), matterUrl(s.matter.lthing, s.matter.cls, s.matter.nr)], [`${s.memberName}, ${s.type}`, `/raedur/${s.id}`]]
        : [["Þingdagar", "/dagar"], [s.date.slice(0, 4), `/dagar/${s.date.slice(0, 4)}`], [fmtDate(s.date), `/dagar/${s.date}`], [`${s.memberName}, ${s.type}`, `/raedur/${s.id}`]]}
      jsonld={{
        "@context": "https://schema.org", "@type": "CreativeWork", name: `${s.type} – ${s.memberName}, ${fmtDateTime(s.started)}`,
        author: { "@type": "Person", name: s.memberName, ...(s.memberId === null ? {} : { url: `${SITE}/thingmenn/${s.memberId}` }) },
        datePublished: s.date, inLanguage: "is", url: `${SITE}/raedur/${s.id}`,
        ...(s.matter?.title ? { about: { "@type": "Thing", name: headTitle(s.matter.title), url: `${SITE}${matterUrl(s.matter.lthing, s.matter.cls, s.matter.nr)}` } } : {}),
        ...(s.althingiUrl ? { isBasedOn: s.althingiUrl } : {}),
      }}
    >
      <article class="speech">
        <header class="sp-head">
          {s.matter && (
            <p class="sp-matter"><a href={matterUrl(s.matter.lthing, s.matter.cls, s.matter.nr)}>{s.matter.title ?? `${s.matter.nr}. mál`}</a>
              <span> · {s.matter.nr}. mál{s.matter.cls === "B" ? " (B-mál: titill úr ræðuskrá, engin skjöl)" : ""} á {s.matter.lthing}. þingi</span></p>
          )}
          <div class="who-line">
            <Avatar name={s.memberName} party={s.party} size="l" />
            <div>
              <h1>{s.memberId === null ? s.memberName : <a href={`/thingmenn/${s.memberId}`}>{s.memberName}</a>}</h1>
              <p class="who-m">{s.memberId === null && <>skammstöfun í ræðuskrá; ekki enn tengd þingmanni</>}{s.party && <Party name={s.party} />}{s.office && <> · {s.office}</>}{s.capacity && s.capacity !== "þingmaður" && <> · {s.capacity}</>}</p>
            </div>
          </div>
          <p class="sp-meta">
            <span class="tag">{s.type}</span>
            {deb && <span class="tag">{deb}</span>}
            <time datetime={s.started.replace(" ", "T")}>{fmtDateTime(s.started)}{s.ended ? `–${fmtTime(s.ended)}` : ""}</time>
            {s.wordCount ? <span>{n(s.wordCount)} orð</span> : null}
            {s.provisional && <span>bráðabirgðatexti: lokatexti Alþingis hefur ekki borist</span>}
          </p>
          <p class="sp-links">
            <a href={`/dagar/${s.date}`}>Allur þingdagurinn</a>
            {s.vodUrl && <a href={s.vodUrl} rel="noopener">Horfa á upptöku</a>}
            {s.audioUrl && <a href={s.audioUrl} rel="noopener">Hljóð</a>}
            {s.althingiUrl && <a href={s.althingiUrl} rel="noopener">Á vef Alþingis →</a>}
          </p>
        </header>
        <section class="prose" aria-label="Ræðutexti">
          {s.paragraphs.map((p) => (
            <div class="para" id={`mgr-${p.seq + 1}`}>
              <a class="n" href={`#mgr-${p.seq + 1}`} title="Tengill á þessa málsgrein" aria-label={`Málsgrein ${p.seq + 1}`}>{p.seq + 1}</a>
              <p>{p.text}</p>
              {p.interjections.map((i) => <p class="interj"><span>Framíkall</span> {i}</p>)}
            </div>
          ))}
          {s.paragraphs.length === 0 && <p class="empty">Texti ræðunnar hefur ekki verið sóttur enn.</p>}
        </section>
        <section class="cite-box" aria-labelledby="tilv">
          <h2 id="tilv">Tilvitnun</h2>
          <div class="cite-row">
            <input id="cite" class="cite" type="text" readonly value={cite} onfocus="this.select()" aria-label="Tilvitnun" />
            <button type="button" class="btn" data-copy="cite">Afrita</button>
          </div>
          <p class="hint">Smelltu á málsgreinanúmer til að fá tengil á hana ({SITE}/raedur/{s.id}#mgr-N).</p>
        </section>
        <nav class="pager" aria-label="Ræður í sama máli">
          {s.prevId ? <a href={`/raedur/${s.prevId}`} rel="prev"><span>Fyrri ræða í málinu</span></a> : <span />}
          {s.nextId ? <a href={`/raedur/${s.nextId}`} rel="next" class="next"><span>Næsta ræða í málinu</span></a> : <span />}
        </nav>
      </article>
    </Layout>
  );
};

// ---------------------------------------------------------------- matter

const VoteBar = ({ yes, no, abstain }: { yes: number | null; no: number | null; abstain: number | null }) => {
  const t = (yes ?? 0) + (no ?? 0) + (abstain ?? 0);
  if (!t) return null;
  const w = (x: number | null) => `width:${(((x ?? 0) / t) * 100).toFixed(1)}%`;
  return (
    <span class="vbar" role="img" aria-label={`já ${yes ?? 0}, nei ${no ?? 0}, sátu hjá ${abstain ?? 0}`}>
      <span class="v-y" style={w(yes)}></span><span class="v-n" style={w(no)}></span><span class="v-a" style={w(abstain)}></span>
    </span>
  );
};

const matterDescription = (m: MatterPage): string => clip([
  `${m.typeLabel ? headTitle(m.typeLabel) : m.cls === "B" ? "Dagskrárliður (B-mál)" : "Þingmál"}, ${m.nr}. mál á ${m.lthing}. þingi.`,
  m.subtitle ? `${headTitle(m.subtitle).replace(/\.$/, "")}.` : "",
  m.statusText ? `Staða: ${m.statusText.replace(/\.$/, "")}.` : "",
  `Í safninu: ${[count(m.speechCount, "ræða", "ræður"), m.documents.length ? count(m.documents.length, "þingskjal", "þingskjöl") : "", m.votes.length ? count(m.votes.length, "atkvæðagreiðsla", "atkvæðagreiðslur") : ""].filter(Boolean).join(", ")}.`,
].filter(Boolean).join(" "), 300);

export const MatterPageView = ({ m, x }: { m: MatterPage; x?: MatterExtras }) => {
  const url = matterUrl(m.lthing, m.cls, m.nr);
  const byStage = new Map<string, MatterPage["speeches"]>();
  for (const s of m.speeches) {
    const k = debateLabel(s.debate) ?? "Aðrar ræður";
    byStage.set(k, [...(byStage.get(k) ?? []), s]);
  }
  return (
    <Layout title={`${headTitle(m.title)} – ${m.nr}. mál á ${m.lthing}. þingi${m.cls === "B" ? " (B-mál)" : ""}`} canonical={url} ogType="article"
      desc={matterDescription(m)} feed={{ href: `${url}/atom`, title: `Nýtt í málinu: ${headTitle(m.title)}` }}
      crumbs={[["Þingmál", "/mal"], [`${m.lthing}. þing`, `/mal/${m.lthing}`], [headTitle(m.title), url]]}
      jsonld={m.cls === "A" && /^frumvarp/i.test(m.typeLabel ?? "") ? {
        "@context": "https://schema.org", "@type": "Legislation", name: headTitle(m.title), legislationType: m.typeLabel,
        legislationIdentifier: `${m.nr}. mál á ${m.lthing}. löggjafarþingi`, inLanguage: "is", url: `${SITE}${url}`, sameAs: m.althingiUrl,
        ...(m.laws.length ? { legislationChanges: m.laws.map((l) => ({ "@type": "Legislation", name: `Lög nr. ${l.nr}/${l.year}`, legislationIdentifier: `${l.nr}/${l.year}`, url: `${SITE}/log/${l.year}/${l.nr}` })) } : {}),
      } : undefined}>
      <header class="page-head">
        <p class="crumbs">{m.nr}. mál á {m.lthing}. þingi {m.typeLabel && <span class="tag">{m.typeLabel}</span>} {m.cls === "B" && <span class="tag">B-mál</span>}</p>
        <h1>{m.title}</h1>
        {m.subtitle && <p class="lede">{m.subtitle}</p>}
        {m.statusText && <p><span class={`status ${statusTone(m.statusText)}`}><span class="sr">Staða: </span>{m.statusText}</span></p>}
        <p class="sp-links">
          {m.speechCount > 0 && <a href={`${url}/umraeda`}>Öll umræðan á einni síðu</a>}
          <a href={`${url}/atom`} hx-boost="false">Fylgjast með málinu (Atom)</a>
          <a href={m.althingiUrl} rel="noopener">Á vef Alþingis →</a>
        </p>
      </header>
      {m.cls === "B" && <p class="notice notice-soft">B-mál: titill úr ræðuskrá; engin þingskjöl eða atkvæðagreiðslur fylgja.</p>}
      {m.cls === "A" && !m.detailFetched && <p class="notice notice-soft">Upplýsingar um stöðu máls, skjöl og atkvæðagreiðslur hafa ekki verið sóttar enn.</p>}
      {(m.topics.length > 0 || m.laws.length > 0 || m.links.length > 0 || (x && (x.committees.length > 0 || x.rapporteurs.length > 0))) && (
        <dl class="kv">
          {m.topics.length > 0 && <div><dt>Efnisflokkar</dt><dd class="chips">{m.topics.map((t) => <a class="chip" href={`/efni/${t.id}`}>{t.name}</a>)}</dd></div>}
          {m.laws.length > 0 && <div><dt>Breytir lögum</dt><dd>{m.laws.map((l, i) => <>{i > 0 && ", "}<a href={`/log/${l.year}/${l.nr}`}>lög nr. {l.nr}/{l.year}</a></>)}</dd></div>}
          {x && x.committees.length > 0 && <div><dt>Nefnd</dt><dd>{x.committees.map((c, i) => <>{i > 0 && ", "}<a href={`/nefndir/${c.id}`}>{c.name}</a></>)}</dd></div>}
          {x && x.rapporteurs.length > 0 && <div><dt>Framsögumenn nefndar</dt><dd>{x.rapporteurs.map((r, i) => <>{i > 0 && ", "}<a href={`/thingmenn/${r.memberId}`}>{r.name}</a></>)}</dd></div>}
          {m.links.length > 0 && <div><dt>Tengd mál</dt><dd>{m.links.map((l, i) => <>{i > 0 && ", "}<a href={matterUrl(l.lthing, l.cls, l.nr)}>{l.title ?? `${l.nr}. mál`} ({l.lthing}. þing)</a></>)}</dd></div>}
        </dl>
      )}

      {x && x.timeline.length > 1 && (
        <section id="ferill">
          <h2>Ferill málsins</h2>
          <ol class="srows">
            {x.timeline.map((e) => (
              <li>{e.href
                ? <a class="srow srow-2" href={e.href}><time class="srow-t">{shortDate(e.at)}</time><span class="srow-w">{e.label}</span><span class="srow-k">{e.kind}</span></a>
                : <span class="srow srow-2"><time class="srow-t">{shortDate(e.at)}</time><span class="srow-w">{e.label}</span><span class="srow-k">{e.kind}</span></span>}</li>
            ))}
          </ol>
        </section>
      )}

      {m.documents.length > 0 && (
        <section id="skjol">
          <h2>Þingskjöl <span class="n">{m.documents.length}</span></h2>
          <div class="table-wrap"><table>
            <thead><tr><th class="num">Nr.</th><th>Tegund</th><th>Útbýtt</th><th><span class="sr">Tengill</span></th></tr></thead>
            <tbody>
              {m.documents.map((d) => (
                <tr><td class="num">{d.nr}</td><td>{d.type}</td><td class="mut">{d.issued ? fmtDate(d.issued) : ""}</td><td class="end"><a href={`/thingskjol/${m.lthing}/${d.nr}`}>Skjal</a>{d.htmlUrl && <> · <a href={d.htmlUrl} rel="noopener">althingi.is</a></>}</td></tr>
              ))}
            </tbody>
          </table></div>
        </section>
      )}

      {m.votes.length > 0 && (
        <section id="atkvaedi">
          <h2>Atkvæðagreiðslur <span class="n">{m.votes.length}</span></h2>
          <div class="table-wrap"><table class="votes">
            <thead><tr><th>Tími</th><th>Um hvað</th><th class="num">Já</th><th class="num">Nei</th><th class="num">Hjá</th><th>Niðurstaða</th></tr></thead>
            <tbody>
              {m.votes.map((v) => (
                <tr><td class="mut nowrap"><a href={v.althingiUrl} rel="noopener" title="Atkvæðagreiðslan á vef Alþingis">{v.at ? `${shortDate(v.at)} ${fmtTime(v.at)}` : `nr. ${v.id}`}</a></td><td>{v.kind}</td><td class="num">{v.yes ?? "–"}</td><td class="num">{v.no ?? "–"}</td><td class="num">{v.abstain ?? "–"}</td>
                  <td><span class="vres">{v.result ?? v.method ?? ""}</span><VoteBar yes={v.yes} no={v.no} abstain={v.abstain} /></td></tr>
              ))}
            </tbody>
          </table></div>
          <p class="hint">Tíminn vísar á atkvæðagreiðsluna á vef Alþingis.</p>
        </section>
      )}

      {(m.consultations.length > 0 || m.submissionCount > 0) && (
        <section id="umsagnir">
          <h2>Umsagnir</h2>
          <p class="mut">{m.consultations.length} umsagnabeiðnir{m.consultations[0]?.due ? ` (frestur til ${fmtDate(m.consultations[m.consultations.length - 1]!.due!)})` : ""} · {m.submissionCount} erindi bárust.</p>
          <details><summary>Sýna umsagnabeiðnir</summary>
            <div class="table-wrap"><table><tbody>{m.consultations.map((c) => <tr><td>{c.recipient}</td><td class="mut">{c.committee}</td></tr>)}</tbody></table></div>
          </details>
          {x && x.submissions.length > 0 && (
            <details open={x.submissions.length <= 25}><summary>Erindi sem bárust ({x.submissions.length})</summary>
              <div class="table-wrap"><table><tbody>{x.submissions.map((s) => <tr><td>{s.pdfUrl ? <a href={s.pdfUrl} rel="noopener">{s.sender}</a> : s.sender}</td><td class="mut">{s.kind ?? ""}</td><td class="mut nowrap">{s.received ? shortDate(s.received) : ""}</td></tr>)}</tbody></table></div>
            </details>
          )}
        </section>
      )}

      <section id="raedur">
        <h2>Ræður <span class="n">{m.speechCount}</span></h2>
        {m.speechCount === 0 && <p class="empty">Engar ræður eru í safninu fyrir þetta mál (enn).</p>}
        {[...byStage].map(([stage, list]) => (
          <>
            <h3>{stage}</h3>
            <ol class="srows">
              {list.map((s) => (
                <li><a class="srow" href={speechUrl(s.id)}><time class="srow-t">{shortDate(s.date)} <b>{fmtTime(s.started)}</b></time><span class="srow-w">{s.memberName}</span><span class="srow-k">{s.type}</span><span class="srow-n">{s.words ? `${n(s.words)} orð` : ""}</span></a></li>
              ))}
            </ol>
          </>
        ))}
        {m.speechCount > m.speeches.length && <p class="hint">Sýnir {m.speeches.length} af {m.speechCount} ræðum.</p>}
        {m.speechCount > 0 && (
          <form class="inline-search" action="/leit" method="get" role="search">
            <input type="hidden" name="thing" value={String(m.lthing)} /><input type="hidden" name="mal" value={`${m.cls.toLowerCase()}/${m.nr}`} />
            <input type="search" name="q" placeholder="Leita innan þessa máls…" aria-label="Leita innan málsins" required /><button class="btn" type="submit">Leita</button>
          </form>
        )}
      </section>
    </Layout>
  );
};

// ---------------------------------------------------------------- law, member, party, day, home, about

export const LawPageView = ({ l }: { l: LawPage }) => {
  const { year, nr, law, matters } = l;
  const label = `Lög nr. ${nr}/${year}`;
  const known = lawKnown(l);
  return (
    <Layout title={law ? `${law.title} (${label})` : `${label} – mál sem breyttu þeim`} canonical={known ? `/log/${year}/${nr}` : undefined}
      desc={known ? clip([law ? `${label}: ${law.title}.` : `${label}, ekki í gildandi lagasafni.`, law?.inForce ? `${law.inForce.replace(/\.$/, "")}.` : "",
        `Í safninu: ${[matters.length || !l.amends.length ? count(matters.length, "þingmál sem breytir lögunum", "þingmál sem breyta lögunum") : "", l.amendedBy.length ? `${n(l.amendedBy.length)} breytingarlög` : "", l.amends.length ? `${n(l.amends.length)} lög sem þau breyttu` : ""].filter(Boolean).join(", ")}.`].filter(Boolean).join(" "), 300) : undefined}
      crumbs={law ? [["Lög", "/log"], [`Lög frá ${year}`, `/log/${year}`], [law.title, `/log/${year}/${nr}`]] : undefined}
      jsonld={law ? { "@context": "https://schema.org", "@type": "Legislation", name: law.title, legislationIdentifier: `${nr}/${year}`, inLanguage: "is", url: `${SITE}/log/${year}/${nr}`, sameAs: lawUrl(year, nr) } : undefined}>
      <header class="page-head">
        <p class="crumbs">Lög{law?.chapter ? ` · ${law.chapter}` : ""}</p>
        <h1>{law?.title ?? label}</h1>
        <dl class="facts">
          {law && <div><dt>Númer</dt><dd>{label}</dd></div>}
          {law?.inForce && <div><dt>Gildi</dt><dd>{law.inForce}</dd></div>}
          {law?.matter && <div><dt>Ferill</dt><dd>{law.matter.title
            ? <a href={matterUrl(law.matter.lthing, "A", law.matter.nr)}>{law.matter.nr}. mál á {law.matter.lthing}. þingi</a>
            : <>{law.matter.nr}. mál á {law.matter.lthing}. þingi</>}</dd></div>}
          {law && <div><dt>Útgáfa</dt><dd>{law.edition}</dd></div>}
          <div><dd><a href={lawUrl(year, nr)} rel="noopener">Á vef Alþingis →</a></dd></div>
        </dl>
      </header>
      <h2>Mál sem breyta lögunum ({matters.length})</h2>
      {matters.length === 0 && <p class="empty">Engin mál í safninu sem breyta þessum lögum (enn).</p>}
      <div class="klist">
        {matters.map((m) => (
          <a class="erow k-mal" href={matterUrl(m.lthing, m.cls, m.nr)}><KindMark k="mal" />
            <span class="erow-b"><span class="erow-t">{m.title}</span><span class="erow-m">{m.nr}. mál á {m.lthing}. þingi{m.status ? ` · ${m.status}` : ""}</span></span></a>
        ))}
      </div>
      {l.amendedBy.length > 0 && <>
        <h2>Breytt með ({l.amendedBy.length})</h2>
        <ul class="plain">
          {l.amendedBy.map((a) => <li><a href={`/log/${a.year}/${a.nr}`}>L. {a.nr}/{a.year}</a>{a.title ? ` · ${a.title}` : ""}{a.effective ? <span class="mut"> ({a.effective})</span> : null}</li>)}
        </ul>
      </>}
      {l.amends.length > 0 && <>
        <h2>Lög sem þessi lög breyttu ({l.amends.length})</h2>
        <ul class="plain">
          {l.amends.map((a) => <li><a href={`/log/${a.year}/${a.nr}`}>L. {a.nr}/{a.year}</a>{a.title ? ` · ${a.title}` : ""}</li>)}
        </ul>
      </>}
      {law && <p class="mut">Úr lagasafni Alþingis, útgáfu {law.edition}. Lagatextinn sjálfur er á vef Alþingis.</p>}
    </Layout>
  );
};

export const memberCard = (m: MemberPage): Card => {
  const latest = [...m.seats].reverse().find((s) => s.party);
  const ls = m.seats.map((s) => s.lthing), [a, b] = [Math.min(...ls), Math.max(...ls)];
  const sub = [latest?.party, latest?.constituency].filter(Boolean).join(", ") || "Ræður á Alþingi";
  return {
    path: `/og/thingmenn/${m.id}.png`, memberId: m.id, ...cardColour(latest?.party), title: m.name, kicker: sub, name: m.name, party: latest?.party ?? "", initials: initials(m.name),
    facts: [...(ls.length ? [["Þingseta", a === b ? `${a}. þing` : `${a}.–${b}. þing`] as [string, string]] : []), ["Ræður í safni", n(m.speechCount)]],
    alt: `${m.name}. ${sub}. ${count(m.speechCount, "ræða", "ræður")} í safninu.`,
  };
};

export const MemberPageView = ({ m }: { m: MemberPage }) => {
  const latest = [...m.seats].reverse().find((s) => s.party);
  const sessions = [...new Set(m.seats.map((s) => s.lthing))].sort((a, b) => a - b);
  return (
    <Layout title={`${m.name} – ræður á Alþingi`} canonical={`/thingmenn/${m.id}`} card={memberCard(m)} ogType="profile"
      desc={[`${[m.name, latest?.party, latest?.constituency].filter(Boolean).join(", ")}.`,
        sessions.length ? `Þingseta: ${sessions.length === 1 ? `${sessions[0]}. þing` : `${sessions[0]}.–${sessions[sessions.length - 1]}. þing`}.` : "",
        `${count(m.speechCount, "ræða", "ræður")} í safninu, nýjustu ræður fyrst.`].filter(Boolean).join(" ")}
      crumbs={[["Þingmenn", "/thingmenn"], [m.name, `/thingmenn/${m.id}`]]}
      jsonld={{ "@context": "https://schema.org", "@type": "Person", name: m.name, ...(m.born ? { birthDate: m.born } : {}), url: `${SITE}/thingmenn/${m.id}`, sameAs: m.althingiUrl }}>
      <header class="profile" style={pc(latest?.party)}>
        <Avatar name={m.name} party={latest?.party} size="l" />
        <div class="pr-b">
          <h1>{m.name}</h1>
          <p class="who-m">{latest?.party && <Party name={latest.party} />}{latest?.constituency && <> · {latest.constituency}</>}</p>
          <dl class="facts">
            {sessions.length > 0 && <div><dt>Þingseta</dt><dd>{sessions.length === 1 ? `${sessions[0]}. þing` : `${sessions[0]}.–${sessions[sessions.length - 1]}. þing`}</dd></div>}
            <div><dt>Ræður í safni</dt><dd>{n(m.speechCount)}</dd></div>
            {m.born && <div><dt>Fæðingardagur</dt><dd>{fmtDate(m.born)}</dd></div>}
            <div><dd><a href={m.althingiUrl} rel="noopener">Á vef Alþingis →</a></dd></div>
          </dl>
        </div>
      </header>
      <form class="inline-search" action="/leit" method="get" role="search">
        <input type="hidden" name="thm" value={String(m.id)} /><input type="hidden" name="beint" value="1" />
        <input type="search" name="q" placeholder={`Leita í ræðum ${m.name}…`} aria-label="Leita í ræðum þingmannsins" required /><button class="btn" type="submit">Leita</button>
      </form>
      <section id="raedur">
        <h2>Nýjustu ræður</h2>
        {m.recent.length === 0 && <p class="empty">Engar ræður með texta eru í safninu fyrir þennan þingmann (enn).</p>}
        <ol class="srows">
          {m.recent.map((r) => (
            <li><a class="srow srow-2" href={speechUrl(r.id)}>
              <time class="srow-t">{shortDate(r.started)} <b>{fmtTime(r.started)}</b></time>
              <span class="srow-w">{r.matterTitle ?? <span class="mut">Án máls</span>}</span>
              <span class="srow-k">{r.type}</span>
              <span class="srow-n">{r.words ? `${n(r.words)} orð` : ""}</span>
            </a></li>
          ))}
        </ol>
      </section>
      {m.seats.length > 0 && (
        <section>
          <h2>Þingseta</h2>
          <details open={m.seats.length <= 8}>
            <summary>{m.seats.length} tímabil á {sessions.length} {sessions.length === 1 ? "þingi" : "þingum"}</summary>
            <div class="table-wrap"><table>
              <thead><tr><th class="num">Þing</th><th>Staða</th><th>Flokkur</th><th>Kjördæmi</th><th>Tímabil</th></tr></thead>
              <tbody>{[...m.seats].reverse().map((s) => <tr><td class="num">{s.lthing}</td><td>{s.kind}</td><td>{s.party && <Party name={s.party} />}</td><td>{s.constituency}</td><td class="mut nowrap">{s.from ? shortDate(s.from) : ""}{s.to ? ` – ${shortDate(s.to)}` : ""}</td></tr>)}</tbody>
            </table></div>
          </details>
          <p class="hint">„með varamann“ merkir að þingmaður er í leyfi og varamaður situr í hans stað.</p>
        </section>
      )}
    </Layout>
  );
};

export const PartyPageView = ({ p }: { p: PartyPage }) => {
  const sitting = p.members.filter((m) => m.sitting);
  const others = p.members.filter((m) => !m.sitting);
  const max = Math.max(1, ...p.top.map((t) => t.speeches));
  return (
    <Layout title={`${headTitle(p.name)} – þingmenn og ræður`} canonical={`/flokkar/${p.id}`} wide
      desc={`${headTitle(p.name)} á Alþingi: ${p.lthing ? `${count(sitting.length, "þingmaður", "þingmenn")} á ${p.lthing}. þingi, ` : ""}${count(p.speechCount, "ræða", "ræður")} í safninu. Þingmenn flokksins, hverjir hafa flutt flestar ræður og nýjustu ræðurnar.`}
      crumbs={[["Flokkar", "/flokkar"], [headTitle(p.name), `/flokkar/${p.id}`]]}>
      <header class="profile" style={pc(p.name)}>
        <PartyMark name={p.name} size="l" />
        <div class="pr-b">
          <h1>{p.name}</h1>
          <dl class="facts">
            {p.lthing && <div><dt>Þingmenn á {p.lthing}. þingi</dt><dd>{sitting.length}</dd></div>}
            <div><dt>Ræður í safni</dt><dd>{n(p.speechCount)}</dd></div>
          </dl>
        </div>
      </header>
      <p class="hint">Ræður teljast til flokksins sem þingmaðurinn sat fyrir daginn sem ræðan var flutt.</p>
      <div class="cols">
        <section>
          <h2>Þingmenn {p.lthing ? <>á {p.lthing}. þingi</> : null}</h2>
          {sitting.length === 0 && <p class="empty">Enginn þingmaður skráður.</p>}
          <div class="klist">
            {sitting.map((m) => (
              <a class="erow" href={`/thingmenn/${m.id}`}><Avatar name={m.name} party={p.name} />
                <span class="erow-b"><span class="erow-t">{m.name}</span><span class="erow-m">{[m.constituency, m.kind === "með varamann" ? "í leyfi" : null].filter(Boolean).join(" · ")}</span></span>
                <span class="erow-s">{n(m.speeches)} {m.speeches === 1 ? "ræða" : "ræður"}</span></a>
            ))}
          </div>
          {others.length > 0 && (
            <details class="more-d"><summary>Aðrir sem sátu fyrir flokkinn á {p.lthing}. þingi ({others.length})</summary>
              <div class="klist">
                {others.map((m) => (
                  <a class="erow" href={`/thingmenn/${m.id}`}><Avatar name={m.name} party={p.name} />
                    <span class="erow-b"><span class="erow-t">{m.name}</span><span class="erow-m">{[m.kind, m.constituency].filter(Boolean).join(" · ")}</span></span>
                    <span class="erow-s">{n(m.speeches)} {m.speeches === 1 ? "ræða" : "ræður"}</span></a>
                ))}
              </div>
            </details>
          )}
        </section>
        <section>
          <h2>Flestar ræður</h2>
          {p.top.length === 0 && <p class="empty">Engar ræður í safninu (enn).</p>}
          <ol class="bars">
            {p.top.map((t) => (
              <li><a href={`/thingmenn/${t.id}`}><span class="bar-l">{t.name}</span><span class="bar-v">{n(t.speeches)}</span>
                <span class="pbar" style={`${pc(p.name)};width:${((t.speeches / max) * 100).toFixed(1)}%`} aria-hidden="true"></span></a></li>
            ))}
          </ol>
        </section>
      </div>
      <section>
        <h2>Nýjustu ræður</h2>
        <ol class="srows">
          {p.recent.map((r) => (
            <li><a class="srow srow-3" href={speechUrl(r.id)}>
              <time class="srow-t">{shortDate(r.started)} <b>{fmtTime(r.started)}</b></time>
              <span class="srow-w"><b>{r.memberName}</b> <span class="mut">· {r.title ?? "Án máls"}</span></span>
              <span class="srow-k">{r.type}</span>
            </a></li>
          ))}
        </ol>
      </section>
    </Layout>
  );
};

export const DayPageView = ({ d }: { d: DayPage }) => (
  <Layout title={`Ræður á Alþingi ${fmtDate(d.date)}`} canonical={d.total ? `/dagar/${d.date}` : undefined}
    desc={d.total ? clip(`${count(d.total, "ræða", "ræður")} á Alþingi ${fmtDate(d.date)}.${d.groups.some((g) => g.title) ? ` Á dagskrá: ${d.groups.flatMap((g) => (g.title ? [headTitle(g.title)] : [])).join("; ")}.` : ""}`, 300) : undefined}
    crumbs={d.total ? [["Þingdagar", "/dagar"], [d.date.slice(0, 4), `/dagar/${d.date.slice(0, 4)}`], [fmtDate(d.date), `/dagar/${d.date}`]] : undefined}>
    <header class="page-head">
      <p class="crumbs">Þingdagur</p>
      <h1>{fmtDate(d.date)}</h1>
      <p class="lede">{d.total} ræður{d.total === 0 && " (enginn þingfundur í safninu þennan dag)"}{d.groups.length > 0 && ` í ${d.groups.length} ${d.groups.length === 1 ? "máli" : "málum"}`}</p>
    </header>
    <nav class="pager pager-top" aria-label="Aðrir dagar">
      {d.prev ? <a href={`/dagar/${d.prev}`} rel="prev"><span>{fmtDate(d.prev)}</span></a> : <span />}
      {d.next ? <a href={`/dagar/${d.next}`} rel="next" class="next"><span>{fmtDate(d.next)}</span></a> : <span />}
    </nav>
    {d.groups.map((g) => (
      <section class="day-g">
        <h2>{g.title && g.cls && g.nr !== null ? <a href={matterUrl(g.lthing, g.cls, g.nr)}>{g.title}</a> : "Án máls"} <span class="n">{g.speeches.length}</span></h2>
        <ol class="srows">
          {g.speeches.map((s) => (
            <li><a class="srow" href={speechUrl(s.id)}><time class="srow-t"><b>{fmtTime(s.started)}</b></time><span class="srow-w">{s.memberName}</span><span class="srow-k">{s.type}</span><span class="srow-n">{s.words ? `${n(s.words)} orð` : ""}</span></a></li>
          ))}
        </ol>
      </section>
    ))}
  </Layout>
);

/** A parliament chart: one dot per seat on concentric arcs, filled left to right by party. */
const Hemicycle = ({ parties }: { parties: { id: number; name: string; seats: number }[] }) => {
  const total = parties.reduce((a, p) => a + p.seats, 0);
  if (!total) return null;
  const rows = total > 40 ? 4 : 3;
  const radii = Array.from({ length: rows }, (_, i) => 0.42 + (0.58 * i) / (rows - 1));
  const sum = radii.reduce((a, b) => a + b, 0);
  const counts = radii.map((r) => Math.round((total * r) / sum));
  counts[rows - 1]! += total - counts.reduce((a, b) => a + b, 0);
  const pts: { x: number; y: number; a: number }[] = [];
  radii.forEach((r, i) => {
    const k = counts[i]!;
    for (let j = 0; j < k; j++) { const a = Math.PI * (1 - (k === 1 ? 0.5 : j / (k - 1))); pts.push({ x: r * Math.cos(a), y: -r * Math.sin(a), a }); }
  });
  pts.sort((p, q) => q.a - p.a);
  const seatOf: string[] = parties.flatMap((p) => Array(p.seats).fill(p.name));
  return (
    <svg class="hemi" viewBox="-1.08 -1.08 2.16 1.14" role="img" aria-label={parties.map((p) => `${p.name} ${p.seats}`).join(", ")}>
      {pts.map((p, i) => <circle cx={p.x.toFixed(3)} cy={p.y.toFixed(3)} r="0.058" style={`fill:${partyColor(seatOf[i])}`}><title>{seatOf[i]}</title></circle>)}
      <text x="0" y="-0.06" text-anchor="middle" class="hemi-n">{total}</text>
    </svg>
  );
};
// a rough left-to-right seating order; anything unknown goes to the right
const SPECTRUM = ["Sósíalistaflokkur Íslands", "Vinstrihreyfingin - grænt framboð", "Samfylkingin", "Píratar", "Flokkur fólksins", "Framsóknarflokkur", "Viðreisn", "Sjálfstæðisflokkur", "Miðflokkurinn"];
const spectrum = (name: string) => { const i = SPECTRUM.indexOf(name); return i < 0 ? 99 : i; };

export const HomePage = ({ stats, lthing, parties, agents, jsonld }: { stats: { speeches: number; from: string | null; to: string | null }; lthing?: number; parties?: { id: number; name: string; seats: number }[]; agents?: Child; jsonld?: object }) => {
  const seated = [...(parties ?? [])].sort((a, b) => spectrum(a.name) - spectrum(b.name));
  return (
    <Layout title="Leit í ræðum Alþingis" desc="Leitaðu í ræðum á Alþingi frá 1991 og finndu þingmál, þingmenn, atkvæðagreiðslur og lög. Leitin finnur allar beygingarmyndir orða." canonical="/" jsonld={jsonld}>
      <section class="hero">
        <h1>Leit í ræðum Alþingis</h1>
        <p class="lede">Finnur allar beygingarmyndir orðs: „hestinum“ finnur „hestur“. Leitaðu líka að þingmönnum, flokkum, málum og lögum.</p>
        <form class="hero-s" action="/leit" method="get" role="search">
          <input type="search" name="q" placeholder="til dæmis: veiðigjald, „virðulegi forseti“, 300. mál" aria-label="Leita" autofocus required enterkeyhint="search" />
          <button class="btn" type="submit">Leita</button>
        </form>
        <p class="examples"><span class="mut">Prófaðu</span> {["veiðigjald", "\"virðulegi forseti\"", "hælisleitendur", "lög nr. 34/1991", "300. mál"].map((q) => <a class="chip" href={`/leit?q=${encodeURIComponent(q)}`}>{q}</a>)}</p>
      </section>
      <p class="corpus">
        <b>{n(stats.speeches)}</b> ræður með texta{stats.from && stats.to ? <> frá {fmtDate(stats.from)} til {fmtDate(stats.to)}</> : ""}.
        {stats.to && <> <a href={`/dagar/${stats.to}`}>Nýjasti þingdagur</a></>}
      </p>
      {seated.length > 0 && lthing && (
        <section class="house" aria-labelledby="house-h">
          <h2 id="house-h">Þingheimur á {lthing}. þingi</h2>
          <div class="house-in">
            <Hemicycle parties={seated} />
            <ul class="legend">
              {[...seated].sort((a, b) => b.seats - a.seats).map((p) => (
                <li><a href={`/flokkar/${p.id}`}><PartyMark name={p.name} size="s" /><span class="lg-n">{p.name}</span><span class="lg-v">{p.seats}</span></a></li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {agents}
    </Layout>
  );
};

export const AboutPage = ({ archive = null }: { archive?: ArchiveInfo | null }) => (
  <Layout title="Um vefinn – leit í ræðum Alþingis" canonical="/um" desc="Hvaðan gögnin koma, hvað safnið nær yfir, hvað er áætlað og orðskýringar á heitum sem notuð eru um þingstörf.">
    <article class="doc">
      <h1>Um vefinn</h1>
      <p class="lede">Leitarvél yfir ræður Alþingis með íslenskri beygingargreiningu (<a href="https://github.com/jokull/lemma-is">lemma-is</a>).</p>
      <p>Gögnin koma úr opinni XML-þjónustu Alþingis; vefurinn sækir hvert skjal einu sinni, með 5 sekúndna millibili og auðkennir sig.</p>
      <h2>Uppruni og réttindi</h2>
      <p>Vefurinn er ekki á vegum Alþingis. Ræður, þingmál, atkvæðagreiðslur og lagasafn koma frá <a href="https://www.althingi.is">Alþingi</a> og síðurnar vísa á frumgögnin þar. Þessi vefur gerir ekki tilkall til réttinda yfir gögnunum; um þau gilda skilmálar Alþingis. Beri textum ekki saman gildir það sem stendur á vef Alþingis.</p>
      <h2>Ábendingar</h2>
      <p>Kóði vefsins er opinn á <a href="https://github.com/jokull/althingi">GitHub</a>. Þar má líka tilkynna villur og senda ábendingar.</p>
      <h2>Mörk safnsins</h2>
      <p>Ræðutexti er til frá 115. þingi (október 1991). Eldri ræður (fyrir 115. þing) eru aðeins skráðar í ræðuskrá, textinn er ekki sóttur og því ekki leitarbær. Allar „fyrstu“ og „samtals“ tölur eiga við tímabilið frá 115. þingi (október 1991).</p>
      {archive && <>
        <h2 id="gogn">Sækja gögnin</h2>
        <p>Ræðusafnið er allt í einni skrá: <a href={ARCHIVE_URL}>althingi.zip</a> ({n(Math.round(archive.bytes / 1e6))} MB, gögn til {fmtDate(archive.date)}). Í henni er SQLite-gagnagrunnur með ræðum, þingmönnum, þingmálum og atkvæðagreiðslum. Skráin er endurnýjuð mánaðarlega og kemur þá í stað þeirrar eldri. Heimildir og lýsing á töflunum eru í LESTUMIG.txt.</p>
      </>}
      <h2>Hvað er áætlað</h2>
      <p>Tengsl sem ekki eru gefin upp í gögnunum (til dæmis hvaða ræðu andsvar svarar) eru merkt sem áætluð. Framíköll eru birt en ekki leitarbær.</p>
      <h2 id="ordskyringar">Orðskýringar</h2>
      <dl class="kv gloss">
        {GLOSSARY.map(([is, en, d]) => <div><dt>{is} <span class="mut">· {en}</span></dt><dd>{d}</dd></div>)}
      </dl>
      <h2>Flýtilyklar</h2>
      <p><kbd>/</kbd> fer í leitarreitinn. Í tillögum færa <kbd>↑</kbd> og <kbd>↓</kbd> á milli og <kbd>Enter</kbd> opnar.</p>
      <h2 id="gervigreind">Fyrir gervigreind</h2>
      <p>Claude, ChatGPT, Cursor og önnur forrit geta leitað hér beint um opinn MCP-þjón á <code>{SITE}/mcp</code>, án innskráningar. <a href="/mcp">Leiðbeiningar</a> · <a href="/llms.txt">llms.txt</a>. Hver síða er líka til sem Markdown: bættu <code>.md</code> við slóðina.</p>
      <h2>Persónuvernd</h2>
      <p>Fyrirspurnir og IP-tölur eru ekki sendar til þriðja aðila.</p>
      <p class="hint">Lemmun byggir á Beygingarlýsingu íslensks nútímamáls (BÍN), © Stofnun Árna Magnússonar í íslenskum fræðum, CC BY-SA 4.0, um lemma-is.</p>
      <p class="hint">Ræðutexti 1991–2004, þar sem hann er til hér, er úr Íslensku risamálheildinni, þingræðumálheild (IGC-Parla 2026), Stofnun Árna Magnússonar í íslenskum fræðum, <a href="https://creativecommons.org/licenses/by/4.0/" rel="license">CC BY 4.0</a>, <a href="http://hdl.handle.net/20.500.12537/393">hdl.handle.net/20.500.12537/393</a>; textinn er klipptur úr TEI-skrám og málsgreinaskiptur.</p>
    </article>
  </Layout>
);

const LICENCE_IS: Record<string, string> = { "Attribution": "frjáls notkun ef höfundar er getið", "Public domain": "í almannaeigu" };
export const PhotoCreditsPage = ({ photos }: { photos: Photo[] }) => (
  <Layout title="Ljósmyndir af þingmönnum – höfundar og leyfi" canonical="/myndir" desc="Höfundar, leyfi og uppruni ljósmynda af þingmönnum sem birtast þegar tengli á vefinn er deilt. Myndirnar eru sóttar á Wikimedia Commons.">
    <article class="doc">
      <h1>Ljósmyndir af þingmönnum</h1>
      <p class="lede">Myndirnar birtast þegar tengli á þingmann eða ræðu er deilt á samfélagsmiðlum.</p>
      <p>Þær eru sóttar á Wikimedia Commons. Þær eru minnkaðar og skornar til en ekki breytt að öðru leyti.</p>
      <dl class="kv gloss">
        {[...photos].sort((a, b) => a.name.localeCompare(b.name, "is")).map((p) => (
          <div><dt><a href={`/thingmenn/${p.memberId}`}>{p.name}</a></dt>
            <dd>{p.artist} · {p.licenceUrl ? <a href={p.licenceUrl} rel="license noopener">{LICENCE_IS[p.licence] ?? p.licence}</a> : LICENCE_IS[p.licence] ?? p.licence} · <a href={p.page} rel="noopener">{p.file}</a></dd></div>
        ))}
      </dl>
    </article>
  </Layout>
);

export const NotFound = ({ what }: { what: string }) => (
  <Layout title="Fannst ekki">
    <div class="doc"><h1>Fannst ekki</h1><p class="lede">{what}</p><p><a class="btn" href="/">Á forsíðu</a></p></div>
  </Layout>
);
/** 500 and 503: same frame as NotFound; reads nothing from the database */
export const ServerError = () => (
  <Layout title="Villa kom upp">
    <div class="doc"><h1>Villa kom upp</h1><p class="lede">Ekki tókst að sækja síðuna. Reyndu aftur eftir smástund.</p><p><a class="btn" href="/">Á forsíðu</a></p></div>
  </Layout>
);

// ---------------------------------------------------------------- document, topic, committee, transcript

export const DocPageView = ({ d }: { d: DocPage }) => (
  <Layout title={`Þingskjal ${d.nr} á ${d.lthing}. þingi – ${d.type}${d.matter?.title ? `: ${headTitle(d.matter.title)}` : ""}`} canonical={`/thingskjol/${d.lthing}/${d.nr}`}
    desc={clip([`Þingskjal ${d.nr} á ${d.lthing}. þingi: ${d.type}.`, d.issued ? `Útbýtt ${fmtDate(d.issued)}.` : "", d.matter ? `${d.matter.nr}. mál${d.matter.title ? `, ${headTitle(d.matter.title)}` : ""}.` : "",
      d.votes.length ? `${count(d.votes.length, "atkvæðagreiðsla", "atkvæðagreiðslur")} um skjalið.` : "", "Tenglar á skjalið á vef Alþingis."].filter(Boolean).join(" "), 300)}
    crumbs={[["Þingskjöl", "/thingskjol"], [`${d.lthing}. þing`, `/thingskjol/${d.lthing}`], [`Þingskjal ${d.nr}`, `/thingskjol/${d.lthing}/${d.nr}`]]}>
    <header class="page-head">
      <p class="crumbs">Þingskjal {d.nr} á {d.lthing}. þingi <span class="tag">{d.type}</span></p>
      <h1>{d.matter?.title ?? `Þingskjal ${d.nr}`}</h1>
      <p class="lede">{d.issued ? `Útbýtt ${fmtDate(d.issued)}` : ""}{d.matter && <> · <a href={matterUrl(d.lthing, d.matter.cls, d.matter.nr)}>{d.matter.nr}. mál á {d.lthing}. þingi</a></>}</p>
    </header>
    <p class="notice notice-soft">Texti þingskjala er ekki enn í þessu safni. <a href={d.althingiUrl} rel="noopener">Á vef Alþingis →</a>{d.pdfUrl && <> · <a href={d.pdfUrl} rel="noopener">PDF</a></>}</p>
    {d.votes.length > 0 && (
      <section id="atkvaedi">
        <h2>Atkvæðagreiðslur um skjalið <span class="n">{d.votes.length}</span></h2>
        <div class="table-wrap"><table class="votes">
          <thead><tr><th>Tími</th><th>Um hvað</th><th class="num">Já</th><th class="num">Nei</th><th class="num">Hjá</th><th>Niðurstaða</th></tr></thead>
          <tbody>{d.votes.map((v) => <tr><td class="mut nowrap"><a href={v.althingiUrl} rel="noopener" title="Atkvæðagreiðslan á vef Alþingis">{v.at ? `${shortDate(v.at)} ${fmtTime(v.at)}` : `nr. ${v.id}`}</a></td><td>{v.kind}</td><td class="num">{v.yes ?? "–"}</td><td class="num">{v.no ?? "–"}</td><td class="num">{v.abstain ?? "–"}</td><td>{v.result ?? ""}</td></tr>)}</tbody>
        </table></div>
        <p class="hint">Atkvæði einstakra þingmanna bætast við síðar.</p>
      </section>
    )}
  </Layout>
);

const MatterRows = ({ ms, extra }: { ms: ListedMatter[]; extra?: (m: ListedMatter) => string }) => (
  <div class="klist">
    {ms.map((m) => (
      <a class="erow k-mal" href={matterUrl(m.lthing, m.cls, m.nr)}>
        <span class="erow-b"><span class="erow-t">{m.title}</span>
          <span class="erow-m">{m.nr}. mál á {m.lthing}. þingi{m.type ? ` · ${m.type}` : ""}{m.status ? ` · ${m.status}` : ""}{extra ? extra(m) : ""}</span></span>
      </a>
    ))}
  </div>
);

export const TopicPageView = ({ t }: { t: { id: number; name: string; parent: string | null; description: string | null; matters: ListedMatter[] } }) => {
  const laws = t.matters.filter((m) => /lög frá Alþingi/i.test(m.status ?? ""));
  return (
    <Layout title={`${t.name} – þingmál í efnisflokknum`} canonical={`/efni/${t.id}`} crumbs={[["Efnisflokkar", "/efni"], [t.name, `/efni/${t.id}`]]}
      desc={clip(`Þingmál á Alþingi í efnisflokknum ${t.name}${t.description ? ` (${t.description})` : ""}: ${t.matters.length} mál, nýjustu þing fyrst.`, 300)}>
      <header class="page-head">
        <p class="crumbs">Efnisflokkur{t.parent ? ` · ${t.parent}` : ""}</p>
        <h1>{t.name}</h1>
        {t.description && <p class="lede">{t.description}</p>}
        <p class="mut">{t.matters.length} mál{laws.length ? `, þar af ${laws.length} samþykkt sem lög` : ""}.</p>
      </header>
      {t.matters.length === 0 && <p class="empty">Engin mál í safninu í þessum flokki (enn).</p>}
      <MatterRows ms={t.matters} />
    </Layout>
  );
};

export const CommitteePageView = ({ c, today }: { c: { id: number; name: string; matters: CommitteeMatter[] }; today: string }) => {
  const open = c.matters.filter((m) => m.due && m.due >= today);
  const rest = c.matters.filter((m) => !(m.due && m.due >= today));
  const ex = (m: ListedMatter) => { const x = m as CommitteeMatter; return `${x.due ? ` · frestur ${fmtDate(x.due)}` : ""} · ${x.requests} beiðnir · ${x.submissions} erindi`; };
  return (
    <Layout title={`${headTitle(c.name)} – umsagnir og frestir`} canonical={`/nefndir/${c.id}`} crumbs={[["Nefndir", "/nefndir"], [headTitle(c.name), `/nefndir/${c.id}`]]}
      desc={`${headTitle(c.name)} Alþingis: umsagnafrestir, umsagnabeiðnir og erindi í ${count(c.matters.length, "máli", "málum")}.`}>
      <header class="page-head">
        <p class="crumbs">Fastanefnd</p>
        <h1>{c.name}</h1>
        <p class="mut">{c.matters.length} mál með umsagnabeiðnum eða erindum.</p>
      </header>
      <section>
        <h2>Opnir umsagnafrestir <span class="n">{open.length}</span></h2>
        {open.length === 0 && <p class="empty">Enginn umsagnafrestur er opinn í gögnunum sem eru komin inn.</p>}
        <MatterRows ms={open} extra={ex} />
      </section>
      {rest.length > 0 && <section><h2>Eldri mál <span class="n">{rest.length}</span></h2><MatterRows ms={rest} extra={ex} /></section>}
    </Layout>
  );
};

export const TranscriptView = ({ m, speeches }: { m: MatterPage; speeches: TranscriptSpeech[] }) => {
  let stage = "";
  return (
    <Layout title={`Umræðan um ${m.nr}. mál á ${m.lthing}. þingi${m.cls === "B" ? " (B-mál)" : ""} – ${headTitle(m.title)}`} canonical={`${matterUrl(m.lthing, m.cls, m.nr)}/umraeda`} ogType="article"
      desc={clip(`Öll umræðan á Alþingi í tímaröð á einni síðu: ${count(speeches.length, "ræða", "ræður")}. ${headTitle(m.title)}, ${m.nr}. mál á ${m.lthing}. þingi.`, 300)}
      crumbs={[["Þingmál", "/mal"], [`${m.lthing}. þing`, `/mal/${m.lthing}`], [headTitle(m.title), matterUrl(m.lthing, m.cls, m.nr)], ["Umræðan", `${matterUrl(m.lthing, m.cls, m.nr)}/umraeda`]]}>
      <article class="speech transcript">
        <header class="page-head">
          <p class="crumbs"><a href={matterUrl(m.lthing, m.cls, m.nr)}>{m.nr}. mál á {m.lthing}. þingi</a></p>
          <h1>{m.title}</h1>
          <p class="lede">Öll umræðan í tímaröð: {speeches.length} ræður{m.speechCount > speeches.length ? ` af ${m.speechCount}` : ""}. Prentvænt; framíköll eru ekki með.</p>
        </header>
        {speeches.map((s) => {
          const st = debateLabel(s.debate) ?? "Aðrar ræður";
          const head = st !== stage ? (stage = st, <h2>{st}</h2>) : null;
          return (
            <>
              {head}
              <section class="tr-sp" id={s.id}>
                <h3><a href={speechUrl(s.id)}>{s.memberName}</a>{s.party ? <> ({partyHref(s.party) ? <a href={partyHref(s.party)}>{s.party}</a> : s.party})</> : ""} <span class="mut">· {s.type} · {fmtDateTime(s.started)}</span></h3>
                <div class="prose">{s.paragraphs.map((p) => <p>{p}</p>)}</div>
              </section>
            </>
          );
        })}
      </article>
    </Layout>
  );
};

/** "hvað er andsvar", "hvað þýðir nál." -> the glossary entry, if one matches */
export function glossaryHit(q: string): [string, string, string] | null {
  const m = q.trim().toLocaleLowerCase("is").match(/^(?:hvað|hvaða)\s+(?:er|eru|þýðir|þýða|merkir|merkja|táknar)\s+(?:að\s+)?(?:„|")?(.+?)(?:“|")?\??$/);
  if (!m) return null;
  const w = m[1]!.replace(/[?.]+$/, "");
  return GLOSSARY.find(([is]) => is.toLocaleLowerCase("is").split(/[ ,()/]+/).some((x) => x && x.replace(/\.$/, "") === w.replace(/\.$/, "")) || is.toLocaleLowerCase("is").startsWith(w)) ?? null;
}

/** One-paragraph glossary of the terms every result page uses (persona P10: a teacher and voter). */
export const GLOSSARY: [string, string, string][] = [
  ["ræða", "speech", "Ræða þingmanns eða ráðherra í umræðu um mál."],
  ["andsvar", "reply", "Stutt svar (allt að 2 mín.) við ræðu annars þingmanns, strax á eftir henni; ræðumaður má svara aftur."],
  ["flutningsræða", "opening speech", "Fyrsta ræða um mál, flutt af þeim sem leggur það fram (ráðherra eða flutningsmanni)."],
  ["um fundarstjórn forseta", "point of order", "Athugasemd við stjórn fundarins, ekki um efni málsins."],
  ["1., 2. og 3. umræða", "first/second/third reading", "Frumvarp er rætt þrisvar: 1. umræða um meginefni, síðan fer það til nefndar; 2. umræða um nefndarálit og breytingartillögur; 3. umræða og lokaatkvæðagreiðsla."],
  ["þingmál (mál)", "matter / item of business", "Allt sem þingið fjallar um: frumvörp, tillögur, fyrirspurnir. A-mál eru þingmál; B-mál eru dagskrárliðir eins og störf þingsins."],
  ["frv. (frumvarp)", "bill", "Tillaga að nýjum lögum eða lagabreytingu."],
  ["þáltill. (þingsályktunartillaga)", "parliamentary resolution (draft)", "Tillaga um ályktun Alþingis, ekki lög."],
  ["þskj. (þingskjal)", "parliamentary document", "Hvert skjal í máli fær númer: frumvarp, nefndarálit, breytingartillaga, svar."],
  ["nál. (nefndarálit)", "committee report", "Álit nefndar á máli eftir umfjöllun; meiri- og minnihluti skila oft hvor sínu."],
  ["brtt. (breytingartillaga)", "amendment", "Tillaga um breytingu á frumvarpi eða tillögu."],
  ["fsp. (fyrirspurn)", "parliamentary question", "Spurning þingmanns til ráðherra, svarað munnlega í þingsal eða skriflega."],
  ["umsögn / erindi", "submission", "Álit sem nefnd berst frá stofnunum, félögum og almenningi um mál."],
  ["varamaður", "substitute member", "Tekur sæti þingmanns sem er í leyfi („með varamann“)."],
];

// ---------------------------------------------------------------- directory index pages (/thingmenn, /flokkar, /mal, …)

/** label + count rows linking one level down (sessions, years, groups) */
const LinkBars = ({ rows }: { rows: { href: string; label: Child; value: string }[] }) => (
  <ol class="bars">{rows.map((r) => <li><a href={r.href}><span class="bar-l">{r.label}</span><span class="bar-v">{r.value}</span></a></li>)}</ol>
);
const IndexHead = ({ crumbs, title, lede }: { crumbs?: Child; title: string; lede?: Child }) => (
  <header class="page-head">{crumbs && <p class="crumbs">{crumbs}</p>}<h1>{title}</h1>{lede && <p class="lede">{lede}</p>}</header>
);
const sessionLabel = (s: SessionRow) => <>{s.lthing}. þing <span class="mut">· {s.period}</span></>;

export const PartiesIndexView = ({ rows, lthing }: { rows: PartyRow[]; lthing: number }) => {
  const now = rows.filter((r) => r.seats > 0), before = rows.filter((r) => r.seats === 0 && r.members > 0);
  const row = (r: PartyRow) => (
    <a class="erow" href={`/flokkar/${r.id}`}><PartyMark name={r.name} />
      <span class="erow-b"><span class="erow-t">{r.name}</span>
        <span class="erow-m">{r.first && r.last ? (r.first === r.last ? `${r.last}. þing` : `${r.first}.–${r.last}. þing`) : "engin þingseta skráð"} · {n(r.members)} þingmenn · {n(r.speeches)} ræður</span></span>
      {r.seats > 0 && <span class="erow-s">{r.seats} sæti</span>}</a>
  );
  return (
    <Layout title="Stjórnmálaflokkar á Alþingi" canonical="/flokkar" desc={`Þingflokkar á ${lthing}. þingi og fyrri flokkar á Alþingi, með fjölda þingsæta, þingmanna og ræðna.`}>
      <IndexHead title="Flokkar" lede={<>Þingflokkar í safninu. Sæti eru talin í lok {lthing}. þings; ræður teljast til flokksins sem þingmaðurinn sat fyrir á ræðudegi.</>} />
      <section><h2>Á {lthing}. þingi <span class="n">{now.length}</span></h2><div class="klist">{now.map(row)}</div></section>
      {before.length > 0 && <section><h2>Fyrri flokkar <span class="n">{before.length}</span></h2><div class="klist">{before.map(row)}</div></section>}
    </Layout>
  );
};

export const MembersIndexView = ({ rows, lthing }: { rows: MemberRow[]; lthing: number }) => {
  const now = rows.filter((r) => r.sitting), before = rows.filter((r) => !r.sitting);
  const groups = [...new Set(now.map((r) => r.party ?? "utan þingflokka"))]
    .map((p) => ({ p, ms: now.filter((r) => (r.party ?? "utan þingflokka") === p) })).sort((a, b) => b.ms.length - a.ms.length || a.p.localeCompare(b.p, "is"));
  const span = (r: MemberRow) => (r.first === r.last ? `${r.last}. þing` : `${r.first}.–${r.last}. þing`);
  return (
    <Layout title="Þingmenn á Alþingi" canonical="/thingmenn" wide desc={`Þingmenn á ${lthing}. þingi eftir flokkum og fyrri þingmenn og varaþingmenn, með kjördæmi, þingsetu og ræðum.`}>
      <IndexHead title="Þingmenn" lede={<>{now.length} sitja í lok {lthing}. þings. Alls {n(rows.length)} þingmenn og varaþingmenn með þingsetu í safninu.</>} />
      <div class="cols">
        {groups.map((g) => (
          <section><h2><Party name={g.p} /> <span class="n">{g.ms.length}</span></h2>
            <div class="klist">{g.ms.map((m) => (
              <a class="erow" href={`/thingmenn/${m.id}`}><Avatar name={m.name} party={m.party} />
                <span class="erow-b"><span class="erow-t">{m.name}</span><span class="erow-m">{m.constituency ?? span(m)}</span></span></a>
            ))}</div></section>
        ))}
      </div>
      <section><h2>Fyrri þingmenn og varaþingmenn <span class="n">{n(before.length)}</span></h2>
        <div class="klist">{before.map((m) => (
          <a class="erow" href={`/thingmenn/${m.id}`}><Avatar name={m.name} party={m.party} />
            <span class="erow-b"><span class="erow-t">{m.name}</span><span class="erow-m">{[m.party, span(m)].filter(Boolean).join(" · ")}</span></span></a>
        ))}</div></section>
    </Layout>
  );
};

export const SessionsIndexView = ({ kind, rows }: { kind: "mal" | "thingskjol"; rows: SessionRow[] }) => {
  const t = kind === "mal" ? { title: "Þingmál", unit: "mál", lede: "Öll þingmál eftir löggjafarþingum, nýjast fyrst." } : { title: "Þingskjöl", unit: "skjöl", lede: "Öll þingskjöl eftir löggjafarþingum, nýjast fyrst." };
  return (
    <Layout title={`${t.title} á Alþingi eftir þingum`} canonical={`/${kind}`} desc={t.lede}>
      <IndexHead title={t.title} lede={t.lede} />
      <LinkBars rows={rows.map((s) => ({ href: `/${kind}/${s.lthing}`, label: sessionLabel(s), value: `${n(s.n)} ${t.unit}` }))} />
    </Layout>
  );
};

export const SessionMattersView = ({ s, matters }: { s: SessionRow; matters: ListedMatter[] }) => {
  const a = matters.filter((m) => m.cls === "A"), b = matters.filter((m) => m.cls === "B");
  return (
    <Layout title={`Þingmál á ${s.lthing}. þingi (${s.period})`} canonical={`/mal/${s.lthing}`} crumbs={[["Þingmál", "/mal"], [`${s.lthing}. þing`, `/mal/${s.lthing}`]]}
      desc={`Öll þingmál á ${s.lthing}. löggjafarþingi (${s.period}): ${n(a.length)} A-mál (svo sem frumvörp, tillögur og fyrirspurnir) og ${n(b.length)} B-mál, með stöðu hvers máls.`}>
      <IndexHead crumbs={<><a href="/mal">Þingmál</a> · {s.period}</>} title={`${s.lthing}. þing`} lede={<>{n(a.length)} A-mál og {n(b.length)} B-mál. <a href={`/thingskjol/${s.lthing}`}>Þingskjöl þingsins</a></>} />
      {matters.length === 0 && <p class="empty">Engin mál skráð á þessu þingi í safninu.</p>}
      {a.length > 0 && <section><h2>A-mál <span class="n">{n(a.length)}</span></h2><MatterRows ms={a} /></section>}
      {b.length > 0 && <section><h2>B-mál <span class="n">{n(b.length)}</span></h2><p class="hint">Óundirbúnar fyrirspurnir, sérstakar umræður, störf þingsins og annað sem ekki er lagt fram sem þingskjal.</p><MatterRows ms={b} /></section>}
    </Layout>
  );
};

export const SessionDocsView = ({ s, docs }: { s: SessionRow; docs: DocRow[] }) => (
  <Layout title={`Þingskjöl á ${s.lthing}. þingi (${s.period})`} canonical={`/thingskjol/${s.lthing}`} crumbs={[["Þingskjöl", "/thingskjol"], [`${s.lthing}. þing`, `/thingskjol/${s.lthing}`]]}
    desc={`${count(docs.length, "þingskjal", "þingskjöl")} á ${s.lthing}. löggjafarþingi (${s.period}): númer, tegund, mál og útbýtingardagur.`}>
    <IndexHead crumbs={<><a href="/thingskjol">Þingskjöl</a> · {s.period}</>} title={`${s.lthing}. þing`} lede={<>{n(docs.length)} þingskjöl. <a href={`/mal/${s.lthing}`}>Þingmál þingsins</a></>} />
    {docs.length === 0 && <p class="empty">Engin þingskjöl skráð á þessu þingi í safninu.</p>}
    {docs.length > 0 && (
      <div class="table-wrap"><table>
        <thead><tr><th class="num">Nr.</th><th>Tegund</th><th>Mál</th><th>Útbýtt</th></tr></thead>
        <tbody>{docs.map((d) => (
          <tr><td class="num"><a href={`/thingskjol/${s.lthing}/${d.nr}`}>{d.nr}</a></td><td>{d.type}</td>
            <td>{d.cls && d.matterNr !== null ? <a href={matterUrl(s.lthing, d.cls, d.matterNr)}>{d.matterTitle ?? `${d.matterNr}. mál`}</a> : <span class="mut">{d.title ?? ""}</span>}</td>
            <td class="mut nowrap">{d.issued ? shortDate(d.issued) : ""}</td></tr>
        ))}</tbody>
      </table></div>
    )}
  </Layout>
);

export const LawYearsView = ({ rows }: { rows: { year: number; n: number }[] }) => (
  <Layout title="Gildandi lög eftir árum" canonical="/log" desc="Gildandi lög í lagasafni Alþingis eftir ári, með þingmálum og lögum sem hafa breytt þeim.">
    <IndexHead title="Lög" lede={<>Gildandi lög í lagasafni Alþingis, eftir ári laganna. Alls {n(rows.reduce((a, r) => a + r.n, 0))} lög.</>} />
    {rows.length === 0 && <p class="empty">Lagasafnið hefur ekki verið sótt enn.</p>}
    <LinkBars rows={rows.map((r) => ({ href: `/log/${r.year}`, label: String(r.year), value: `${r.n} lög` }))} />
  </Layout>
);

export const LawsOfYearView = ({ year, rows }: { year: number; rows: LawRow[] }) => (
  <Layout title={`Gildandi lög frá ${year}`} canonical={`/log/${year}`} crumbs={[["Lög", "/log"], [`Lög frá ${year}`, `/log/${year}`]]} desc={`Lög frá árinu ${year} í gildandi lagasafni Alþingis, alls ${rows.length}, með þingmálum og lögum sem hafa breytt þeim.`}>
    <IndexHead crumbs={<a href="/log">Lög</a>} title={`Lög frá ${year}`} lede={`${rows.length} lög í gildandi lagasafni.`} />
    <div class="klist">{rows.map((l) => (
      <a class="erow k-log" href={`/log/${l.year}/${l.nr}`}>
        <span class="erow-b"><span class="erow-t">{l.title ?? `Lög nr. ${l.nr}/${l.year}`}</span><span class="erow-m">nr. {l.nr}/{l.year}{l.chapter ? ` · ${l.chapter}` : ""}</span></span></a>
    ))}</div>
  </Layout>
);

export const CommitteesIndexView = ({ rows }: { rows: { id: number; name: string; first_lthing: number | null; matters: number }[] }) => {
  const active = rows.filter((r) => r.matters > 0), rest = rows.filter((r) => r.matters === 0);
  const row = (r: (typeof rows)[number]) => (
    <a class="erow k-nefndir" href={`/nefndir/${r.id}`}>
      <span class="erow-b"><span class="erow-t">{r.name}</span><span class="erow-m">{[r.first_lthing ? `frá ${r.first_lthing}. þingi` : null, r.matters ? `${n(r.matters)} mál með umsagnabeiðnum` : null].filter(Boolean).join(" · ")}</span></span></a>
  );
  return (
    <Layout title="Nefndir Alþingis" canonical="/nefndir" desc="Nefndir Alþingis með umsagnabeiðnum, umsagnafrestum og erindum sem hafa borist um hvert mál.">
      <IndexHead title="Nefndir" lede="Fastanefndir og aðrar nefndir, með umsagnabeiðnum og frestum hvers máls." />
      <div class="klist">{active.map(row)}</div>
      {rest.length > 0 && <details class="more-d"><summary>Aðrar nefndir án umsagnabeiðna í safninu ({rest.length})</summary><div class="klist">{rest.map(row)}</div></details>}
    </Layout>
  );
};

export const TopicsIndexView = ({ rows }: { rows: { id: number; name: string; parent: string | null; matters: number }[] }) => {
  const groups = [...new Set(rows.map((r) => r.parent ?? "Annað"))];
  return (
    <Layout title="Efnisflokkar þingmála" canonical="/efni" desc="Þingmál á Alþingi eftir efnisflokkum, svo sem heilbrigðismálum og ferðaþjónustu, með fjölda mála í hverjum flokki.">
      <IndexHead title="Efnisflokkar" lede="Efnisflokkun Alþingis á þingmálum." />
      <div class="cols">{groups.map((g) => (
        <section><h2>{g}</h2>
          <LinkBars rows={rows.filter((r) => (r.parent ?? "Annað") === g).map((r) => ({ href: `/efni/${r.id}`, label: r.name, value: `${n(r.matters)} mál` }))} /></section>
      ))}</div>
    </Layout>
  );
};

export const DayYearsView = ({ rows }: { rows: { year: number; days: number; speeches: number }[] }) => (
  <Layout title="Þingdagar á Alþingi eftir árum" canonical="/dagar" desc="Dagar sem ræður voru fluttar á Alþingi, eftir árum, með fjölda þingdaga og ræðna.">
    <IndexHead title="Þingdagar" lede="Dagar með ræðum í safninu, eftir árum." />
    <LinkBars rows={rows.map((r) => ({ href: `/dagar/${r.year}`, label: String(r.year), value: `${r.days} dagar · ${n(r.speeches)} ræður` }))} />
  </Layout>
);

export const DaysOfYearView = ({ year, rows }: { year: number; rows: { date: string; speeches: number; lthing: number }[] }) => {
  const months = [...new Set(rows.map((r) => Number(r.date.slice(5, 7))))];
  return (
    <Layout title={`Þingdagar á Alþingi ${year}`} canonical={`/dagar/${year}`} crumbs={[["Þingdagar", "/dagar"], [String(year), `/dagar/${year}`]]} desc={`${count(rows.length, "dagur", "dagar")} með ræðum á Alþingi árið ${year}, eftir mánuðum, með fjölda ræðna hvern dag.`}>
      <IndexHead crumbs={<a href="/dagar">Þingdagar</a>} title={`Þingdagar ${year}`} lede={`${rows.length} dagar með ræðum.`} />
      {rows.length === 0 && <p class="empty">Engir þingdagar í safninu þetta ár.</p>}
      {months.map((m) => (
        <section><h2>{MONTHS[m - 1]![0]!.toUpperCase() + MONTHS[m - 1]!.slice(1)}</h2>
          <LinkBars rows={rows.filter((r) => Number(r.date.slice(5, 7)) === m).map((r) => ({ href: `/dagar/${r.date}`, label: fmtDate(r.date), value: `${n(r.speeches)} ræður` }))} /></section>
      ))}
    </Layout>
  );
};

export const LatestSpeechesView = ({ rows }: { rows: Awaited<ReturnType<typeof import("./indexes.ts").latestSpeeches>> }) => (
  <Layout title="Nýjustu ræður á Alþingi" canonical="/raedur" desc="Nýjustu ræðurnar á Alþingi: hver talaði, hvenær og um hvaða mál.">
    <IndexHead title="Ræður" lede={<>Nýjustu ræðurnar í safninu. Eldri ræður: <a href="/dagar">eftir þingdögum</a>, <a href="/mal">eftir málum</a> eða <a href="/leit">leit</a>.</>} />
    <ol class="srows">{rows.map((r) => (
      <li><a class="srow srow-3" href={speechUrl(r.id)}>
        <time class="srow-t">{shortDate(r.started)} <b>{fmtTime(r.started)}</b></time>
        <span class="srow-w"><b>{r.member_name}</b> <span class="mut">· {r.title ?? "Án máls"}</span></span>
        <span class="srow-k">{r.type}</span></a></li>
    ))}</ol>
  </Layout>
);
