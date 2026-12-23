// Head metadata: text helpers for titles and descriptions, and JSON-LD builders. Everything here states facts that are
// also on the page; no licence is claimed for Alþingi's data (docs/AGENTS.md §4).
export const SITE = process.env.SITE_URL ?? "https://althingi.solberg.is";

/** [name, path] from the top directory down to the page itself; the front page is added by breadcrumbs(). */
export type Crumb = [name: string, path: string];

/** Icelandic number agreement: 1, 21, 31 … take the singular, 11 does not. */
export const count = (x: number, one: string, many: string): string =>
  `${x.toLocaleString("is-IS")} ${x % 10 === 1 && x % 100 !== 11 ? one : many}`;

/** Alþingi's list titles start in lower case and use `--` for a dash; a title that stands alone does neither. */
export const headTitle = (t: string): string => {
  const s = t.trim().replace(/--/g, "–");
  return s.charAt(0).toLocaleUpperCase("is") + s.slice(1);
};

/** Cut at a word boundary, with an ellipsis when something was cut. */
export function clip(text: string, max = 200): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).replace(/[\s,.;:–-]+$/, "")} …`;
}

/** The speaker's own words without the opening address ("Virðulegi forseti."), which nearly every speech shares. */
export function speechDescription(paragraphs: string[], max = 200): string {
  const t = paragraphs.slice(0, 4).join(" ").replace(/\s+/g, " ").trim();
  return clip(t.replace(/^(?:(?:virðuleg(?:i|ur)|hæstvirt(?:i|ur)|hæstv\.|herra|frú)\s+)*(?:þing)?forseti\s*[.,!]\s*(?=\S)/iu, ""), max);
}

export const breadcrumbs = (crumbs: Crumb[]) => ({
  "@context": "https://schema.org", "@type": "BreadcrumbList",
  itemListElement: ([["Forsíða", "/"], ...crumbs] as Crumb[]).map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: `${SITE}${path}` })),
});
