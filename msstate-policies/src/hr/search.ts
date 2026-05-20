/**
 * HR module — search/filter/resolver helpers.
 *
 * Pure functions over the loaded HrCorpus. No I/O.
 */
import type {
  HrPage,
  HrScope,
  HrForm,
  HrFormCategory,
  HrContact,
} from "./types.js";

// ---- BM25 over HrPage[] ----------------------------------------------

const TOKEN_SPLIT = /[\s\-_/.,;:()\[\]{}!?"'`<>|@#$%^&*=+]+/;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const FIELD_WEIGHTS = { title: 3, body: 1 } as const;

function tokenize(s: string): string[] {
  return s.normalize("NFKC").toLowerCase().split(TOKEN_SPLIT).filter((t) => t.length > 0);
}

interface IndexedHrDoc {
  row: HrPage;
  titleTokens: string[];
  bodyTokens: string[];
  dl: number;
}

let docs: IndexedHrDoc[] = [];
let df = new Map<string, number>();
let avgLen = 0;

export function indexHrPages(pages: HrPage[]): void {
  docs = pages.map((row) => {
    const titleTokens = tokenize(row.title);
    const bodyTokens = tokenize(row.body_markdown);
    return { row, titleTokens, bodyTokens, dl: titleTokens.length + bodyTokens.length };
  });
  df = new Map();
  let total = 0;
  for (const d of docs) {
    total += d.dl;
    const seen = new Set<string>();
    for (const t of [...d.titleTokens, ...d.bodyTokens]) {
      if (seen.has(t)) continue;
      seen.add(t);
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }
  avgLen = docs.length > 0 ? total / docs.length : 0;
}

function idf(token: string): number {
  const n = docs.length;
  const dfi = df.get(token) ?? 0;
  if (dfi === 0 || n === 0) return 0;
  return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
}

function bm25Term(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / (avgLen || 1));
  return idfV * ((tf * (BM25_K1 + 1)) / denom);
}

function countOf(token: string, arr: string[]): number {
  let c = 0;
  for (const t of arr) if (t === token) c++;
  return c;
}

export interface HrPageHit { row: HrPage; score: number; }

export function bm25SearchHrPages(
  query: string,
  k: number,
  scope: HrScope | "all",
): HrPageHit[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const corpus = scope === "all" ? docs : docs.filter((d) => d.row.scope === scope);
  const out: HrPageHit[] = [];
  for (const d of corpus) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = idf(q);
      if (idfQ === 0) continue;
      s += FIELD_WEIGHTS.title * bm25Term(countOf(q, d.titleTokens), d.dl, idfQ);
      s += FIELD_WEIGHTS.body * bm25Term(countOf(q, d.bodyTokens), d.dl, idfQ);
    }
    if (s > 0) out.push({ row: d.row, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, Math.max(1, Math.min(k, out.length)));
}

// ---- Filter HrForm[] -------------------------------------------------

export interface HrFormFilterRequest {
  query?: string;
  category?: HrFormCategory | "all";
  limit?: number;
}

export interface HrFormFilterResult {
  matches: HrForm[];
  total: number;
  filtered_total: number;
}

export function filterHrForms(forms: HrForm[], req: HrFormFilterRequest): HrFormFilterResult {
  let filtered = forms;
  if (req.category && req.category !== "all") {
    filtered = filtered.filter((f) => f.category === req.category);
  }
  if (req.query && req.query.trim().length > 0) {
    const q = req.query.trim().toLowerCase();
    filtered = filtered.filter((f) => f.name.toLowerCase().includes(q));
  }
  const limit = Math.max(1, Math.min(req.limit ?? 10, 50));
  return {
    matches: filtered.slice(0, limit),
    total: forms.length,
    filtered_total: filtered.length,
  };
}

// ---- Contact resolver ------------------------------------------------

function trigrams(s: string): Set<string> {
  const padded = ` ${s.toLowerCase()} `;
  const out = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) out.add(padded.slice(i, i + 3));
  return out;
}

function trigramScore(a: string, b: string): number {
  const A = trigrams(a);
  const B = trigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const union = A.size + B.size - inter;
  return union === 0 ? 0 : inter / union;
}

export interface HrContactResolveResult {
  matches: HrContact[];
  did_you_mean: string[];
}

export function resolveHrContact(contacts: HrContact[], query: string): HrContactResolveResult {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return { matches: contacts.slice(0, 20), did_you_mean: [] };
  const direct: HrContact[] = [];
  for (const c of contacts) {
    if (c.role_keywords.some((k) => k.toLowerCase() === q || k.toLowerCase().includes(q))) {
      direct.push(c);
      continue;
    }
    if (c.name.toLowerCase().includes(q)) {
      direct.push(c);
      continue;
    }
  }
  if (direct.length > 0) return { matches: direct, did_you_mean: [] };
  const scored = contacts.map((c) => ({ name: c.name, score: trigramScore(q, c.name) }));
  scored.sort((a, b) => b.score - a.score);
  return {
    matches: [],
    did_you_mean: scored.filter((s) => s.score > 0.2).slice(0, 3).map((s) => s.name),
  };
}
