// Posting lists and ranking, pure (no database): docs/PERFORMANCE.md §7.
// rankSegment reproduces Postgres' ts_rank_cd(…, 1) from positions alone; test/postings.test.ts holds it to that.

/** weights of src/search.ts: whole-word lemmas are A, compound constituents D */
const W_A = 1.0, W_D = 0.3;

// ---------------------------------------------------------------- encoding

/** Growable byte buffer for one lemma: varint(doc gap) varint(count) then count × varint(position gap << 1 | isPart). */
class Bytes {
  buf = new Uint8Array(16);
  n = 0;
  last = -1;
  varint(v: number) {
    if (this.n + 5 > this.buf.length) { const b = new Uint8Array(this.buf.length * 2); b.set(this.buf); this.buf = b; }
    while (v >= 128) { this.buf[this.n++] = (v & 127) | 128; v >>>= 7; }
    this.buf[this.n++] = v;
  }
}

export class PostingsBuilder {
  private m = new Map<string, Bytes>();
  /** Docs must arrive in ascending order. Returns the vector's position count (the length ts_rank_cd normalises by). */
  add(doc: number, vector: string): number {
    let total = 0;
    parseTsVector(vector, (lemma, positions) => {
      let b = this.m.get(lemma);
      if (!b) this.m.set(lemma, (b = new Bytes()));
      b.varint(doc - b.last); b.last = doc;
      b.varint(positions.length);
      let prev = 0;
      for (const p of positions) { b.varint(((p >> 1) - prev) << 1 | (p & 1)); prev = p >> 1; }
      total += positions.length;
    });
    return total;
  }
  *entries(): Generator<[string, Uint8Array]> { for (const [k, b] of this.m) yield [k, b.buf.slice(0, b.n)]; }
  get size() { return this.m.size; }
}

/** `'lemma':1A,4 'it''s':2` → callback per lexeme with positions as (pos << 1 | isPart). Weight A = whole word, else part. */
export function parseTsVector(s: string, f: (lemma: string, positions: number[]) => void): void {
  let i = 0;
  const n = s.length;
  while (i < n) {
    if (s[i] !== "'") { i++; continue; }
    let j = ++i, esc = false;
    for (;; j++) {
      const c = s.charCodeAt(j);
      if (c === 92 /* \ */) { esc = true; j++; } else if (c === 39) { if (s.charCodeAt(j + 1) === 39) { esc = true; j++; } else break; }
      if (j >= n) throw new Error("bad tsvector");
    }
    const lemma = esc ? s.slice(i, j).replace(/''|\\(.)/g, (m, c) => (m === "''" ? "'" : c)) : s.slice(i, j);
    i = j + 1;
    const pos: number[] = [];
    if (s[i] === ":") {
      do {
        i++;
        let v = 0, c = s.charCodeAt(i);
        while (c >= 48 && c <= 57) { v = v * 10 + c - 48; c = s.charCodeAt(++i); }
        const whole = c === 65 /* A */;
        if (c >= 65 && c <= 68) i++;
        pos.push((v << 1) | (whole ? 0 : 1));
      } while (s[i] === ",");
    }
    f(lemma, pos);
  }
}

// ---------------------------------------------------------------- segments

/** Speech facts of one session, one array per column, in ordinal order. Strings that repeat are dictionary-coded. */
export interface SegmentMeta {
  id: string[]; started: string[]; member: (number | null)[]; party: (number | null)[];
  cls: (string | null)[]; nr: (number | null)[];
  dict: string[]; type: number[]; debate: number[]; office: number[]; capacity: number[]; // index into dict, -1 = null
}

export interface Segment {
  lthing: number; rev: number; nPar: number; nSpeech: number;
  parSpeech: Int32Array; parSeq: Int32Array;
  /** static score / ln(positions + 1) of the word vector, and of the sequence vector (phrase-only queries) */
  parFactor: Float32Array; parSeqFactor: Float32Array;
  meta: SegmentMeta;
}

