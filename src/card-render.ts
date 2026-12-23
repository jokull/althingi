// Draws one share card (1200x630 PNG). Runs in its own process (started by cards.ts), so a slow or crashing render never
// touches the web server. Input is a plain CardJob; everything it says has been decided by the caller.
import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import type { CardJob } from "./cards.ts";

const font = (weight: 400 | 600 | 700, file: string) => ({ name: "Source Sans 3", weight, style: "normal" as const, data: readFileSync(new URL(`../assets/fonts/${file}`, import.meta.url)) });
const fonts = [font(400, "SourceSans3-Regular.ttf"), font(600, "SourceSans3-Semibold.ttf"), font(700, "SourceSans3-Bold.ttf")];

const BG = "#f6f5f1", INK = "#1b1a17", MUTED = "#64615a", LINK = "#1d4f91";
type Photo = NonNullable<CardJob["photo"]>;
type Style = Record<string, string | number>;
type Node = { type: string; props: Record<string, unknown> };
/** satori wants React-shaped objects, and display:flex on every box with more than one child */
const h = (type: string, style: Style, ...children: (Node | string | null)[]): Node =>
  ({ type, props: { style: { display: "flex", ...style }, children: children.length === 1 ? children[0] : children.filter((c) => c !== null) } });
const text = (t: string, size: number, s: Style = {}) => h("div", { fontSize: size, ...s }, t);
/** headline style: tight, balanced over its lines */
const BIG = (size: number): Style => ({ display: "block", fontWeight: 700, letterSpacing: size * -0.022, lineHeight: 1.08, textWrap: "balance" });

/** The largest size, going down from `max`, at which the text fits the box (measured by laying it out). */
async function fit(t: string, width: number, height: number, max: number, min: number, style: (size: number) => Style): Promise<number> {
  for (let size = max; size > min; size -= 4) {
    const svg = await satori(h("div", { width }, text(t, size, { ...style(size), width })) as never, { width, fonts });
    if (Number(/height="([\d.]+)"/.exec(svg)?.[1]) <= height && widest(t, size) <= width) return size;
  }
  return min;
}
/** Rough width of the longest word: a long compound must not run past the column. */
const widest = (t: string, size: number) => Math.max(...t.split(/\s+/).map((w) => w.length)) * size * 0.52;
const line = async (t: string, width: number, max: number, min: number, weight = 400) =>
  text(t, await fit(t, width, max * 1.3, max, min, () => ({ display: "block", fontWeight: weight, lineHeight: 1.2 })), { display: "block", fontWeight: weight, lineHeight: 1.2, width, lineClamp: 1 });

const oklab = (hex: string): number[] => {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt) as [number, number, number];
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
/** CSS color-mix(in oklab, a pct, b), as the mocks use it */
export function mix(a: string, pct: number, b: string): string {
  const [x, y] = [oklab(a), oklab(b)];
  const [L, A, B] = x.map((v, i) => v * pct + y[i]! * (1 - pct)) as [number, number, number];
  const [l, m, s] = [L + 0.3963377774 * A + 0.2158037573 * B, L - 0.1055613458 * A - 0.0638541728 * B, L - 0.0894841775 * A - 1.291485548 * B].map((v) => v ** 3) as [number, number, number];
  return `#${[4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))).toString(16).padStart(2, "0")).join("")}`;
}

const site = (at: Style) => h("div", { position: "absolute", alignItems: "center", ...at },
  { type: "svg", props: { width: 36, height: 18, viewBox: "0 0 36 18", children: { type: "path", props: { d: "M0 18a18 18 0 0 1 36 0H25.5a7.5 7.5 0 0 0-15 0z", fill: LINK } } } },
  text("althingi.solberg.is", 28, { fontWeight: 600, color: LINK, marginLeft: 14 }));

const facts = (job: CardJob) => job.facts.map(([k, v]) => h("div", { flexDirection: "column", marginRight: 72 },
  text(k, 28, { color: MUTED }), text(v, 48, { fontWeight: 700, lineHeight: 1.15 })));