export function encodePar(speech: number[], seq: number[], factor: number[], seqFactor: number[]): Uint8Array {
  const n = speech.length, b = new ArrayBuffer(n * 16);
  new Int32Array(b, 0, n).set(speech); new Int32Array(b, n * 4, n).set(seq); new Float32Array(b, n * 8, n).set(factor); new Float32Array(b, n * 12, n).set(seqFactor);
  return new Uint8Array(b);
}
export function decodeSegment(r: { lthing: number; rev: number; n_par: number; par: Uint8Array; meta: string }): Segment {
  const b = new Uint8Array(r.par).buffer, n = r.n_par; // copy: aligned, and independent of the driver's buffer
  if (b.byteLength !== n * 16) throw new Error(`search_segment ${r.lthing}: ${b.byteLength} bytes for ${n} paragraphs`);
  const meta = JSON.parse(r.meta) as SegmentMeta;
  return { lthing: r.lthing, rev: r.rev, nPar: n, nSpeech: meta.id.length, meta,
    parSpeech: new Int32Array(b, 0, n), parSeq: new Int32Array(b, n * 4, n), parFactor: new Float32Array(b, n * 8, n), parSeqFactor: new Float32Array(b, n * 12, n) };
}

// ---------------------------------------------------------------- ranking

/** One AND-part: any of `lemmas`, or all of `allOf` (each an OR-group). Same shape as explain.ts QueryPart. */
export interface RankPart { lemmas: string[]; allOf?: string[][] }

export const MAX_LEMMAS = 62;
export function lemmasOf(parts: RankPart[]): string[] {
  return [...new Set(parts.flatMap((p) => [...p.lemmas, ...(p.allOf ?? []).flat()]))];
}

type Mask = [number, number];
interface PartMask { any: Mask; allOf: Mask[] }
function compile(parts: RankPart[], ix: Map<string, number>): PartMask[] {
  const mask = (ls: string[]): Mask => {
    const m: Mask = [0, 0];
    for (const l of ls) { const i = ix.get(l)!; m[i >> 5]! |= 1 << (i & 31); }
    return m;
  };
  return parts.map((p) => ({ any: mask(p.lemmas), allOf: p.allOf && p.allOf.length >= 2 ? p.allOf.map(mask) : [] }));
}
function satisfied(ps: PartMask[], lo: number, hi: number): boolean {
  for (const p of ps) {
    if ((lo & p.any[0]) | (hi & p.any[1])) continue;
    if (!p.allOf.length) return false;
    for (const g of p.allOf) if (!((lo & g[0]) | (hi & g[1]))) return false;
  }
  return true;
}

export interface SegmentHits { par: Int32Array; score: Float64Array }

/**
 * Paragraphs of a segment that satisfy every part, with ts_rank_cd('{0.3,0.2,0.4,1.0}', vector, query, 1) × the static
 * factor. `rankParts` (default: the same parts) is what the score is computed over; `allowed` filters speeches.
 */
export function rankSegment(seg: Segment, parts: RankPart[], postings: Map<string, Uint8Array>, o: { rankParts?: RankPart[]; allowed?: Uint8Array | null } = {}): SegmentHits {
  const rankParts = o.rankParts ?? parts;
  const allowed = o.allowed ?? null;
  const lemmas = lemmasOf([...parts, ...rankParts]);
  if (lemmas.length > MAX_LEMMAS) throw new Error("too many lemmas");
  const { parSpeech, parFactor } = seg;

  // one OR-group: every occurrence is its own cover, so the score is the sum of the weights
  if (parts.length === 1 && rankParts === parts && !(parts[0]!.allOf && parts[0]!.allOf.length >= 2)) {
    const sum = new Float64Array(seg.nPar);
    let n = 0;
    for (const l of parts[0]!.lemmas) {
      const b = postings.get(l);
      if (b) weightSums(b, (doc, w) => { if (!allowed || allowed[parSpeech[doc]!]) { if (sum[doc] === 0) n++; sum[doc]! += w; } });
    }
    const par = new Int32Array(n), score = new Float64Array(n);
    for (let d = 0, k = 0; k < n; d++) if (sum[d]! > 0) { par[k] = d; score[k++] = sum[d]! * parFactor[d]!; }
    return { par, score };
  }

  const ix = new Map(lemmas.map((l, i) => [l, i]));
  const need = compile(parts, ix), rankNeed = rankParts === parts ? need : compile(rankParts, ix);
  const lo = new Int32Array(seg.nPar), hi = new Int32Array(seg.nPar);
  lemmas.forEach((l, i) => {
    const b = postings.get(l);
    if (!b) return;
    const m = i < 32 ? lo : hi, bit = 1 << (i & 31);
    docsOnly(b, (doc) => { m[doc]! |= bit; });
  });
  const slot = new Int32Array(seg.nPar).fill(-1);
  const docs: number[] = [];
  for (let d = 0; d < seg.nPar; d++) {
    if ((lo[d] || hi[d]) && (!allowed || allowed[parSpeech[d]!]) && satisfied(need, lo[d]!, hi[d]!)) { slot[d] = docs.length; docs.push(d); }
  }
  // occurrences of the matched paragraphs only, packed as position × 128 + lemma × 2 + isPart so a sort is by position
  const occ: number[][] = docs.map(() => []);
  const rankSet = new Set(lemmasOf(rankParts));
  if (docs.length) lemmas.forEach((l, i) => {
    const b = postings.get(l);
    if (b && rankSet.has(l)) occurrences(b, (doc) => slot[doc]! >= 0, (doc, pos, part) => { occ[slot[doc]!]!.push(pos * 128 + i * 2 + part); });
  });
  const score = new Float64Array(docs.length);
  for (let k = 0; k < docs.length; k++) score[k] = coverDensity(occ[k]!.sort((a, b) => a - b), rankNeed) * parFactor[docs[k]!]!;
  return { par: Int32Array.from(docs), score };
}

/**
 * Paragraphs containing every phrase (lemmas at consecutive positions), with the number of occurrences. For a phrase,
 * ts_rank_cd is 0.3 per occurrence (each is a cover without noise words); several phrases add up.
 */
export function phraseMatches(phrases: string[][], postings: Map<string, Uint8Array>): Map<number, number> {
  let out: Map<number, number> | null = null;
  for (const ph of phrases) {
    // rarest lemma first: it decides which paragraphs of the common ones are decoded at all
    const order = ph.map((l, i) => ({ b: postings.get(l), i })).sort((a, b) => (a.b?.length ?? 0) - (b.b?.length ?? 0));
    const prev: Map<number, number> | null = out;
    let starts: Map<number, number[]> | null = null;
    for (const { b, i } of order) {
      if (!b) return new Map();
      const cur: Map<number, number[]> | null = starts, next = new Map<number, number[]>();
      occurrences(b, (d) => (cur ? cur.has(d) : !prev || prev.has(d)), (d, pos) => {
        const at = pos - i;
        if (cur && !cur.get(d)!.includes(at)) return;
        const l = next.get(d);
        if (l) l.push(at); else next.set(d, [at]);
      });
      starts = next;
    }
    const got = new Map<number, number>();
    for (const [d, l] of starts!) got.set(d, l.length + (prev?.get(d) ?? 0));
    out = got;
  }
  return out ?? new Map();
}