/** The portrait in a w×h box: covered, then moved to the crop position. Also used for the contact sheets, so what is checked is what is shown. */
const portrait = (p: Photo, w: number, ht: number, at: Style) => {
  const scale = Math.max(w / p.w, ht / p.h) * p.crop.zoom;
  const [pw, ph] = [p.w * scale, p.h * scale];
  return h("div", { position: "relative", width: w, height: ht, overflow: "hidden", ...at },
    { type: "img", props: { src: `data:image/jpeg;base64,${readFileSync(p.path).toString("base64")}`, width: pw, height: ph, style: { position: "absolute", width: pw, height: ph, left: (w - pw) * p.crop.x, top: (ht - ph) * p.crop.y } } });
};

/** .mocks/og-speech-photo.html: text left, portrait in the right 400 px. Cropped and scaled only, never recoloured. */
async function photoCard(job: CardJob, p: Photo): Promise<Node> {
  const W = 680;
  const speech = !job.facts.length;
  const lower = speech ? [await line(job.name, W, 40, 24, 700), await line(job.party, W, 28, 20)] : [h("div", {}, ...facts(job))];
  if (speech) (lower[1]!.props.style as Style).color = MUTED;
  const kicker = await line(job.kicker, W, speech ? 30 : 34, 20);
  (kicker.props.style as Style).color = MUTED;
  const size = await fit(job.title, W, speech ? 290 : 250, speech ? 68 : 84, 32, BIG);
  const title = text(job.title, size, { ...BIG(size), width: W, lineClamp: speech ? 6 : 3, ...(speech ? { marginTop: 22 } : { marginBottom: 14 }) });
  return h("div", { width: 1200, height: 630, background: BG, color: INK, fontFamily: "Source Sans 3", position: "relative" },
    h("div", { position: "absolute", left: 0, top: 0, width: 20, height: 630, background: job.colour }, ""),
    h("div", { position: "absolute", left: 72, top: speech ? 66 : 64, width: W, flexDirection: "column" }, ...(speech ? [kicker, title] : [title, kicker])),
    h("div", { position: "absolute", left: 72, bottom: 124, width: W, flexDirection: "column" }, ...lower),
    site({ left: 72, bottom: 46 }),
    h("div", { position: "absolute", right: 448, bottom: 50, width: 390, justifyContent: "flex-end", textAlign: "right", fontSize: 17, lineHeight: 1.25, color: MUTED }, (job.credit ?? "").replace(/CC BY .+$/, (l) => l.replace(/ /g, "\u00a0"))),
    portrait(p, 400, 630, { position: "absolute", right: 0, top: 0 }));
}

const avatar = (job: CardJob, d: number, size: number, ring: number) => h("div", {
  width: d, height: d, borderRadius: d, alignItems: "center", justifyContent: "center", flexShrink: 0, fontWeight: 700, fontSize: size,
  background: mix(job.colour, 0.13, "#fffefb"), color: mix(job.colour, 0.72, INK), border: `${ring}px solid ${job.colour}` }, job.initials);