/** Paragraphs where every number stands within `gap` tokens of one of the words, on either side. */
export function nearMatches(numbers: string[], words: string[], gap: number, postings: Map<string, Uint8Array>): Set<number> {
  let out: Set<number> | null = null;
  for (const n of numbers) {
    const b = postings.get(n), prev: Set<number> | null = out, at = new Map<number, number[]>(), got = new Set<number>();
    if (b) occurrences(b, (d) => !prev || prev.has(d), (d, pos) => { const l = at.get(d); if (l) l.push(pos); else at.set(d, [pos]); });
    for (const w of words) {
      const c = postings.get(w);
      if (c) occurrences(c, (d) => at.has(d) && !got.has(d), (d, pos) => { if (at.get(d)!.some((x) => x !== pos && Math.abs(x - pos) <= gap)) got.add(d); });
    }
    out = got;
  }
  return out ?? new Set();
}

// Three walks over the same encoding, kept separate because each is the inner loop of its case.
function docsOnly(b: Uint8Array, f: (doc: number) => void): void {
  let i = 0, doc = -1;
  while (i < b.length) {
    let v = 0, sh = 0, c: number;
    do { c = b[i++]!; v |= (c & 127) << sh; sh += 7; } while (c > 127);
    doc += v; v = 0; sh = 0;
    do { c = b[i++]!; v |= (c & 127) << sh; sh += 7; } while (c > 127);
    while (v-- > 0) while (b[i++]! > 127);
    f(doc);
  }
}
function weightSums(b: Uint8Array, f: (doc: number, w: number) => void): void {
  let i = 0, doc = -1;
  while (i < b.length) {
    let v = 0, sh = 0, c: number;
    do { c = b[i++]!; v |= (c & 127) << sh; sh += 7; } while (c > 127);
    doc += v; v = 0; sh = 0;
    do { c = b[i++]!; v |= (c & 127) << sh; sh += 7; } while (c > 127);
    let w = 0;
    while (v-- > 0) { w += b[i]! & 1 ? W_D : W_A; while (b[i++]! > 127); } // the weight bit is in the first byte
    f(doc, w);
  }
}
function occurrences(b: Uint8Array, wanted: (doc: number) => boolean, f: (doc: number, pos: number, part: number) => void): void {
  let i = 0, doc = -1;
  while (i < b.length) {
    let v = 0, sh = 0, c: number;
    do { c = b[i++]!; v |= (c & 127) << sh; sh += 7; } while (c > 127);
    doc += v; v = 0; sh = 0;
    do { c = b[i++]!; v |= (c & 127) << sh; sh += 7; } while (c > 127);
    if (!wanted(doc)) { while (v-- > 0) while (b[i++]! > 127); continue; }
    let pos = 0;
    while (v-- > 0) {
      let p = 0; sh = 0;
      do { c = b[i++]!; p |= (c & 127) << sh; sh += 7; } while (c > 127);
      pos += p >> 1; f(doc, pos, p & 1);
    }
  }
}

/** calc_rank_cd (tsrank.c) without its length normalisation: Σ over minimal covers of mean weight / (1 + noise words). */
function coverDensity(occ: number[], need: PartMask[]): number {
  const n = occ.length;
  const pos = (i: number) => Math.floor(occ[i]! / 128);
  let total = 0, start = 0;
  while (start < n) {
    let lo = 0, hi = 0, end = -1;
    for (let i = start; i < n; i++) {
      const l = (occ[i]! % 128) >> 1;
      if (l < 32) lo |= 1 << l; else hi |= 1 << (l & 31);
      if (satisfied(need, lo, hi)) { end = i; break; }
    }
    if (end < 0) break;
    lo = 0; hi = 0;
    let begin = end;
    for (let i = end; i >= start; i--) {
      const l = (occ[i]! % 128) >> 1;
      if (l < 32) lo |= 1 << l; else hi |= 1 << (l & 31);
      if (satisfied(need, lo, hi)) { begin = i; break; }
    }
    let inv = 0;
    for (let i = begin; i <= end; i++) inv += occ[i]! & 1 ? 1 / W_D : 1 / W_A;
    let noise = pos(end) - pos(begin) - (end - begin);
    if (noise < 0) noise = Math.trunc((end - begin) / 2);
    total += (end - begin + 1) / inv / (1 + noise);
    start = begin + 1;
  }
  return total;
}