/** .mocks/og-speech-a.html and og-member.html: the same frame with initials in the party colour. */
async function initialsCard(job: CardJob): Promise<Node> {
  const W = 1056;
  const frame = (...body: Node[]) => h("div", { width: 1200, height: 630, background: BG, color: INK, fontFamily: "Source Sans 3", position: "relative" },
    h("div", { position: "absolute", left: 0, top: 0, width: 20, height: 630, background: job.colour }, ""), ...body, site({ right: 72, bottom: 56 }));
  if (job.facts.length) {
    const size = await fit(job.title, W - 224, 200, 88, 40, BIG);
    const sub = await line(job.kicker, W - 224, 36, 22);
    Object.assign(sub.props.style as Style, { color: MUTED, marginTop: 12 });
    return frame(
      h("div", { position: "absolute", left: 72, top: 64, alignItems: "center" }, avatar(job, 180, 62, 5),
        h("div", { flexDirection: "column", marginLeft: 44 }, text(job.title, size, { ...BIG(size), width: W - 224 }), sub)),
      h("div", { position: "absolute", left: 72, bottom: 56 }, ...facts(job)));
  }
  const kicker = await line(job.kicker, W, 30, 20);
  (kicker.props.style as Style).color = MUTED;
  const size = await fit(job.title, W, 315, 84, 36, BIG);
  const party = await line(job.party, 620, 28, 20);
  (party.props.style as Style).color = MUTED;
  return frame(
    h("div", { position: "absolute", left: 72, top: 66, width: W, flexDirection: "column" }, kicker, text(job.title, size, { ...BIG(size), width: W, marginTop: 22, lineClamp: 6 })),
    h("div", { position: "absolute", left: 72, bottom: 56, alignItems: "center" }, avatar(job, 96, 34, 3),
      h("div", { flexDirection: "column", marginLeft: 26 }, await line(job.name, 620, 40, 24, 700), ...(job.party ? [party] : []))));
}

export async function drawCard(job: CardJob): Promise<Buffer> {
  return png(job.photo ? await photoCard(job, job.photo) : await initialsCard(job), 1200, 630);
}

/**
 * Lossless PNG without alpha, choosing the best row filter. resvg's own encoder makes portrait cards about a quarter
 * larger, 640 kB and more, and some chat apps skip large preview images.
 */
export function encodePng(rgba: Uint8Array, w: number, ht: number): Buffer {
  const row = w * 3, raw = Buffer.allocUnsafe((row + 1) * ht);
  let prev = new Uint8Array(row), cur = new Uint8Array(row);
  const tries = [1, 2, 3, 4].map(() => new Uint8Array(row));
  for (let y = 0, o = 0; y < ht; y++, o += row + 1) {
    for (let x = 0, i = y * w * 4, j = 0; x < w; x++, i += 4) { cur[j++] = rgba[i]!; cur[j++] = rgba[i + 1]!; cur[j++] = rgba[i + 2]!; }
    const sums = [0, 0, 0, 0];
    for (let j = 0; j < row; j++) {
      const v = cur[j]!, a = j > 2 ? cur[j - 3]! : 0, b = prev[j]!, c = j > 2 ? prev[j - 3]! : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const guess = [a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c];
      for (let f = 0; f < 4; f++) { const d = (v - guess[f]!) & 255; tries[f]![j] = d; sums[f]! += d < 128 ? d : 256 - d; }
    }
    const best = sums.indexOf(Math.min(...sums));
    raw[o] = best + 1;
    raw.set(tries[best]!, o + 1);
    [prev, cur] = [cur, prev];
  }
  const chunk = (type: string, data: Uint8Array) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, "latin1"); b.set(data, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(ht, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 7 })), chunk("IEND", new Uint8Array())]);
}

const png = async (node: Node, width: number, height: number) =>
  encodePng(new Resvg(await satori(node as never, { width, height, fonts }), { font: { loadSystemFonts: false } }).render().pixels, width, height);

/** Portraits as the cards crop them, six to a row, for looking a batch over (scripts/photos.ts --preview). */
export const contactSheet = (items: { label: string; photo: Photo }[]): Promise<Buffer> =>
  png(h("div", { width: 1320, flexWrap: "wrap", background: "#fff", fontFamily: "Source Sans 3" },
    ...items.map((x) => h("div", { flexDirection: "column", width: 220, height: 370, padding: 10 }, portrait(x.photo, 200, 315, {}), text(x.label, 15)))), 1320, Math.ceil(items.length / 6) * 370);

if (import.meta.main) {
  process.on("message", async ({ id, job }: { id: number; job: CardJob }) => {
    try { process.send!({ id, png: await drawCard(job) }); } catch (e) { process.send!({ id, error: (e as Error).message }); }
  });
  process.on("disconnect", () => process.exit(0));
}
