/**
 * Cloudflare Worker variant of the msstate-policies MCP server.
 *
 * Mirrors the stdio server's 24 tools (4 policy + 2 calendar + 3 course +
 * 4 emergency + 4 tuition + 4 online + 2 dining + 1 health) over
 * HTTP/JSON-RPC, so claude.ai's web connector + Claude mobile + ChatGPT
 * connector can use it. Reads content from a pre-built corpus.json
 * (run scripts/build-worker-corpus.mjs to refresh) — the Worker can't
 * run pdf-parse or playwright at request time.
 *
 * Daily Worker refresh: .github/workflows/dining-refresh.yml (09:00 UTC)
 *   re-scrapes the dining block and redeploys.
 * Quarterly full release: .github/workflows/corpus-release.yml.
 *
 * MCP protocol: POST /mcp with JSON-RPC 2.0. Stateless. No sessions.
 *
 * Deployment:
 *   cd worker && wrangler login && wrangler deploy
 *
 * The Worker's URL becomes the connector endpoint:
 *   https://msstate-policies-mcp.<account>.workers.dev/mcp
 */
import corpusData from "../corpus.json";

// ---- Corpus types -----------------------------------------------------------

interface Policy {
  number: string;
  slug: string;
  title: string;
  landingUrl: string;
  pdfUrl: string;
  status: string;
  firstAuthoredOrSorted: string | null;
  text: string;
  effectiveDate: string | null;
  reviewedDate: string | null;
  lastRevisedDate: string | null;
  responsibleOffice: string | null;
  approvedBy: string | null;
}

interface CalendarRow {
  source: string;
  event: string;
  start: string;
  end: string;
  time?: string;
  term?: string;
  description?: string;
  source_url: string;
  retrieved_at: string;
  citation: string;
  fallback?: boolean;
  // v0.5.0:
  contentHash?: string;
  synonyms?: string[];
}

interface CalendarBlock {
  rows: CalendarRow[];
  per_source: Record<string, { row_count: number; error: string | null }>;
  built_at: string;
}

interface Prereq {
  required_courses: string[];
  logic: "or" | "and" | "mixed" | null;
  min_grade: "A" | "B" | "C" | "D" | null;
  non_course: string[];
  raw_prose: string;
  parse_warnings?: string[];
}

interface Course {
  code: string;
  title: string;
  hours: number | string;
  level: "undergraduate" | "graduate";
  description: string;
  semester_offered: string | null;
  prereqs: Prereq | null;
  coreqs: Prereq | null;
  cross_listed: string[];
  source_url: string;
  prereq_summary?: string | null;
}

interface CourseCorpus {
  version: string;
  scraped_at: string;
  records: Record<string, Course>;
  forward_dag: Record<string, string[]>;
  reverse_dag: Record<string, string[]>;
}

interface Corpus {
  builtAt: string;
  source: string;
  indexRowCount: number;
  policies: Policy[];
  academic_calendar?: CalendarBlock;
  courses?: CourseCorpus;
}

const corpus = corpusData as unknown as Corpus;
const POLICIES: Policy[] = corpus.policies;

const CAL_ROWS: CalendarRow[] = corpus.academic_calendar?.rows ?? [];
const CAL_BUILT_AT = corpus.academic_calendar?.built_at ?? corpus.builtAt;
const CAL_PER_SOURCE = corpus.academic_calendar?.per_source ?? {};

const COURSES: CourseCorpus | null = corpus.courses ?? null;

const CAL_SOURCES = [
  "academic_calendar",
  "exam_schedule",
  "university_holidays",
  "grad_school_calendar",
  "sfa_financial_aid",
  "housing",
] as const;

// ---- BM25 tokenization + scoring (mirrors msstate-policies/src/search.ts) ---

const TOKEN_SPLIT = /[\s\-_/.,;:()\[\]{}!?"'`<>|@#$%^&*=+]+/;

function tokenize(input: string): string[] {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .split(TOKEN_SPLIT)
    .filter((t) => t.length > 0);
}

const FIELD_WEIGHTS = { title: 3, number: 2, body: 1 } as const;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

interface FieldDoc {
  policy: Policy;
  titleTokens: string[];
  numberTokens: string[];
  bodyTokens: string[];
  dl: number;
}

const fieldDocs: FieldDoc[] = POLICIES.map((p) => {
  const titleTokens = tokenize(p.title);
  const numberTokens = tokenize(p.number);
  const bodyTokens = tokenize(p.text);
  return {
    policy: p,
    titleTokens,
    numberTokens,
    bodyTokens,
    dl: titleTokens.length + numberTokens.length + bodyTokens.length,
  };
});

const N = fieldDocs.length;
const df = new Map<string, number>();
let totalLen = 0;
for (const d of fieldDocs) {
  totalLen += d.dl;
  const seen = new Set<string>();
  for (const t of [...d.titleTokens, ...d.numberTokens, ...d.bodyTokens]) {
    if (!seen.has(t)) {
      df.set(t, (df.get(t) ?? 0) + 1);
      seen.add(t);
    }
  }
}
const avgLen = N > 0 ? totalLen / N : 0;

function idf(token: string): number {
  const docFreq = df.get(token) ?? 0;
  if (docFreq === 0 || N === 0) return 0;
  return Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
}

function bm25TermScore(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / (avgLen || 1));
  return idfV * ((tf * (BM25_K1 + 1)) / denom);
}

function countOf(token: string, arr: string[]): number {
  let c = 0;
  for (const t of arr) if (t === token) c++;
  return c;
}

interface ScoredHit {
  policy: Policy;
  score: number;
}

function bm25Search(query: string, limit = 10): ScoredHit[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const scored: ScoredHit[] = [];
  for (const d of fieldDocs) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = idf(q);
      if (idfQ === 0) continue;
      s += FIELD_WEIGHTS.title * bm25TermScore(countOf(q, d.titleTokens), d.dl, idfQ);
      s += FIELD_WEIGHTS.number * bm25TermScore(countOf(q, d.numberTokens), d.dl, idfQ);
      s += FIELD_WEIGHTS.body * bm25TermScore(countOf(q, d.bodyTokens), d.dl, idfQ);
    }
    if (s > 0) scored.push({ policy: d.policy, score: s });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

// ---- Calendar BM25 (mirrors msstate-policies/src/calendars/search.ts) ------

interface CalDoc {
  row: CalendarRow;
  eventTokens: string[];
  synonymsTokens: string[];
  descriptionTokens: string[];
  termTokens: string[];
  dl: number;
}

const calDocs: CalDoc[] = CAL_ROWS.map((r) => {
  const eventTokens = tokenize(r.event);
  const synonymsTokens = tokenize((r.synonyms ?? []).join(" "));
  const descriptionTokens = tokenize(r.description ?? "");
  const termTokens = tokenize(r.term ?? "");
  return {
    row: r,
    eventTokens,
    synonymsTokens,
    descriptionTokens,
    termTokens,
    dl:
      eventTokens.length +
      synonymsTokens.length +
      descriptionTokens.length +
      termTokens.length,
  };
});
const calDf = new Map<string, number>();
let calTotalLen = 0;
for (const d of calDocs) {
  calTotalLen += d.dl;
  const seen = new Set<string>();
  for (const t of [...d.eventTokens, ...d.synonymsTokens, ...d.descriptionTokens, ...d.termTokens]) {
    if (seen.has(t)) continue;
    seen.add(t);
    calDf.set(t, (calDf.get(t) ?? 0) + 1);
  }
}
const calAvgLen = calDocs.length > 0 ? calTotalLen / calDocs.length : 0;

function calIdf(token: string): number {
  const n = calDocs.length;
  const dfi = calDf.get(token) ?? 0;
  if (dfi === 0 || n === 0) return 0;
  return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
}

const CAL_FIELD_WEIGHTS = { event: 3, synonyms: 2, description: 1, term: 1 } as const;

function bm25TermScoreCal(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / (calAvgLen || 1));
  return idfV * ((tf * (BM25_K1 + 1)) / denom);
}

function bm25SearchCalendars(query: string, limit = 10): { row: CalendarRow; score: number }[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const out: { row: CalendarRow; score: number }[] = [];
  for (const d of calDocs) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = calIdf(q);
      if (idfQ === 0) continue;
      const tfE = countOf(q, d.eventTokens);
      const tfS = countOf(q, d.synonymsTokens);
      const tfD = countOf(q, d.descriptionTokens);
      const tfT = countOf(q, d.termTokens);
      s += CAL_FIELD_WEIGHTS.event * bm25TermScoreCal(tfE, d.dl, idfQ);
      s += CAL_FIELD_WEIGHTS.synonyms * bm25TermScoreCal(tfS, d.dl, idfQ);
      s += CAL_FIELD_WEIGHTS.description * bm25TermScoreCal(tfD, d.dl, idfQ);
      s += CAL_FIELD_WEIGHTS.term * bm25TermScoreCal(tfT, d.dl, idfQ);
    }
    if (s > 0) out.push({ row: d.row, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

const TERM_RX = /\b(Spring|Fall|Summer|Winter|Maymester)\s+(\d{4})\b/i;

function matchTerm(q: string): string | null {
  const m = q.match(TERM_RX);
  if (!m) return null;
  const season = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
  return `${season} ${m[2]}`;
}

const FALLBACK_PRIORITY: RegExp[] = [
  /classes\s+begin/i,
  /last\s+day\s+of\s+classes?/i,
  /final\s+exam/i,
  /spring\s+break|thanksgiving|fall\s+break|winter\s+break/i,
  /commencement|graduation/i,
  /classes?\s+end/i,
];

function sortByEventPriority(rows: CalendarRow[]): CalendarRow[] {
  return [...rows].sort((a, b) => {
    const aIdx = FALLBACK_PRIORITY.findIndex((rx) => rx.test(a.event));
    const bIdx = FALLBACK_PRIORITY.findIndex((rx) => rx.test(b.event));
    const aRank = aIdx === -1 ? FALLBACK_PRIORITY.length : aIdx;
    const bRank = bIdx === -1 ? FALLBACK_PRIORITY.length : bIdx;
    if (aRank !== bRank) return aRank - bRank;
    return a.start.localeCompare(b.start);
  });
}

// ---- Course BM25 + DAG walker (mirrors msstate-policies/src/courses/*) ------

const COURSE_CODE_RE = /^[A-Z]{2,4}\s\d{4}$/;
const COURSE_MIN_DEPTH = 1;
const COURSE_MAX_DEPTH = 10;
const COURSE_DEFAULT_DEPTH = 5;
const COURSE_FIELD_WEIGHTS = { code: 4, title: 3, description: 1 } as const;

interface CourseDoc {
  course: Course;
  codeTokens: string[];
  titleTokens: string[];
  descTokens: string[];
  dl: number;
}

const courseDocs: CourseDoc[] = COURSES
  ? Object.values(COURSES.records).map((c) => {
      const codeTokens = tokenize(c.code);
      const titleTokens = tokenize(c.title);
      const descTokens = tokenize(c.description);
      return {
        course: c,
        codeTokens,
        titleTokens,
        descTokens,
        dl: codeTokens.length + titleTokens.length + descTokens.length,
      };
    })
  : [];

const courseDf = new Map<string, number>();
let courseTotalLen = 0;
for (const d of courseDocs) {
  courseTotalLen += d.dl;
  const seen = new Set<string>();
  for (const t of [...d.codeTokens, ...d.titleTokens, ...d.descTokens]) {
    if (seen.has(t)) continue;
    seen.add(t);
    courseDf.set(t, (courseDf.get(t) ?? 0) + 1);
  }
}
const courseAvgLen = courseDocs.length > 0 ? courseTotalLen / courseDocs.length : 0;

function courseIdf(token: string): number {
  const n = courseDocs.length;
  const dfi = courseDf.get(token) ?? 0;
  if (dfi === 0 || n === 0) return 0;
  return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
}

function bm25TermCourse(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / (courseAvgLen || 1));
  return idfV * ((tf * (BM25_K1 + 1)) / denom);
}

interface CourseHit {
  course: Course;
  score: number;
}

function searchCourses(query: string, limit = 10): CourseHit[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const out: CourseHit[] = [];
  for (const d of courseDocs) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = courseIdf(q);
      if (idfQ === 0) continue;
      s += COURSE_FIELD_WEIGHTS.code * bm25TermCourse(countOf(q, d.codeTokens), d.dl, idfQ);
      s += COURSE_FIELD_WEIGHTS.title * bm25TermCourse(countOf(q, d.titleTokens), d.dl, idfQ);
      s += COURSE_FIELD_WEIGHTS.description * bm25TermCourse(countOf(q, d.descTokens), d.dl, idfQ);
    }
    if (s > 0) out.push({ course: d.course, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, Math.max(0, limit));
}

function isCourseCodeValid(raw: string): string | null {
  const norm = (raw ?? "").toUpperCase().trim().replace(/\s+/g, " ");
  return COURSE_CODE_RE.test(norm) ? norm : null;
}

function getCourse(code: string): Course | null {
  if (!COURSES) return null;
  return COURSES.records[code] ?? null;
}

interface GraphNode {
  code: string;
  title: string;
  depth: number;
}

interface GraphEdge {
  from: string;
  to: string;
  logic: "or" | "and" | "mixed" | null;
  min_grade: "A" | "B" | "C" | "D" | null;
}

interface GraphResult {
  root: string;
  direction: "prereqs" | "unlocks";
  depth_requested: number;
  depth_used: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
  notes: string[];
}

function clampCourseDepth(d: number | undefined): { value: number; clamped: boolean } {
  const want = typeof d === "number" && Number.isFinite(d) ? Math.floor(d) : COURSE_DEFAULT_DEPTH;
  const value = Math.min(COURSE_MAX_DEPTH, Math.max(COURSE_MIN_DEPTH, want));
  return { value, clamped: value !== want };
}

function walkGraph(
  rootCode: string,
  direction: "prereqs" | "unlocks",
  depthRequested?: number,
): GraphResult {
  const { value: depth_used_max, clamped } = clampCourseDepth(depthRequested);
  const notes: string[] = [];
  if (clamped) notes.push(`depth clamped from ${depthRequested} to ${depth_used_max}`);

  if (!COURSES) {
    return {
      root: rootCode,
      direction,
      depth_requested: depthRequested ?? COURSE_DEFAULT_DEPTH,
      depth_used: 0,
      nodes: [],
      edges: [],
      truncated: false,
      notes: notes.concat(["course corpus not loaded"]),
    };
  }

  const root = COURSES.records[rootCode];
  if (!root) {
    return {
      root: rootCode,
      direction,
      depth_requested: depthRequested ?? COURSE_DEFAULT_DEPTH,
      depth_used: 0,
      nodes: [],
      edges: [],
      truncated: false,
      notes: notes.concat([`course not in corpus: ${rootCode}`]),
    };
  }

  const adj = direction === "prereqs" ? COURSES.forward_dag : COURSES.reverse_dag;
  const nodes: GraphNode[] = [{ code: rootCode, title: root.title, depth: 0 }];
  const edges: GraphEdge[] = [];
  const visited = new Set<string>([rootCode]);
  let truncated = false;
  let depth_used = 0;

  let frontier: Array<{ code: string; depth: number }> = [{ code: rootCode, depth: 0 }];
  while (frontier.length > 0) {
    const next: Array<{ code: string; depth: number }> = [];
    for (const { code, depth } of frontier) {
      if (depth >= depth_used_max) {
        if ((adj[code] ?? []).length > 0) truncated = true;
        continue;
      }
      const neighbors = adj[code] ?? [];
      for (const n of neighbors) {
        if (visited.has(n)) {
          notes.push(`cycle detected at ${n}`);
          truncated = true;
          continue;
        }
        visited.add(n);
        const c = COURSES.records[n];
        const title = c?.title ?? "(unknown)";
        nodes.push({ code: n, title, depth: depth + 1 });
        const sourceCode = direction === "prereqs" ? code : n;
        const sc = COURSES.records[sourceCode];
        const p = sc?.prereqs;
        edges.push({
          from: code,
          to: n,
          logic: p?.logic ?? null,
          min_grade: p?.min_grade ?? null,
        });
        next.push({ code: n, depth: depth + 1 });
        depth_used = Math.max(depth_used, depth + 1);
      }
    }
    frontier = next;
  }

  return {
    root: rootCode,
    direction,
    depth_requested: depthRequested ?? COURSE_DEFAULT_DEPTH,
    depth_used,
    nodes,
    edges,
    truncated,
    notes,
  };
}

// ---- emergency block --------------------------------------------------------

interface GuidelineRow {
  slug: string;
  title: string;
  url: string;
  body_markdown: string;
  aliases: string[];
  retrieved_at: string;
}
interface RefugeRow {
  building: string;
  area: string;
  note: string | null;
  source_url: string;
  retrieved_at: string;
}
type ContactCategory = "emergency" | "campus_non_emergency" | "off_campus_non_emergency";
interface ContactRow {
  label: string;
  phone: string;
  category: ContactCategory;
  source_url: string;
  retrieved_at: string;
}
interface EmergencyCorpus {
  builtAt: string;
  source: string;
  guidelines: GuidelineRow[];
  refuge_areas: RefugeRow[];
  contacts: ContactRow[];
}

const EMERGENCY: EmergencyCorpus | null =
  (corpus as { emergency?: EmergencyCorpus }).emergency ?? null;

const MANDATORY_DISCLAIMER =
  "If this is a life-threatening emergency, call 911 now (or MSU PD at 662-325-2121).";

const EMERGENCY_ALIASES: Record<string, string> = {
  "tornado": "severe-weather-tornado",
  "severe weather": "severe-weather-tornado",
  "thunderstorm": "severe-weather-tornado",
  "shooter": "violence-threats-of-violence",
  "active shooter": "violence-threats-of-violence",
  "violence": "violence-threats-of-violence",
  "fire": "smoke-fire",
  "smoke": "smoke-fire",
  "evacuate": "building-evacuations",
  "evacuation": "building-evacuations",
  "shelter": "sheltering-in-place",
  "shelter in place": "sheltering-in-place",
  "lockdown": "sheltering-in-place",
  "earthquake": "earthquake",
  "covid": "infectious-disease",
  "pandemic": "infectious-disease",
  "flu": "infectious-disease",
  "ice storm": "winter-weather",
  "snow": "winter-weather",
  "winter": "winter-weather",
  "bomb": "suspicious-devices-substances",
  "suspicious package": "suspicious-devices-substances",
  "prepare": "preparedness",
  "preparation": "preparedness",
};

const EMG_FIELD_WEIGHTS = { title: 3, slug: 2, body: 1, alias: 4 } as const;
const EMG_BM25_K1 = 1.2;
const EMG_BM25_B = 0.75;

interface EmgDoc {
  row: GuidelineRow;
  titleTokens: string[];
  slugTokens: string[];
  bodyTokens: string[];
  aliasTokens: string[];
  dl: number;
}

const EMG_DOCS: EmgDoc[] = (EMERGENCY?.guidelines ?? []).map((row) => {
  const titleTokens = tokenize(row.title);
  const slugTokens = tokenize(row.slug);
  const bodyTokens = tokenize(row.body_markdown.slice(0, 200));
  const aliasTokens = tokenize(row.aliases.join(" "));
  return {
    row, titleTokens, slugTokens, bodyTokens, aliasTokens,
    dl: titleTokens.length + slugTokens.length + bodyTokens.length + aliasTokens.length,
  };
});

const EMG_DF = new Map<string, number>();
let EMG_AVG_LEN = 0;
{
  let total = 0;
  for (const d of EMG_DOCS) {
    total += d.dl;
    const seen = new Set<string>();
    for (const t of [...d.titleTokens, ...d.slugTokens, ...d.bodyTokens, ...d.aliasTokens]) {
      if (seen.has(t)) continue;
      seen.add(t);
      EMG_DF.set(t, (EMG_DF.get(t) ?? 0) + 1);
    }
  }
  EMG_AVG_LEN = EMG_DOCS.length > 0 ? total / EMG_DOCS.length : 0;
}

function emgIdf(token: string): number {
  const n = EMG_DOCS.length;
  const dfi = EMG_DF.get(token) ?? 0;
  if (dfi === 0 || n === 0) return 0;
  return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
}

function emgBm25(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + EMG_BM25_K1 * (1 - EMG_BM25_B + (EMG_BM25_B * dl) / (EMG_AVG_LEN || 1));
  return idfV * ((tf * (EMG_BM25_K1 + 1)) / denom);
}

function emgBm25Search(query: string): { row: GuidelineRow; score: number }[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const out: { row: GuidelineRow; score: number }[] = [];
  for (const d of EMG_DOCS) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = emgIdf(q);
      if (idfQ === 0) continue;
      s += EMG_FIELD_WEIGHTS.title * emgBm25(countOf(q, d.titleTokens), d.dl, idfQ);
      s += EMG_FIELD_WEIGHTS.slug  * emgBm25(countOf(q, d.slugTokens),  d.dl, idfQ);
      s += EMG_FIELD_WEIGHTS.body  * emgBm25(countOf(q, d.bodyTokens),  d.dl, idfQ);
      s += EMG_FIELD_WEIGHTS.alias * emgBm25(countOf(q, d.aliasTokens), d.dl, idfQ);
    }
    if (s > 0) out.push({ row: d.row, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

interface EmgResolveResult {
  matched: GuidelineRow | null;
  via: "exact_slug" | "alias" | "bm25" | "none";
  did_you_mean: GuidelineRow[];
  suggestions: GuidelineRow[];
}

function resolveEmergencyGuideline(input: string): EmgResolveResult {
  const norm = (input ?? "").toLowerCase().trim();
  const all = EMERGENCY?.guidelines ?? [];
  if (!norm || all.length === 0) {
    return { matched: null, via: "none", did_you_mean: [], suggestions: all };
  }
  const exact = all.find((g) => g.slug === norm);
  if (exact) return { matched: exact, via: "exact_slug", did_you_mean: [], suggestions: [] };
  const aliasSlug = EMERGENCY_ALIASES[norm];
  if (aliasSlug) {
    const row = all.find((g) => g.slug === aliasSlug);
    if (row) return { matched: row, via: "alias", did_you_mean: [], suggestions: [] };
  }
  const hits = emgBm25Search(norm);
  if (hits.length === 0) return { matched: null, via: "none", did_you_mean: [], suggestions: all };
  return { matched: hits[0].row, via: "bm25", did_you_mean: hits.slice(1, 3).map((h) => h.row), suggestions: [] };
}

function findEmergencyRefuge(input: string): RefugeRow[] {
  const rows = EMERGENCY?.refuge_areas ?? [];
  const norm = (input ?? "").toLowerCase().trim();
  if (!norm || rows.length === 0) return [];
  const sub = rows.filter((r) => r.building.toLowerCase().includes(norm));
  if (sub.length > 0) return sub;
  const qTokens = tokenize(norm);
  if (qTokens.length === 0) return [];
  const docs = rows.map((r) => ({ row: r, tokens: tokenize(r.building) }));
  const df = new Map<string, number>();
  let total = 0;
  for (const d of docs) {
    total += d.tokens.length;
    const seen = new Set<string>();
    for (const t of d.tokens) {
      if (seen.has(t)) continue;
      seen.add(t);
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }
  const avg = docs.length > 0 ? total / docs.length : 0;
  function idfR(t: string): number {
    const n = docs.length;
    const dfi = df.get(t) ?? 0;
    if (dfi === 0 || n === 0) return 0;
    return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
  }
  const scored: { row: RefugeRow; score: number }[] = [];
  for (const d of docs) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = idfR(q);
      if (idfQ === 0) continue;
      const tf = countOf(q, d.tokens);
      if (tf <= 0) continue;
      const denom = tf + EMG_BM25_K1 * (1 - EMG_BM25_B + (EMG_BM25_B * d.tokens.length) / (avg || 1));
      s += idfQ * ((tf * (EMG_BM25_K1 + 1)) / denom);
    }
    if (s > 0) scored.push({ row: d.row, score: s });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.row);
}

function filterEmergencyContacts(categoryInput: string): ContactRow[] {
  const rows = EMERGENCY?.contacts ?? [];
  const map: Record<string, ContactCategory | "all"> = {
    all: "all",
    emergency: "emergency",
    campus: "campus_non_emergency",
    off_campus: "off_campus_non_emergency",
  };
  const want = map[(categoryInput ?? "all").toLowerCase().trim()];
  if (!want) return [];
  if (want === "all") return rows.slice();
  return rows.filter((c) => c.category === want);
}

// ---- tuition block ---------------------------------------------------------

interface TuitionLineItem { label: string; amount_usd: number; }
type CampusSlug = "starkville" | "meridian" | "mgccc" | "online" | "vetmed";
type Level = "undergrad" | "grad" | "dvm";
type Residency = "resident" | "non_resident";
type TermT = "fall_spring" | "winter" | "summer" | "annual";
type RateBasis = "per_credit_hour" | "per_semester_flat" | "annual_flat";
type CreditHourBucket = "1-11" | "12-16" | "1-8" | "9+";

interface TuitionRateRow {
  campus: CampusSlug; level: Level; residency: Residency; term: TermT;
  rate_basis: RateBasis; credit_hour_bucket: CreditHourBucket | null;
  amount_usd: number; line_items: TuitionLineItem[];
  effective_term: string; source_url: string; retrieved_at: string;
}
interface FeeRow {
  kind: "college" | "program" | "course_distance";
  label: string; per_credit_usd: number | null;
  full_time_cap_usd: number | null; flat_amount_usd: number | null;
  applicability_note: string; source_url: string; retrieved_at: string;
}
interface FaqRow {
  question: string; answer: string; source_url: string; retrieved_at: string;
}
interface CampusEntry {
  slug: CampusSlug; display_name: string; levels_offered: Level[];
  rate_basis: "per_credit_hour" | "annual_flat"; source_url: string;
}
interface TuitionCorpus {
  builtAt: string; source: string;
  rate_rows: TuitionRateRow[]; fee_rows: FeeRow[];
  faq_rows: FaqRow[]; campuses: CampusEntry[];
}

const TUITION: TuitionCorpus | null =
  (corpus as { tuition?: TuitionCorpus }).tuition ?? null;

const TUITION_DISCLAIMER =
  "Tuition rates are subject to change without notice. Always verify the current rate at https://www.controller.msstate.edu/accountservices/tuition before paying.";

// BM25 over the FAQ rows (question×2, answer×1; k1=1.2, b=0.75)
const TUI_FIELD_WEIGHTS = { question: 2, answer: 1 } as const;
const TUI_BM25_K1 = 1.2;
const TUI_BM25_B = 0.75;

interface TuiFaqDoc {
  row: FaqRow; qTokens: string[]; aTokens: string[]; dl: number;
}
const TUI_FAQ_DOCS: TuiFaqDoc[] = (TUITION?.faq_rows ?? []).map((row) => {
  const qTokens = tokenize(row.question);
  const aTokens = tokenize(row.answer);
  return { row, qTokens, aTokens, dl: qTokens.length + aTokens.length };
});
const TUI_FAQ_DF = new Map<string, number>();
let TUI_FAQ_AVGLEN = 0;
{
  let total = 0;
  for (const d of TUI_FAQ_DOCS) {
    total += d.dl;
    const seen = new Set<string>();
    for (const t of [...d.qTokens, ...d.aTokens]) {
      if (seen.has(t)) continue;
      seen.add(t);
      TUI_FAQ_DF.set(t, (TUI_FAQ_DF.get(t) ?? 0) + 1);
    }
  }
  TUI_FAQ_AVGLEN = TUI_FAQ_DOCS.length > 0 ? total / TUI_FAQ_DOCS.length : 0;
}
function tuiFaqIdf(t: string): number {
  const n = TUI_FAQ_DOCS.length;
  const dfi = TUI_FAQ_DF.get(t) ?? 0;
  if (dfi === 0 || n === 0) return 0;
  return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
}
function tuiBm25(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + TUI_BM25_K1 * (1 - TUI_BM25_B + (TUI_BM25_B * dl) / (TUI_FAQ_AVGLEN || 1));
  return idfV * ((tf * (TUI_BM25_K1 + 1)) / denom);
}
function tuiSearchFaq(query: string, k: number): { row: FaqRow; score: number }[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const out: { row: FaqRow; score: number }[] = [];
  for (const d of TUI_FAQ_DOCS) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = tuiFaqIdf(q);
      if (idfQ === 0) continue;
      s += TUI_FIELD_WEIGHTS.question * tuiBm25(countOf(q, d.qTokens), d.dl, idfQ);
      s += TUI_FIELD_WEIGHTS.answer   * tuiBm25(countOf(q, d.aTokens), d.dl, idfQ);
    }
    if (s > 0) out.push({ row: d.row, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, Math.max(1, Math.min(k, out.length)));
}

// Rate routing (mirrors src/tuition/search.ts)
function tuiPickBucket(level: Level, hours: number): CreditHourBucket | null {
  if (level === "undergrad") return hours <= 11 ? "1-11" : "12-16";
  if (level === "grad")      return hours <= 8 ? "1-8"  : "9+";
  return null;
}
interface TuiRateReq {
  campus: CampusSlug; level: Level; residency: Residency;
  term?: TermT; credit_hours?: number;
}
function tuiRouteRate(req: TuiRateReq): { matches: TuitionRateRow[]; not_found_reason?: string } {
  if (req.campus === "vetmed" && req.level !== "dvm") {
    return { matches: [], not_found_reason: "Vetmed publishes tuition for the DVM program only. For graduate-level MS/PhD vet med programs, see Starkville graduate rates." };
  }
  if (req.level === "dvm" && req.campus !== "vetmed") {
    return { matches: [], not_found_reason: "DVM tuition is published only by the College of Veterinary Medicine. See campus=vetmed." };
  }
  if (req.campus === "mgccc" && req.level === "grad") {
    return { matches: [], not_found_reason: "MGCCC partnership covers undergraduate engineering only — graduate students enroll on the Starkville campus." };
  }
  let rows = (TUITION?.rate_rows ?? []).filter(
    (r) => r.campus === req.campus && r.level === req.level && r.residency === req.residency,
  );
  if (req.term) rows = rows.filter((r) => r.term === req.term);
  if (req.campus === "vetmed") return { matches: rows };
  if (typeof req.credit_hours === "number") {
    const b = tuiPickBucket(req.level, req.credit_hours);
    if (b) rows = rows.filter((r) => r.credit_hour_bucket === b || r.credit_hour_bucket === null);
  }
  return { matches: rows };
}

// ---- online block ----------------------------------------------------------

type DegreeLevel = "bachelor" | "master" | "specialist" | "doctoral" | "certificate" | "endorsement";
type StudentType = "undergraduate" | "graduate" | "transfer" | "readmit" | "international";

interface OnlineContact {
  name: string;
  title: string;
  email: string | null;
  phone: string | null;
}
interface OnlineApplicationDeadline { term: string; date_text: string; }
interface OnlineEntranceExams { required: string[]; not_required: string[]; notes: string; }
interface OnlineProgramTuition {
  per_credit_usd: number | null;
  instructional_fee_per_credit_usd: number | null;
  application_fee_domestic_usd: number | null;
  application_fee_international_usd: number | null;
  raw_prose: string;
}
interface OnlineProgram {
  slug: string; name: string; degree_level: DegreeLevel; format: string;
  short_description: string; url: string;
  tuition: OnlineProgramTuition;
  contacts: OnlineContact[];
  application_deadlines: OnlineApplicationDeadline[];
  admission_requirements: string;
  entrance_exams: OnlineEntranceExams | null;
  accreditation: string | null;
  forms: { label: string; url: string }[];
  raw_sections: Record<string, string>;
  parse_warnings?: string[];
  retrieved_at: string;
}
interface OnlineAdmissionsProcess {
  url: string;
  central_contact: OnlineContact;
  shared_prelude: string;
  sections: Record<StudentType, string>;
  application_fee_tiers: { kind: string; usd: number }[];
  external_apply_urls: { kind: string; url: string }[];
  retrieved_at: string;
}
interface OnlineStaffEntry {
  name: string; title: string; email: string | null; phone: string | null;
  office: string; url: string; retrieved_at: string;
}
interface OnlineInfoPage {
  slug: string; title: string; url: string; body_markdown: string; retrieved_at: string;
}
type ProgramRef = { slug: string; name: string; role_in_program: string };
type StaffEntry = { display_name: string; email: string | null; role: string; programs: ProgramRef[] };
type StaffMatch = StaffEntry & { match_kind: "email" | "substring" | "all_tokens" };

interface OnlineCorpus {
  builtAt: string;
  source: string;
  programs: OnlineProgram[];
  admissions_process: OnlineAdmissionsProcess;
  staff: OnlineStaffEntry[];
  info_pages: OnlineInfoPage[];
  staff_to_programs?: StaffEntry[];
}

const ONLINE: OnlineCorpus | null =
  (corpus as { online_education?: OnlineCorpus }).online_education ?? null;

const ONLINE_STAFF_INDEX: StaffEntry[] =
  (ONLINE?.staff_to_programs as StaffEntry[] | undefined) ?? [];

const ONLINE_DISCLAIMER =
  "Contact info, application deadlines, tuition, and program details on online.msstate.edu can change between releases. Verify against the source URL before applying.";

const ONL_FIELD_WEIGHTS = { title: 3, body: 1 } as const;
const ONL_BM25_K1 = 1.2;
const ONL_BM25_B = 0.75;

interface OnlInfoDoc {
  row: OnlineInfoPage;
  titleTokens: string[];
  bodyTokens: string[];
  dl: number;
}

function flattenStaffAsDocWorker(staff: OnlineStaffEntry[]): OnlineInfoPage {
  const lines = staff.map((s) => `${s.name} — ${s.title}. ${s.email ?? ""} ${s.phone ?? ""} ${s.office}`);
  return {
    slug: "staff",
    title: "MSU Online Staff",
    url: "https://www.online.msstate.edu/staff",
    body_markdown: lines.join("\n"),
    retrieved_at: staff[0]?.retrieved_at ?? "1970-01-01T00:00:00.000Z",
  };
}

const ONL_INFO_DOCS: OnlInfoDoc[] = (() => {
  if (!ONLINE) return [];
  const docs: OnlineInfoPage[] = [...ONLINE.info_pages];
  if (ONLINE.staff.length > 0) docs.push(flattenStaffAsDocWorker(ONLINE.staff));
  return docs.map((row) => ({
    row,
    titleTokens: tokenize(row.title),
    bodyTokens: tokenize(row.body_markdown),
    dl: tokenize(row.title).length + tokenize(row.body_markdown).length,
  }));
})();

const ONL_INFO_DF = new Map<string, number>();
let ONL_INFO_AVGLEN = 0;
{
  let total = 0;
  for (const d of ONL_INFO_DOCS) {
    total += d.dl;
    const seen = new Set<string>();
    for (const t of [...d.titleTokens, ...d.bodyTokens]) {
      if (seen.has(t)) continue;
      seen.add(t);
      ONL_INFO_DF.set(t, (ONL_INFO_DF.get(t) ?? 0) + 1);
    }
  }
  ONL_INFO_AVGLEN = ONL_INFO_DOCS.length > 0 ? total / ONL_INFO_DOCS.length : 0;
}

function onlInfoIdf(t: string): number {
  const n = ONL_INFO_DOCS.length;
  const dfi = ONL_INFO_DF.get(t) ?? 0;
  if (dfi === 0 || n === 0) return 0;
  return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
}

function onlInfoBm25(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + ONL_BM25_K1 * (1 - ONL_BM25_B + (ONL_BM25_B * dl) / (ONL_INFO_AVGLEN || 1));
  return idfV * ((tf * (ONL_BM25_K1 + 1)) / denom);
}

type OnlineScope =
  | "all" | "state-authorization" | "military-assistance" | "orientation" | "faq" | "financial-matters" | "staff";

function onlSearchInfo(query: string, k: number, scope: OnlineScope): { row: OnlineInfoPage; score: number }[] {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const docs = scope === "all" ? ONL_INFO_DOCS : ONL_INFO_DOCS.filter((d) => d.row.slug === scope);
  const out: { row: OnlineInfoPage; score: number }[] = [];
  for (const d of docs) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = onlInfoIdf(q);
      if (idfQ === 0) continue;
      s += ONL_FIELD_WEIGHTS.title * onlInfoBm25(countOf(q, d.titleTokens), d.dl, idfQ);
      s += ONL_FIELD_WEIGHTS.body  * onlInfoBm25(countOf(q, d.bodyTokens),  d.dl, idfQ);
    }
    if (s > 0) out.push({ row: d.row, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, Math.max(1, Math.min(k, out.length)));
}

function onlFilterPrograms(req: { level?: DegreeLevel; subject_keyword?: string; limit?: number; offset?: number }) {
  const programs = ONLINE?.programs ?? [];
  let filtered = programs;
  if (req.level) filtered = filtered.filter((p) => p.degree_level === req.level);
  if (req.subject_keyword && req.subject_keyword.trim().length > 0) {
    const k = req.subject_keyword.trim().toLowerCase();
    filtered = filtered.filter((p) =>
      p.name.toLowerCase().includes(k) || p.short_description.toLowerCase().includes(k));
  }
  const limit = Math.max(1, Math.min(req.limit ?? 50, 200));
  const offset = Math.max(0, req.offset ?? 0);
  return {
    matches: filtered.slice(offset, offset + limit).map((p) => ({
      slug: p.slug, name: p.name, degree_level: p.degree_level,
      short_description: p.short_description, url: p.url,
    })),
    total: programs.length,
    filtered_total: filtered.length,
  };
}

function workerNormalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function workerTrigrams(s: string): Set<string> {
  const padded = ` ${s} `;
  const out = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) out.add(padded.slice(i, i + 3));
  return out;
}

function workerTrigramScore(a: string, b: string): number {
  if (!a || !b) return 0;
  const A = workerTrigrams(a);
  const B = workerTrigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const union = A.size + B.size - inter;
  return union === 0 ? 0 : inter / union;
}

function workerResolveStaff(index: StaffEntry[], query: string): StaffMatch[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [];
  if (q.includes("@")) {
    return index
      .filter((s) => s.email && s.email.toLowerCase() === q)
      .map((s) => ({ ...s, match_kind: "email" as const }));
  }
  const qNorm = workerNormalizeForMatch(q);
  const qTokens = qNorm.split(" ").filter((t) => t.length > 0);
  const matches: StaffMatch[] = [];
  for (const s of index) {
    const nameNorm = workerNormalizeForMatch(s.display_name);
    if (nameNorm.includes(qNorm)) {
      matches.push({ ...s, match_kind: "substring" });
    } else if (qTokens.length > 0 && qTokens.every((t) => nameNorm.includes(t))) {
      matches.push({ ...s, match_kind: "all_tokens" });
    }
  }
  const order = (k: StaffMatch["match_kind"]): number =>
    k === "email" ? 0 : k === "substring" ? 1 : 2;
  matches.sort((a, b) =>
    order(a.match_kind) - order(b.match_kind) ||
    a.display_name.length - b.display_name.length,
  );
  return matches;
}

function workerSuggestStaff(index: StaffEntry[], query: string): string[] {
  const qNorm = workerNormalizeForMatch(query);
  if (qNorm.length < 2) return [];
  return index
    .map((s) => ({
      name: s.display_name,
      score: workerTrigramScore(qNorm, workerNormalizeForMatch(s.display_name)),
    }))
    .sort((a, b) => b.score - a.score)
    .filter((x) => x.score > 0.2)
    .slice(0, 3)
    .map((x) => x.name);
}

const WORKER_PROGRAM_STOP_WORDS = new Set(["online", "program", "degree", "msu", "msstate"]);

function workerTokenizeProgram(s: string): string[] {
  return tokenize(s).filter((t) => !WORKER_PROGRAM_STOP_WORDS.has(t));
}

function onlFuzzyResolveProgram(query: string): {
  matched: OnlineProgram | null;
  did_you_mean: Array<{ slug: string; name: string }>;
  match_strategy: "substring" | "bm25" | "no_signal" | "no_match";
} {
  const programs = ONLINE?.programs ?? [];
  const qTokens = workerTokenizeProgram(query);
  if (qTokens.length === 0) {
    return { matched: null, did_you_mean: [], match_strategy: "no_signal" };
  }
  const qNorm = qTokens.join(" ");

  const substringHits: Array<{ p: OnlineProgram; strength: number }> = [];
  for (const p of programs) {
    const slugNorm = p.slug.toLowerCase().replace(/-/g, " ");
    const nameNorm = p.name.toLowerCase();
    if (slugNorm === qNorm) substringHits.push({ p, strength: 3 });
    else if (slugNorm.includes(qNorm) || nameNorm.includes(qNorm)) substringHits.push({ p, strength: 2 });
    else if (qTokens.every((t) => slugNorm.includes(t) || nameNorm.includes(t))) substringHits.push({ p, strength: 1 });
  }
  if (substringHits.length > 0) {
    substringHits.sort((a, b) => b.strength - a.strength || a.p.name.length - b.p.name.length);
    return {
      matched: substringHits[0].p,
      did_you_mean: substringHits.slice(1, 3).map((x) => ({ slug: x.p.slug, name: x.p.name })),
      match_strategy: "substring",
    };
  }
  // BM25 fallback — mirror stdio: 4× slug + 3× name + 1× short_description, with countOf
  const scored = programs.map((p) => {
    const slugT = tokenize(p.slug);
    const nameT = tokenize(p.name);
    const shortT = tokenize(p.short_description);
    let score = 0;
    for (const q of qTokens) {
      score += 4 * countOf(q, slugT);
      score += 3 * countOf(q, nameT);
      score += 1 * countOf(q, shortT);
    }
    return { p, score };
  }).filter((x) => x.score > 0);
  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 0) {
    return { matched: null, did_you_mean: [], match_strategy: "no_match" };
  }
  return {
    matched: scored[0].p,
    did_you_mean: scored.slice(1, 3).map((x) => ({ slug: x.p.slug, name: x.p.name })),
    match_strategy: "bm25",
  };
}

// ---- dining block ----------------------------------------------------------

interface DiningMealPeriod { open: string; close: string; label: string | null; }
interface DiningHoursDay {
  day_of_week: "monday"|"tuesday"|"wednesday"|"thursday"|"friday"|"saturday"|"sunday";
  closed: boolean;
  periods: DiningMealPeriod[];
  raw_text: string;
}
type DiningParseWarning = "no_hours_extracted" | "hours_format_unrecognized" | "page_timeout";
type DiningStatus =
  | "open"
  | "closed"
  | { status: "opens_at"; at: string }
  | { status: "closes_at"; at: string }
  | "unknown";
interface DiningLocation {
  slug: string;
  name: string;
  url: string;
  hours_by_day: DiningHoursDay[];
  hours_today: DiningHoursDay | null;
  hours_raw_text: string;
  meal_periods_today: DiningMealPeriod[];
  parse_warnings: DiningParseWarning[];
  retrieved_at: string;
}
interface DiningCorpus {
  builtAt: string;
  source: string;
  locations: DiningLocation[];
}

const DINING: DiningCorpus | null =
  (corpus as { dining_services?: DiningCorpus }).dining_services ?? null;

const DINING_DISCLAIMER =
  "MSU dining locations and hours change frequently. The web/mobile connector " +
  "refreshes this data daily; if you're using the local npx or Claude Code " +
  "plugin install, this snapshot may be days-months old - verify against " +
  "https://dining.msstate.edu/ before going to a closed venue.";

const CITATION_DISCLAIMER =
  "Citations are matched against MSU's published corpora. A 'no_citation_found' result means we couldn't trace the claim to an MSU source — treat that claim as unverified.";

const MAX_CITATION_INPUT_CHARS = 8000;
const MAX_CITATION_CLAIMS = 40;
const MAX_CITATION_CLAIM_CHARS = 800;
const CITATION_SNIPPET_MAX = 240;

function dnFilterLocations(req: { name_substring?: string; limit?: number; offset?: number }) {
  const locations = DINING?.locations ?? [];
  let filtered = locations;
  if (req.name_substring && req.name_substring.trim().length > 0) {
    const k = req.name_substring.trim().toLowerCase();
    filtered = filtered.filter((l) =>
      l.name.toLowerCase().includes(k) || l.slug.toLowerCase().includes(k));
  }
  const limit = Math.max(1, Math.min(req.limit ?? 50, 200));
  const offset = Math.max(0, req.offset ?? 0);
  return {
    matches: filtered.slice(offset, offset + limit).map((l) => ({
      slug: l.slug, name: l.name, url: l.url, hours_today: l.hours_today,
    })),
    total: locations.length,
    filtered_total: filtered.length,
  };
}

function dnFuzzyResolveLocation(query: string): { matched: DiningLocation | null; did_you_mean: Array<{ slug: string; name: string }> } {
  const locations = DINING?.locations ?? [];
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return { matched: null, did_you_mean: [] };
  const scored = locations.map((l) => {
    const slugT = tokenize(l.slug);
    const nameT = tokenize(l.name);
    let score = 0;
    for (const q of qTokens) {
      score += 4 * countOf(q, slugT);
      score += 3 * countOf(q, nameT);
    }
    // Compact-query substring fallback (mirrors src/dining/search.ts fix).
    if (score === 0 && qTokens.length === 1 && qTokens[0].length >= 4) {
      const q = qTokens[0];
      const joined = (l.slug + " " + l.name).toLowerCase().replace(/[^a-z0-9]/g, "");
      if (joined.includes(q)) score = 2;
    }
    return { l, score };
  }).filter((x) => x.score > 0);
  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 0) return { matched: null, did_you_mean: [] };
  return {
    matched: scored[0].l,
    did_you_mean: scored.slice(1, 3).map((x) => ({ slug: x.l.slug, name: x.l.name })),
  };
}

function dnChicagoNowParts(now: Date) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = f.formatToParts(now);
  const weekday = (parts.find((p) => p.type === "weekday")?.value ?? "").toLowerCase() as DiningHoursDay["day_of_week"];
  const hh = parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10);
  const mm = parseInt(parts.find((p) => p.type === "minute")?.value ?? "0", 10);
  return { day: weekday, totalMinutes: hh * 60 + mm };
}

function dnHmToMinutes(hm: string): number | null {
  const m = hm.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function dnComputeOpenStatus(location: DiningLocation, now: Date): DiningStatus {
  if (location.hours_by_day.length === 0) return "unknown";
  const { day, totalMinutes } = dnChicagoNowParts(now);
  const today = location.hours_by_day.find((d) => d.day_of_week === day);
  if (!today) return "unknown";
  if (today.closed || today.periods.length === 0) return "closed";
  for (const p of today.periods) {
    const openM = dnHmToMinutes(p.open);
    const closeM = dnHmToMinutes(p.close);
    if (openM === null || closeM === null) continue;
    if (totalMinutes >= openM && totalMinutes < closeM) {
      if (closeM - totalMinutes <= 30) return { status: "closes_at", at: p.close };
      return "open";
    }
    if (totalMinutes < openM) return { status: "opens_at", at: p.open };
  }
  return "closed";
}

// ---- Helpers ----------------------------------------------------------------

function findPolicy(numberOrSlug?: string, url?: string): Policy | undefined {
  if (numberOrSlug) {
    const slug = numberOrSlug.replace(/\./g, "");
    return POLICIES.find((p) => p.number === numberOrSlug || p.slug === slug);
  }
  if (url) {
    return POLICIES.find((p) => p.landingUrl === url || p.pdfUrl === url);
  }
  return undefined;
}

function snippetFor(text: string, query: string, windowChars = 240): string {
  if (!text) return "";
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return text.slice(0, windowChars);
  const lower = text.toLowerCase();
  for (const q of qTokens) {
    const idx = lower.indexOf(q);
    if (idx >= 0) {
      const start = Math.max(0, idx - 60);
      const end = Math.min(text.length, idx + windowChars - 60);
      const prefix = start > 0 ? "…" : "";
      const suffix = end < text.length ? "…" : "";
      return `${prefix}${text.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`;
    }
  }
  return text.slice(0, windowChars).replace(/\s+/g, " ").trim() + (text.length > windowChars ? "…" : "");
}

// ---- Program matcher (inline mirror of src/online/matcher.ts) ---------------
// Re-implemented here because the Worker is a separate bundle. Keep these
// helpers and the dispatch cases below in sync with the stdio side.

const MAX_MATCHES_WORKER = 5;

interface MatcherProfileWorker {
  career_goal?: string;
  level_preference?: DegreeLevel;
  budget_usd?: number;
  time_budget_months?: number;
  state?: string;
  estimated_credits?: number;
  include_application_fee?: boolean;
}

interface CostEstimateWorker {
  slug: string;
  name: string;
  credits_used: number;
  credits_source: "user_supplied" | "default_master_30" | "default_bachelor_120" | "default_doctoral_60" | "default_certificate_30";
  per_credit_usd: number | null;
  instructional_fee_per_credit_usd: number | null;
  application_fee_usd: number | null;
  application_fee_included: boolean;
  tuition_total_usd: number | null;
  instructional_fee_total_usd: number | null;
  total_usd: number | null;
  notes: string[];
  source_url: string;
  raw_prose: string;
}

interface MatchedProgramWorker {
  slug: string;
  name: string;
  degree_level: DegreeLevel;
  fit_score: number;
  fit_reasons: string[];
  application_deadline_next: OnlineApplicationDeadline | null;
  primary_contact_name: string | null;
  primary_contact_email: string | null;
  estimated_total_usd: number | null;
  estimated_total_credits: number | null;
  state_authorization_flag: "ok" | "unknown" | "check_state_authorization_page";
  url: string;
}

interface StateAuthorizationWorker {
  authorized_states: string[];
}

function defaultCreditsForWorker(level: DegreeLevel): { credits: number; source: CostEstimateWorker["credits_source"] } {
  switch (level) {
    case "bachelor":     return { credits: 120, source: "default_bachelor_120" };
    case "doctoral":     return { credits: 60,  source: "default_doctoral_60" };
    case "certificate":  return { credits: 30,  source: "default_certificate_30" };
    default:             return { credits: 30,  source: "default_master_30" };
  }
}

function estimateCostWorker(
  program: OnlineProgram,
  credits: number | null,
  includeApplicationFee: boolean,
): CostEstimateWorker {
  if (credits !== null && credits < 0) throw new Error("credits must be >= 0");
  const notes: string[] = [];
  const used = credits === null
    ? defaultCreditsForWorker(program.degree_level)
    : { credits, source: "user_supplied" as const };
  const perCredit = program.tuition.per_credit_usd;
  const instructional = program.tuition.instructional_fee_per_credit_usd;
  const applicationFee = program.tuition.application_fee_domestic_usd;
  const tuitionTotal = perCredit !== null ? perCredit * used.credits : null;
  const instructionalTotal = instructional !== null ? instructional * used.credits : null;
  if (perCredit === null) notes.push("per_credit_usd missing on this program's page — total cannot be computed");
  if (instructional === null) notes.push("instructional_fee_per_credit_usd missing — component omitted from total");
  if (credits === null) notes.push(`credits not supplied; defaulted to ${used.credits} for ${program.degree_level} programs`);
  let total: number | null = null;
  if (tuitionTotal !== null) {
    total = tuitionTotal + (instructionalTotal ?? 0);
    if (includeApplicationFee && applicationFee !== null) total += applicationFee;
  }
  return {
    slug: program.slug,
    name: program.name,
    credits_used: used.credits,
    credits_source: used.source,
    per_credit_usd: perCredit,
    instructional_fee_per_credit_usd: instructional,
    application_fee_usd: applicationFee,
    application_fee_included: includeApplicationFee && applicationFee !== null,
    tuition_total_usd: tuitionTotal,
    instructional_fee_total_usd: instructionalTotal,
    total_usd: total,
    notes,
    source_url: program.url,
    raw_prose: program.tuition.raw_prose,
  };
}

const MATCHER_TOKEN_SPLIT_WORKER = /[\s\-_/.,;:()\[\]{}!?"'`<>|@#$%^&*=+]+/;
function matcherTokenizeWorker(s: string): string[] {
  return s.normalize("NFKC").toLowerCase().split(MATCHER_TOKEN_SPLIT_WORKER).filter((t) => t.length > 0);
}

function rankProgramsWorker(
  programs: OnlineProgram[],
  profile: MatcherProfileWorker,
  stateAuth: StateAuthorizationWorker | null,
): MatchedProgramWorker[] {
  const candidates = profile.level_preference
    ? programs.filter((p) => p.degree_level === profile.level_preference)
    : programs;
  const goalTokens = profile.career_goal ? new Set(matcherTokenizeWorker(profile.career_goal)) : null;
  const includeAppFee = profile.include_application_fee ?? false;
  const scored = candidates.map((p) => {
    const reasons: string[] = [];
    let score = 0;
    if (goalTokens && goalTokens.size > 0) {
      const haystack = new Set([...matcherTokenizeWorker(p.name), ...matcherTokenizeWorker(p.short_description)]);
      let hits = 0;
      for (const t of goalTokens) if (haystack.has(t)) hits++;
      const goalScore = Math.min(60, (hits / goalTokens.size) * 60);
      score += goalScore;
      if (hits > 0) reasons.push(`matches career_goal tokens (${hits}/${goalTokens.size})`);
    } else {
      score += 30;
    }
    const cost = estimateCostWorker(p, profile.estimated_credits ?? null, includeAppFee);
    if (profile.budget_usd !== undefined && cost.total_usd !== null) {
      if (cost.total_usd <= profile.budget_usd) {
        score += 30;
        reasons.push(`within budget: $${cost.total_usd.toLocaleString()} <= $${profile.budget_usd.toLocaleString()}`);
      } else {
        const overshoot = (cost.total_usd - profile.budget_usd) / profile.budget_usd;
        score += Math.max(-30, 30 - overshoot * 60);
        reasons.push(`over budget: $${cost.total_usd.toLocaleString()} > $${profile.budget_usd.toLocaleString()}`);
      }
    } else {
      score += 15;
    }
    if (profile.time_budget_months !== undefined) {
      if (p.degree_level === "doctoral" && profile.time_budget_months < 36) score -= 10;
      else if (p.degree_level === "bachelor" && profile.time_budget_months < 24) score -= 5;
      else { score += 10; reasons.push(`level fits time budget (${profile.time_budget_months}mo)`); }
    } else {
      score += 5;
    }
    let stateFlag: MatchedProgramWorker["state_authorization_flag"] = "unknown";
    if (profile.state) {
      if (!stateAuth) {
        stateFlag = "unknown";
      } else if (stateAuth.authorized_states.includes(profile.state.toUpperCase())) {
        stateFlag = "ok";
        reasons.push(`state ${profile.state.toUpperCase()} in authorized list`);
      } else {
        stateFlag = "check_state_authorization_page";
        reasons.push(`state ${profile.state.toUpperCase()} not in authorized list — confirm via state-authorization page`);
      }
    }
    const primary = p.contacts[0] ?? null;
    const nextDeadline = p.application_deadlines[0] ?? null;
    return {
      slug: p.slug,
      name: p.name,
      degree_level: p.degree_level,
      fit_score: Math.max(0, Math.min(100, Math.round(score))),
      fit_reasons: reasons,
      application_deadline_next: nextDeadline,
      primary_contact_name: primary?.name ?? null,
      primary_contact_email: primary?.email ?? null,
      estimated_total_usd: cost.total_usd,
      estimated_total_credits: cost.credits_used,
      state_authorization_flag: stateFlag,
      url: p.url,
    } as MatchedProgramWorker;
  });
  scored.sort((a, b) => b.fit_score - a.fit_score);
  return scored.slice(0, MAX_MATCHES_WORKER);
}

const US_STATE_RE_WORKER = /\b([A-Z]{2})\b/g;
const ALL_50_WORKER: ReadonlySet<string> = new Set(["AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","DC"]);

function parseStateAuthorizationWorker(): StateAuthorizationWorker | null {
  const pages = ONLINE?.info_pages ?? [];
  const page = pages.find((p) => p.slug === "state-authorization");
  if (!page) return null;
  const matches = new Set<string>();
  for (const m of page.body_markdown.matchAll(US_STATE_RE_WORKER)) {
    if (ALL_50_WORKER.has(m[1])) matches.add(m[1]);
  }
  if (matches.size === 0) return null;
  return { authorized_states: [...matches] };
}

// ---- Semester planner (inline mirror of src/courses/planner.ts) ------------
// Re-implemented in the worker bundle because it has no shared modules with
// stdio. Keep these helpers in sync with msstate-policies/src/courses/planner.ts.

const PLAN_DEPT_RE = /^[A-Z]{2,4}$/;
// v1.2.8 (defect #3): tightened from 80 → 30 to keep the 5-deep enumeration
// under the Cloudflare Workers CPU budget. C(30,5) = 142,506 tuples vs
// C(80,5) ≈ 24M. Deterministic pre-sort in generateBundlesWorker ensures
// the truncation is reproducible. KEEP IN SYNC with msstate-policies/src/courses/planner.ts.
const PLAN_MAX_CANDIDATE_POOL = 30;
const PLAN_MAX_BUNDLES = 3;

interface PlanCandidateCourseWorker {
  code: string;
  title: string;
  hours: number | string;
  prereq_summary: string | null;
  prereq_parse_warnings: string[];   // PrereqWarning[]
  source_url: string;
}

interface PlanCandidateWorker {
  bundle_id: string;
  bundle_label: string;
  courses: PlanCandidateCourseWorker[];
  total_credit_hours: number;
  string_hours_count: number;
  score: number;
  notes: string[];
}

interface SemesterPlanResultWorker {
  department: string;
  completed_courses_normalized: string[];
  target_credits_min: number;
  target_credits_max: number;
  candidates: PlanCandidateWorker[];
  candidate_pool_size: number;
  notes: string[];
}

function normalizePlanWorker(code: string): string {
  return (code ?? "").toUpperCase().trim().replace(/\s+/g, " ");
}

function prereqsSatisfiedWorker(course: Course, completedNorm: Set<string>): boolean {
  const p = course.prereqs;
  if (!p) return true;
  if (p.required_courses.length === 0 && p.non_course.length === 0) return true;
  if (p.non_course.length > 0) return false;
  const reqs = p.required_courses.map(normalizePlanWorker);
  const logic = p.logic ?? "and";
  if (logic === "or") return reqs.some((r) => completedNorm.has(r));
  return reqs.every((r) => completedNorm.has(r));
}

function filterCandidateCoursesWorker(
  dept: string,
  completedNorm: Set<string>,
  focusKeyword: string | undefined,
  level: "undergraduate" | "graduate" | undefined,
): Course[] {
  if (!COURSES) return [];
  const deptUpper = dept.toUpperCase().trim();
  if (!PLAN_DEPT_RE.test(deptUpper)) throw new Error("department must be 2-4 letters");
  const keyword = focusKeyword?.toLowerCase().trim() || null;
  const out: Course[] = [];
  for (const c of Object.values(COURSES.records)) {
    if (!c.code.startsWith(deptUpper + " ")) continue;
    if (completedNorm.has(c.code)) continue;
    if (level && c.level !== level) continue;
    if (keyword) {
      const hay = `${c.title} ${c.description}`.toLowerCase();
      if (!hay.includes(keyword)) continue;
    }
    if (!prereqsSatisfiedWorker(c, completedNorm)) continue;
    out.push(c);
  }
  return out;
}

function planCourseHours(h: number | string): number {
  return typeof h === "number" ? h : 0;
}

function planToCandidateCourse(c: Course): PlanCandidateCourseWorker {
  return {
    code: c.code,
    title: c.title,
    hours: c.hours,
    prereq_summary: c.prereq_summary ?? null,
    prereq_parse_warnings: (c.prereqs?.parse_warnings ?? []) as string[],
    source_url: c.source_url,
  };
}

function generateBundlesWorker(
  candidates: Course[],
  minCr: number,
  maxCr: number,
): PlanCandidateWorker[] {
  if (minCr < 0 || maxCr < minCr) return [];
  // v1.2.8: deterministic pre-sort by (a) numeric-hours present first (so
  // string-hours courses don't fill the truncation), (b) lower course
  // number first (intro courses preferred for sub-pools), (c) code
  // tiebreaker — so MAX_CANDIDATE_POOL truncation is reproducible.
  // KEEP IN SYNC with msstate-policies/src/courses/planner.ts generateBundles.
  const sortedCandidatesWorker = [...candidates].sort((a, b) => {
    const aN = typeof a.hours === "number" ? 0 : 1;
    const bN = typeof b.hours === "number" ? 0 : 1;
    if (aN !== bN) return aN - bN;
    const aNum = parseInt(a.code.replace(/\D+/g, ""), 10) || 9999;
    const bNum = parseInt(b.code.replace(/\D+/g, ""), 10) || 9999;
    if (aNum !== bNum) return aNum - bNum;
    return a.code.localeCompare(b.code);
  });
  const pool = sortedCandidatesWorker.slice(0, PLAN_MAX_CANDIDATE_POOL);
  const bundles = new Map<string, { courses: Course[]; total: number; stringCount: number }>();
  const N = pool.length;

  function tryAdd(items: Course[]) {
    const total = items.reduce((s, c) => s + planCourseHours(c.hours), 0);
    if (total < minCr || total > maxCr) return;
    const stringCount = items.filter((c) => typeof c.hours !== "number").length;
    const codes = items.map((c) => c.code).sort();
    const key = codes.join(",");
    if (!bundles.has(key)) bundles.set(key, { courses: items, total, stringCount });
  }

  for (let i = 0; i < N; i++) tryAdd([pool[i]]);
  // Bundle size is structurally capped at 5 by the loop depth below.
  // Changing the cap requires adding/removing loop levels.
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      tryAdd([pool[i], pool[j]]);
      for (let k = j + 1; k < N; k++) {
        tryAdd([pool[i], pool[j], pool[k]]);
        for (let l = k + 1; l < N; l++) {
          tryAdd([pool[i], pool[j], pool[k], pool[l]]);
          for (let m = l + 1; m < N; m++) {
            tryAdd([pool[i], pool[j], pool[k], pool[l], pool[m]]);
          }
        }
      }
    }
  }

  const midpoint = (minCr + maxCr) / 2;
  const ranked = [...bundles.values()].map(({ courses, total, stringCount }) => {
    const distance = Math.abs(total - midpoint);
    const distinctDepts = new Set(courses.map((c) => c.code.split(" ")[0])).size;
    const score = Math.max(0, Math.round(100 - distance * 5 - stringCount * 5 + distinctDepts * 3));
    return { courses, total, stringCount, score };
  }).sort((a, b) => b.score - a.score);

  return ranked.slice(0, PLAN_MAX_BUNDLES).map((b, i) => ({
    bundle_id: ["core", "balanced", "stretch"][i] ?? `bundle-${i}`,
    bundle_label: ["Core load", "Balanced load", "Stretch load"][i] ?? `Bundle ${i + 1}`,
    courses: b.courses.map(planToCandidateCourse),
    total_credit_hours: b.total,
    string_hours_count: b.stringCount,
    score: b.score,
    notes: b.stringCount > 0
      ? [`${b.stringCount} course(s) have variable credit hours — total assumes 0 for those; consult catalog.`]
      : [],
  }));
}

const PLAN_NON_GOAL_NOTES = [
  "Plan does NOT check live section / seat availability — catalog.msstate.edu does not publish term sections.",
  "Plan does NOT verify degree requirement coverage — required-for-major lists are not in the catalog corpus.",
  "Plan does NOT predict admission to restricted courses (e.g., major-restricted, instructor-permission).",
];

// ---- HR module (inline mirror of src/hr/) ----------------------------------
// Re-implemented here because the Worker is a separate bundle from
// msstate-policies/. Keep field/accessor names aligned with the worker's own
// corpus accessors. When updating the stdio HR module, mirror the changes here.

type HrScopeWorker = "benefits" | "retirement" | "onboarding" | "manager_resources" | "learn_grow" | "forms" | "about";
type HrFormCategoryWorker = "benefits" | "compensation" | "development" | "employment" | "student_affairs";
type HrFormFormatWorker = "pdf" | "workflow" | "external_vendor";

interface HrPageWorker { slug: string; scope: HrScopeWorker; title: string; url: string; body_markdown: string; retrieved_at: string; parse_warnings: string[]; }
interface HrFormWorker { name: string; category: HrFormCategoryWorker; url: string; format: HrFormFormatWorker; retrieved_at: string; }
interface HrContactWorker { name: string; title: string; email: string | null; phone: string | null; office: string; role_keywords: string[]; retrieved_at: string; }

interface HrServicesBlock {
  builtAt: string;
  source: string;
  pages: HrPageWorker[];
  forms: HrFormWorker[];
  contacts: HrContactWorker[];
  benefit_structured: { leave: unknown; retirement: unknown; holidays_ref: "university_holidays" };
  parse_warnings_summary: Record<string, number>;
}

const HR: HrServicesBlock | null =
  (corpus as unknown as { hr_services?: HrServicesBlock }).hr_services ?? null;

const HR_DISCLAIMER_WORKER =
  "HR benefits, forms, retirement plans, and contact details on hrm.msstate.edu can change between releases. Accrual rates, contribution percentages, and open-enrollment windows are particularly time-sensitive — verify against the source URL before relying on a specific figure for a financial or benefits decision. For personal balances and current enrollment, log in to Banner via my.msstate.edu.";

const HR_NON_GOAL_NOTES_WORKER = [
  "This tool returns the published benefits page content + structured highlights where extractable. It does NOT return personal balances (sick days used, retirement balance, current enrollment) — those live in Banner, log in at my.msstate.edu.",
  "Structured fields (leave accrual, retirement contribution %) are extracted from MSU's page at corpus-build time and may lag the live site. For financial / benefits decisions, verify against the source URL.",
  "This tool does NOT submit enrollment changes. Use the form / portal linked from the page to make changes.",
];

// BM25 over HrPageWorker — mirrors src/hr/search.ts indexHrPages + bm25SearchHrPages
const HR_TOKEN_SPLIT_W = /[\s\-_/.,;:()\[\]{}!?"'`<>|@#$%^&*=+]+/;
const HR_BM25_K1_W = 1.2;
const HR_BM25_B_W = 0.75;
const HR_FIELD_WEIGHTS_W = { title: 3, body: 1 };

function hrTokenize(s: string): string[] {
  return s.normalize("NFKC").toLowerCase().split(HR_TOKEN_SPLIT_W).filter((t) => t.length > 0);
}

interface IndexedHrDocWorker { row: HrPageWorker; titleTokens: string[]; bodyTokens: string[]; dl: number; }

let hrDocs: IndexedHrDocWorker[] = [];
let hrDf = new Map<string, number>();
let hrAvgLen = 0;
let hrIndexed = false;

function ensureHrIndexed(): void {
  if (hrIndexed) return;
  if (!HR) { hrIndexed = true; return; }
  hrDocs = HR.pages.map((row) => {
    const titleTokens = hrTokenize(row.title);
    const bodyTokens = hrTokenize(row.body_markdown);
    return { row, titleTokens, bodyTokens, dl: titleTokens.length + bodyTokens.length };
  });
  hrDf = new Map();
  let total = 0;
  for (const d of hrDocs) {
    total += d.dl;
    const seen = new Set<string>();
    for (const t of [...d.titleTokens, ...d.bodyTokens]) {
      if (seen.has(t)) continue;
      seen.add(t);
      hrDf.set(t, (hrDf.get(t) ?? 0) + 1);
    }
  }
  hrAvgLen = hrDocs.length > 0 ? total / hrDocs.length : 0;
  hrIndexed = true;
}

function hrIdf(token: string): number {
  const n = hrDocs.length;
  const dfi = hrDf.get(token) ?? 0;
  if (dfi === 0 || n === 0) return 0;
  return Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5));
}

function hrBm25Term(tf: number, dl: number, idfV: number): number {
  if (tf <= 0) return 0;
  const denom = tf + HR_BM25_K1_W * (1 - HR_BM25_B_W + (HR_BM25_B_W * dl) / (hrAvgLen || 1));
  return idfV * ((tf * (HR_BM25_K1_W + 1)) / denom);
}

function hrCountOf(token: string, arr: string[]): number {
  let c = 0;
  for (const t of arr) if (t === token) c++;
  return c;
}

function bm25SearchHrPagesWorker(query: string, k: number, scope: HrScopeWorker | "all"): { row: HrPageWorker; score: number }[] {
  ensureHrIndexed();
  const qTokens = hrTokenize(query);
  if (qTokens.length === 0) return [];
  const docs = scope === "all" ? hrDocs : hrDocs.filter((d) => d.row.scope === scope);
  const out: { row: HrPageWorker; score: number }[] = [];
  for (const d of docs) {
    let s = 0;
    for (const q of qTokens) {
      const idfQ = hrIdf(q);
      if (idfQ === 0) continue;
      s += HR_FIELD_WEIGHTS_W.title * hrBm25Term(hrCountOf(q, d.titleTokens), d.dl, idfQ);
      s += HR_FIELD_WEIGHTS_W.body * hrBm25Term(hrCountOf(q, d.bodyTokens), d.dl, idfQ);
    }
    if (s > 0) out.push({ row: d.row, score: s });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, Math.max(1, Math.min(k, out.length)));
}

function filterHrFormsWorker(req: { query?: string; category?: HrFormCategoryWorker | "all"; limit?: number }): { matches: HrFormWorker[]; total: number; filtered_total: number } {
  const forms = HR?.forms ?? [];
  let filtered = forms;
  if (req.category && req.category !== "all") filtered = filtered.filter((f) => f.category === req.category);
  if (req.query && req.query.trim().length > 0) {
    const q = req.query.trim().toLowerCase();
    filtered = filtered.filter((f) => f.name.toLowerCase().includes(q));
  }
  const limit = Math.max(1, Math.min(req.limit ?? 10, 50));
  return { matches: filtered.slice(0, limit), total: forms.length, filtered_total: filtered.length };
}

function hrTrigrams(s: string): Set<string> {
  const padded = ` ${s.toLowerCase()} `;
  const out = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) out.add(padded.slice(i, i + 3));
  return out;
}

function hrTrigramScore(a: string, b: string): number {
  const A = hrTrigrams(a);
  const B = hrTrigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const union = A.size + B.size - inter;
  return union === 0 ? 0 : inter / union;
}

function resolveHrContactWorker(query: string): { matches: HrContactWorker[]; did_you_mean: string[] } {
  const contacts = HR?.contacts ?? [];
  const q = query.trim().toLowerCase();
  if (q.length === 0) return { matches: contacts.slice(0, 20), did_you_mean: [] };
  const direct: HrContactWorker[] = [];
  for (const c of contacts) {
    if (c.role_keywords.some((k) => k.toLowerCase() === q || k.toLowerCase().includes(q))) { direct.push(c); continue; }
    if (c.name.toLowerCase().includes(q)) { direct.push(c); continue; }
  }
  if (direct.length > 0) return { matches: direct, did_you_mean: [] };
  const scored = contacts.map((c) => ({ name: c.name, score: hrTrigramScore(q, c.name) }));
  scored.sort((a, b) => b.score - a.score);
  return { matches: [], did_you_mean: scored.filter((s) => s.score > 0.2).slice(0, 3).map((s) => s.name) };
}

const HR_BENEFIT_SLUG_BY_CATEGORY_W: Record<string, string> = {
  // KEEP IN SYNC with SLUG_BY_CATEGORY in src/tools/get_msu_hr_benefit.ts.
  // Five slugs were updated in the v1.2.6 follow-up (commit 4512f33) after
  // MSU reorganized hrm.msstate.edu and the old paths started returning 404.
  new_employee_forms: "benefits/new-employee",             // was benefits/new-employee-forms (404)
  insurance: "benefits/insurance",
  employee_perks: "benefits/perks",                        // was benefits/employee-perks (404)
  work_life_balance: "benefits/work-life-balance",
  leave: "benefits/leave",
  employee_assistance_program: "benefits/eap",             // was benefits/employee-assistance-program (404)
  tax_forms: "benefits/form-information",                  // was benefits/tax-forms (404; covers 1095-C/W-2)
  dual_career_program: "benefits/dual-career-program",
  employee_holidays: "benefits/employee-holidays",         // /benefits/holidays redirects here
  retirement: "retirement",
};

// ---- Citation router (inline mirror of src/citation/router.ts) -------------
// Re-implemented here because the Worker is a separate bundle from
// msstate-policies/. Keep the field/accessor names in this block aligned with
// the worker's own corpus accessors (POLICIES/CAL_ROWS/COURSES/EMERGENCY/
// TUITION/ONLINE/DINING and the bm25Search* / search* functions). When
// updating the stdio router (src/citation/router.ts), mirror the changes here.

type CitationDomain =
  | "policies"
  | "calendar"
  | "courses"
  | "emergency"
  | "tuition"
  | "online"
  | "dining"
  | "hr";

const CITATION_ALL_DOMAINS: readonly CitationDomain[] = [
  "policies", "calendar", "courses", "emergency", "tuition", "online", "dining", "hr",
];

interface CitationCard {
  claim: string;
  domain: CitationDomain | null;
  source_url: string | null;
  source_title: string | null;
  last_updated: string | null;
  snippet: string | null;
  confidence: "high" | "medium" | "low" | "none";
  reason: string;
}

interface CitSplitClaimsResult {
  claims: string[];        // truncated to MAX_CITATION_CLAIMS
  totalBeforeCap: number;  // pre-slice count, used by the tool to set truncated flag honestly
}

function citSplitClaims(text: string): CitSplitClaimsResult {
  if (!text || typeof text !== "string") return { claims: [], totalBeforeCap: 0 };
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return { claims: [], totalBeforeCap: 0 };
  const parts = normalized
    .split(/(?<=[.!?])\s+(?=[A-Z0-9$])/)
    .map((s) => s.replace(/[.!?]+$/, "").trim())
    .filter((s) => s.length > 0);
  const truncated = parts.map((s) => (s.length > MAX_CITATION_CLAIM_CHARS ? s.slice(0, MAX_CITATION_CLAIM_CHARS) : s));
  return { claims: truncated.slice(0, MAX_CITATION_CLAIMS), totalBeforeCap: truncated.length };
}

const CIT_COURSE_CODE_RE = /\b[A-Z]{3,4}\s\d{4}\b/;
const CIT_POLICY_OP_RE = /\b(OP|operating policy)\s*\d{2}\.\d{2,3}\b/i;
const CIT_DOLLAR_RE = /\$\s?\d/;
const CIT_MONTH_DAY_RE = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}\b/i;

const CIT_EMERGENCY_TERMS = new Set([
  "tornado", "fire", "shooter", "active shooter", "lockdown", "evacuation",
  "refuge", "weather warning", "emergency", "msu pd", "911",
]);
const CIT_TUITION_TERMS = new Set([
  "tuition", "fee", "fees", "credit hour", "per credit", "in-state", "out-of-state",
  "resident", "non-resident", "scholarship", "billing",
]);
const CIT_ONLINE_TERMS = new Set([
  "online program", "online mba", "online bachelor", "online master",
  "online certificate", "online doctoral", "online application", "online deadline",
  "msu online",
]);
const CIT_DINING_TERMS = new Set([
  "dining", "cafeteria", "restaurant", "perry cafeteria", "chick-fil-a", "starbucks",
  "lunch", "breakfast", "dinner", "meal plan",
]);
const CIT_CALENDAR_TERMS = new Set([
  "registration", "drop deadline", "add deadline", "spring break", "fall break",
  "thanksgiving", "winter break", "commencement", "finals", "exam schedule",
  "holiday", "first day of class", "last day of class",
]);

const CIT_HR_TERMS = new Set([
  // Benefits + leave
  "fmla", "sick leave", "annual leave", "vacation accrual", "leave accrual",
  "open enrollment", "benefits coordinator", "benefits enrollment", "employee perks",
  "tuition assistance", "employee assistance", "eap",
  // Retirement
  "retirement", "pers", "orp", "tiaa-cref", "403(b)", "403b",
  // Payroll-process forms
  "w-4", "w-2", "1095-c", "i-9", "direct deposit",
  // Compensation / position lifecycle
  "position refill", "performance appraisal", "annual review",
]);

function citLowerWords(s: string): Set<string> {
  return new Set(
    s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1),
  );
}

function citAnyTermMatch(claim: string, terms: Set<string>): boolean {
  const lower = claim.toLowerCase();
  for (const t of terms) {
    if (t.includes(" ") ? lower.includes(t) : citLowerWords(claim).has(t)) return true;
  }
  return false;
}

function citRouteClaim(claim: string, hints: readonly string[] | undefined): CitationDomain | null {
  if (hints && hints.length > 0) {
    const valid = hints.filter((h): h is CitationDomain =>
      (CITATION_ALL_DOMAINS as readonly string[]).includes(h),
    );
    if (valid.length > 0) return valid[0];
  }
  if (CIT_POLICY_OP_RE.test(claim)) return "policies";
  if (CIT_COURSE_CODE_RE.test(claim)) return "courses";
  if (citAnyTermMatch(claim, CIT_EMERGENCY_TERMS)) return "emergency";
  // HR runs before online + tuition + calendar — keep stdio + worker in sync.
  if (citAnyTermMatch(claim, CIT_HR_TERMS)) return "hr";
  if (citAnyTermMatch(claim, CIT_ONLINE_TERMS)) return "online";
  if (CIT_DOLLAR_RE.test(claim) && citAnyTermMatch(claim, CIT_TUITION_TERMS)) return "tuition";
  if (CIT_MONTH_DAY_RE.test(claim) || citAnyTermMatch(claim, CIT_CALENDAR_TERMS)) return "calendar";
  if (citAnyTermMatch(claim, CIT_DINING_TERMS)) return "dining";
  if (citAnyTermMatch(claim, CIT_TUITION_TERMS)) return "tuition";
  return null;
}

const CIT_STOPWORDS = new Set([
  "the","a","an","of","for","to","in","on","at","is","are","was","were","be","been",
  "and","or","but","this","that","these","those","msu","msstate","mississippi","state",
  "university","i","it","its","you","your","not","no","yes","when","what","which","how",
]);

function citContentTokens(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of (s ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3) continue;
    if (CIT_STOPWORDS.has(w)) continue;
    out.add(w);
  }
  return out;
}

function citOverlapRatio(claim: string, rowText: string): number {
  const a = citContentTokens(claim);
  const b = citContentTokens(rowText);
  if (a.size === 0) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / a.size;
}

function citSnippet(text: string): string {
  if (!text) return "";
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length > CITATION_SNIPPET_MAX ? cleaned.slice(0, CITATION_SNIPPET_MAX) + "…" : cleaned;
}

function citNone(claim: string, domain: CitationDomain | null, reason: string): CitationCard {
  return {
    claim, domain, source_url: null, source_title: null, last_updated: null,
    snippet: null, confidence: "none", reason,
  };
}

function citSearchOnline(claim: string): CitationCard {
  if (!ONLINE) return citNone(claim, "online", "online corpus not loaded");
  const hits = onlSearchInfo(claim, 1, "all");
  if (hits.length === 0) return citNone(claim, "online", "no BM25 hit in info pages");
  const top = hits[0];
  const conf = top.score > 5 ? "high" : top.score > 2 ? "medium" : "low";
  return {
    claim, domain: "online",
    source_url: top.row.url, source_title: top.row.title,
    last_updated: ONLINE.builtAt, snippet: citSnippet(top.row.body_markdown),
    confidence: conf, reason: `BM25 match in info_pages (score=${top.score.toFixed(2)})`,
  };
}

function citSearchPolicies(claim: string): CitationCard {
  const opMatch = claim.match(/\b(?:OP|operating policy)\s*(\d{2}\.\d{2,3})\b/i);
  if (opMatch) {
    const policy = findPolicy(opMatch[1]);
    if (policy) {
      return {
        claim, domain: "policies", source_url: policy.landingUrl,
        source_title: policy.title,
        last_updated: policy.effectiveDate ?? null,
        snippet: citSnippet(policy.text ?? ""), confidence: "high",
        reason: `direct OP reference to ${opMatch[1]}`,
      };
    }
    return citNone(claim, "policies", `OP ${opMatch[1]} not in worker corpus snapshot`);
  }
  const hits = bm25Search(claim, 1);
  if (hits.length === 0) return citNone(claim, "policies", "no policy index hit");
  const top = hits[0];
  return {
    claim, domain: "policies", source_url: top.policy.landingUrl,
    source_title: top.policy.title,
    last_updated: top.policy.effectiveDate ?? null,
    snippet: citSnippet(top.policy.text ?? ""), confidence: "medium",
    reason: `policy index BM25 match (score=${top.score.toFixed(2)})`,
  };
}

function citSearchCalendar(claim: string): CitationCard {
  const hits = bm25SearchCalendars(claim, 1);
  if (!hits || hits.length === 0) return citNone(claim, "calendar", "no calendar row matched");
  const row = hits[0].row;
  const rowText = `${row.event ?? ""} ${row.term ?? ""} ${row.description ?? ""}`;
  const ratio = citOverlapRatio(claim, rowText);
  const conf: "high" | "medium" | "low" =
    ratio >= 0.5 ? "high" : ratio >= 0.25 ? "medium" : "low";
  const dateText = row.end && row.end !== row.start ? `${row.start} → ${row.end}` : row.start;
  return {
    claim, domain: "calendar", source_url: row.source_url ?? null,
    source_title: row.event ?? row.source,
    last_updated: row.retrieved_at ?? null,
    snippet: citSnippet(`${row.event} (${dateText})${row.description ? ": " + row.description : ""}`),
    confidence: conf,
    reason: `calendar match (source=${row.source}, score=${hits[0].score.toFixed(2)}, overlap=${ratio.toFixed(2)})`,
  };
}

function citSearchCourses(claim: string): CitationCard {
  const m = claim.match(/\b([A-Z]{3,4})\s(\d{4})\b/);
  if (!m) return citNone(claim, "courses", "no course-code regex match in claim");
  const code = `${m[1]} ${m[2]}`;
  const course = getCourse(code);
  if (!course) return citNone(claim, "courses", `course ${code} not in catalog corpus`);
  const rowText = `${course.code} ${course.title} ${course.description ?? ""}`;
  const ratio = citOverlapRatio(claim, rowText);
  const conf: "high" | "medium" | "low" =
    ratio >= 0.3 ? "high" : ratio >= 0.1 ? "medium" : "low";
  return {
    claim, domain: "courses", source_url: course.source_url,
    source_title: `${course.code}: ${course.title}`,
    last_updated: COURSES?.scraped_at ?? null,
    snippet: citSnippet(course.description),
    confidence: conf,
    reason: `exact course-code match on ${code} (overlap=${ratio.toFixed(2)})`,
  };
}

function citSearchEmergency(claim: string): CitationCard {
  if (!EMERGENCY) return citNone(claim, "emergency", "emergency corpus not loaded");
  const claimLower = claim.toLowerCase();
  const guideline = EMERGENCY.guidelines.find((g) => claimLower.includes(g.slug.replace(/-/g, " ")));
  if (!guideline) return citNone(claim, "emergency", "no slug match in emergency guidelines");
  const ratio = citOverlapRatio(claim, `${guideline.title} ${guideline.body_markdown}`);
  const conf: "high" | "medium" | "low" =
    ratio >= 0.3 ? "high" : ratio >= 0.1 ? "medium" : "low";
  return {
    claim, domain: "emergency", source_url: guideline.url, source_title: guideline.title,
    last_updated: EMERGENCY.builtAt ?? null,
    snippet: citSnippet(guideline.body_markdown), confidence: conf,
    reason: `slug match in emergency guideline (${guideline.slug}, overlap=${ratio.toFixed(2)})`,
  };
}

function citSearchTuition(claim: string): CitationCard {
  if (!TUITION) return citNone(claim, "tuition", "tuition corpus not loaded");
  const tokens = claim.toLowerCase().split(/\W+/).filter((t) => t.length > 4);
  const faq = TUITION.faq_rows.find((r) =>
    tokens.some((t) => r.question.toLowerCase().includes(t)),
  );
  if (faq) {
    return {
      claim, domain: "tuition", source_url: faq.source_url, source_title: faq.question,
      last_updated: TUITION.builtAt ?? null,
      snippet: citSnippet(faq.answer), confidence: "medium",
      reason: "tuition FAQ token-overlap match",
    };
  }
  return citNone(claim, "tuition", "no tuition FAQ token match");
}

function citSearchDining(claim: string): CitationCard {
  if (!DINING) return citNone(claim, "dining", "dining corpus not loaded");
  const claimLower = claim.toLowerCase();
  const loc = DINING.locations.find((l) => claimLower.includes(l.name.toLowerCase()));
  if (!loc) return citNone(claim, "dining", "no dining-location name found in claim");
  const ratio = citOverlapRatio(claim, `${loc.name} ${loc.hours_raw_text ?? ""}`);
  const conf: "high" | "medium" | "low" =
    ratio >= 0.3 ? "high" : ratio >= 0.1 ? "medium" : "low";
  return {
    claim, domain: "dining", source_url: loc.url, source_title: loc.name,
    last_updated: DINING.builtAt ?? null,
    snippet: citSnippet(loc.hours_raw_text ?? ""), confidence: conf,
    reason: `dining-location name match (${loc.slug}, overlap=${ratio.toFixed(2)})`,
  };
}

function citSearchHr(claim: string): CitationCard {
  if (!HR) return citNone(claim, "hr", "hr corpus not loaded");
  const hits = bm25SearchHrPagesWorker(claim, 1, "all");
  if (hits.length === 0) return citNone(claim, "hr", "no BM25 hit in HR pages");
  const top = hits[0];
  const conf = top.score > 5 ? "high" : top.score > 2 ? "medium" : "low";
  return {
    claim, domain: "hr",
    source_url: top.row.url, source_title: top.row.title,
    last_updated: HR.builtAt ?? null, snippet: citSnippet(top.row.body_markdown),
    confidence: conf, reason: `BM25 match in HR pages (score=${top.score.toFixed(2)}, scope=${top.row.scope})`,
  };
}

function citSearchInDomain(claim: string, domain: CitationDomain): CitationCard {
  switch (domain) {
    case "online":    return citSearchOnline(claim);
    case "policies":  return citSearchPolicies(claim);
    case "calendar":  return citSearchCalendar(claim);
    case "courses":   return citSearchCourses(claim);
    case "emergency": return citSearchEmergency(claim);
    case "tuition":   return citSearchTuition(claim);
    case "dining":    return citSearchDining(claim);
    case "hr":        return citSearchHr(claim);
  }
}

// ---- MCP tool definitions ---------------------------------------------------

const TOOLS = [
  {
    name: "search_policies",
    description:
      "Search Mississippi State University Operating Policies by keyword. Returns policy numbers + titles + URLs + match snippets, ranked by relevance. Use this when the user asks about a topic and you need to find which policies apply. For one-shot natural-language questions ('what's the rule on X?'), prefer `chain_find_relevant_policies` instead, which fetches full bodies in one call.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query." },
        limit: { type: "integer", description: "Maximum results (default 10).", default: 10 },
      },
      required: ["query"],
    },
  },
  {
    name: "get_policy",
    description:
      "Fetch the full text of one MSU Operating Policy by number (e.g. '91.100') or URL. Returns policy text from the official PDF, plus effective/revised dates and responsible office. Use after `search_policies` to read a specific policy in full.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "string", description: "Policy number, e.g. '91.100'." },
        url: { type: "string", description: "Policy URL (alternative to number)." },
      },
    },
  },
  {
    name: "chain_find_relevant_policies",
    description:
      "One-call workflow for natural-language MSU policy questions ('what are the rules on amnesty?', 'what's the policy on withdrawal?'). Returns the full text of the top-k most relevant MSU Operating Policies. RULES for answering: (1) Use ONLY the returned text — do not draw on outside knowledge. (2) For any normative claim ('the policy says X', 'you must Y', deadlines, eligibility criteria, dollar amounts, exceptions), QUOTE VERBATIM from the policy text in quotation marks and cite the OP number + URL. Do not paraphrase load-bearing language. (3) If the returned policies don't clearly answer the question, say so plainly and recommend contacting the responsible office; do NOT extrapolate. (4) Always include the `retrievedAt` timestamp and the canonical landing URL so the user can verify.",
    inputSchema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "Natural-language MSU policy question.",
        },
        k: {
          type: "integer",
          description: "How many top policies to fetch in full. Default 2 keeps response under ~16k tokens.",
          default: 2,
          minimum: 1,
          maximum: 5,
        },
      },
      required: ["question"],
    },
  },
  {
    name: "cite_policy",
    description:
      "Format a citation string for an MSU Operating Policy by number. Use when you need a clean reference for an answer.",
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "string", description: "Policy number, e.g. '91.100'." },
        style: {
          type: "string",
          enum: ["short", "full"],
          default: "short",
          description: "'short' = OP NN.NN (Title); 'full' = full citation with date + URL.",
        },
      },
      required: ["number"],
    },
  },
  {
    name: "find_msu_date",
    description:
      "Answer natural-language questions about Mississippi State University academic dates, financial-aid deadlines, university holidays, residence-life milestones, and graduate-school deadlines. Returns up to 10 matching calendar rows ranked by relevance, plus up to 3 academic-calendar fallback rows when a term is mentioned and the primary source has limited coverage.\n\nEach row has:\n- `start`, `end` — ISO dates (YYYY-MM-DD).\n- `event`, `term`, `description` — what happened and when.\n- `source`, `source_url` — which calendar and the canonical msstate.edu URL.\n- `citation` — a pre-formatted markdown link. You MUST include this verbatim in your final answer for every row you reference. Do not paraphrase or omit it. Format: `[Event, Term](url)`.\n- `fallback` (optional) — if true, this row came from the academic-calendar fallback because the user's primary source didn't have data for the mentioned term. Surface this explicitly: \"Your primary source doesn't list this date for that term, but the academic calendar shows…\"\n\nRULES:\n1. Use ONLY the returned rows. Do not invent dates or draw on outside knowledge.\n2. Quote the date verbatim. Always include the `citation` field as a clickable link.\n3. If the user's question does NOT specify a year/term and multiple year-versions of an event exist (e.g., Spring Break 2026 and Spring Break 2027), present ALL of them year-by-year with each one's citation.\n4. If matches is empty or no row clearly answers the question, say so plainly; do not extrapolate.\n5. Surface the row's `retrieved_at` and `corpus_built_at` when accuracy is at stake.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Natural-language MSU date question." },
      },
      required: ["q"],
    },
  },
  {
    name: "get_msu_calendar",
    description:
      "Return the raw rows for one MSU calendar source. `source` is one of: academic_calendar, exam_schedule, university_holidays, grad_school_calendar, sfa_financial_aid, housing. Optional `term` filter matches via case-insensitive substring (e.g. 'Fall 2026', '2026', 'fall'). Each row has a pre-formatted `citation` markdown link — include it verbatim when surfacing any specific date to the user.",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          enum: [
            "academic_calendar",
            "exam_schedule",
            "university_holidays",
            "grad_school_calendar",
            "sfa_financial_aid",
            "housing",
          ],
        },
        term: { type: "string", description: "Optional term filter." },
      },
      required: ["source"],
    },
  },
  {
    name: "search_msu_courses",
    description:
      "Fuzzy-search the MSU course catalog by code, title, or description (BM25). Returns a ranked list of `{ code, title, hours, dept, level, score }`. Use this when the student doesn't know the exact course code (e.g., 'what's MSU's networking class?'). All content sourced from catalog.msstate.edu.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Natural-language query." },
        limit: { type: "integer", description: "Maximum results (default 10).", default: 10 },
      },
      required: ["q"],
    },
  },
  {
    name: "get_msu_course",
    description:
      "Fetch one course's full record from the MSU catalog: title, hours, level, description, semester offered, prereqs (with structured course-codes + raw prose), coreqs, cross-listed equivalents, source URL. `code` is normalized to uppercase with single space (e.g. 'cse 4153' → 'CSE 4153'). Returns `{found:false, suggestions}` if unknown. Prereq fields `required_courses` and `raw_prose` are authoritative; `logic`, `min_grade`, `non_course` are best-effort parses of MSU's prose.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Course code, e.g. 'CSE 4153'." },
      },
      required: ["code"],
    },
  },
  {
    name: "get_msu_course_graph",
    description:
      "Walk the MSU course prereq DAG forward (`prereqs` — 'what do I need before X?') or reverse (`unlocks` — 'what does X unlock?'). Returns nodes + edges with depth, plus `truncated:true` if the walk hit the depth cap (default 5, max 10) or a cycle. Edge `logic`/`min_grade` come from the source course's prereq parse and are best-effort; `required_courses` (in the upstream nodes' raw records) is authoritative.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Root course code, e.g. 'CSE 4733'." },
        direction: {
          type: "string",
          enum: ["prereqs", "unlocks"],
          description: "'prereqs' walks forward (what's needed); 'unlocks' walks reverse (what this enables).",
        },
        depth: {
          type: "integer",
          description: "How many hops to traverse. Default 5; clamped to [1, 10].",
          minimum: 1,
          maximum: 10,
          default: 5,
        },
      },
      required: ["code", "direction"],
    },
  },
  {
    name: "plan_semester",
    description:
      "Catalog-only semester planner. Given a `department` (2-4 letter prefix like 'CSE' / 'MA' / 'ENGL') and the student's `completed_courses` (course codes), returns up to 3 candidate bundles of courses sized to the credit-hour window (default 12-18). " +
      "Each bundle's courses are prereq-validated against `completed_courses` (conservative AND on mixed/null logic; non_course gates like 'instructor permission' exclude the course). " +
      "Optional `focus_keyword` filters on title + description (e.g., 'algorithms'). Optional `level` restricts to undergraduate or graduate. " +
      "EXPLICIT NON-GOALS: this does NOT check live section / seat availability, does NOT verify degree requirement coverage, does NOT predict admission to restricted courses. Treat output as a starting point for advising, not a registration plan. Every response surfaces these limits in the `notes` field.",
    inputSchema: {
      type: "object",
      properties: {
        department: { type: "string", minLength: 2, maxLength: 4096, description: "2-4 letter dept prefix, case-insensitive" },
        completed_courses: { type: "array", items: { type: "string", maxLength: 4096 }, maxItems: 200, default: [] },
        target_credits_min: { type: "integer", minimum: 0, maximum: 30, default: 12 },
        target_credits_max: { type: "integer", minimum: 0, maximum: 30, default: 18 },
        focus_keyword: { type: "string", maxLength: 4096 },
        level: { type: "string", enum: ["undergraduate", "graduate"] },
      },
      required: ["department"],
    },
  },
  {
    name: "get_msu_emergency_guideline",
    description:
      "Look up MSU's published emergency guideline for a situation (tornado, fire, active shooter, etc.). Returns the guideline verbatim plus a 911 reminder. Every response leads with the disclaimer 'If this is a life-threatening emergency, call 911 now...'. `emergency_type` accepts a slug, an alias ('tornado', 'fire', 'shooter'), or free text — the resolver tries exact slug, then the curated alias map, then BM25. All content sourced from www.emergency.msstate.edu/guidelines.",
    inputSchema: {
      type: "object",
      properties: {
        emergency_type: { type: "string", description: "Emergency type — slug, alias, or free text." },
      },
      required: ["emergency_type"],
    },
  },
  {
    name: "list_msu_emergency_types",
    description:
      "List MSU's published emergency-guideline types (12 entries). Returns `{ slug, title, url }` for each. Every response leads with the 911 disclaimer. All content from www.emergency.msstate.edu/guidelines.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "find_msu_severe_weather_refuge",
    description:
      "Look up the published severe-weather refuge area for an MSU building. Returns `{ building, area, note }` rows from www.emergency.msstate.edu/refuge. SEVERE WEATHER ONLY — for fires use `get_msu_emergency_guideline(\"smoke-fire\")`; for active threats use `get_msu_emergency_guideline(\"violence\")`. Every response leads with the 911 disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        building_name: { type: "string", description: "Building name, fuzzy match." },
      },
      required: ["building_name"],
    },
  },
  {
    name: "get_msu_emergency_contacts",
    description:
      "Return MSU emergency-related phone contacts. `category` accepts: 'all' (default), 'emergency', 'campus', 'off_campus'. Every response leads with the 911 disclaimer. All numbers sourced from www.emergency.msstate.edu/refuge.",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          description: "all | emergency | campus | off_campus",
          default: "all",
        },
      },
    },
  },
  {
    name: "get_msu_tuition_rate",
    description: "Look up MSU tuition for a specific campus + level + residency + (optional) term + (optional) credit_hours. Returns matching rate rows verbatim with effective_term and a breakdown of line_items. Every response includes the disclaimer that rates are subject to change. Rules: campus=vetmed requires level=dvm; level=dvm requires campus=vetmed; campus=mgccc has no graduate program. Undergrad credit_hours buckets: 1-11 / 12-16. Grad: 1-8 / 9+. Hours >16 cap to 12-16. Source: controller.msstate.edu (4 campuses) + vetmed.msstate.edu/tuition.",
    inputSchema: {
      type: "object",
      properties: {
        campus: { type: "string", enum: ["starkville", "meridian", "mgccc", "online", "vetmed"] },
        level: { type: "string", enum: ["undergrad", "grad", "dvm"] },
        residency: { type: "string", enum: ["resident", "non_resident"] },
        term: { type: "string", enum: ["fall_spring", "winter", "summer", "annual"] },
        credit_hours: { type: "integer", minimum: 1, maximum: 30 },
      },
      required: ["campus", "level", "residency"],
    },
  },
  {
    name: "get_msu_enrollment_fees",
    description: "List MSU's per-college, per-program, and per-course/distance enrollment fees. `kind`: 'college' | 'program' | 'course_distance'. `filter` (optional): case-insensitive substring on the label. Every response carries the tuition disclaimer. Source: controller.msstate.edu/accountservices/tuition/other-enrollment-costs.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["college", "program", "course_distance"] },
        filter: { type: "string", description: "Substring filter, max 4096 chars" },
      },
      required: ["kind"],
    },
  },
  {
    name: "find_msu_tuition_faq",
    description: "Search MSU's tuition FAQ (controller.msstate.edu/accountservices/tuition/frequently-asked-questions) for a question. Returns top-k matching Q&A pairs verbatim. `q`: free-text. `k`: 1-10, default 3. Every response carries the tuition disclaimer. BM25.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Question text, max 4096 chars" },
        k: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["q"],
    },
  },
  {
    name: "list_msu_tuition_campuses",
    description: "List MSU's 5 published tuition campuses (starkville, meridian, mgccc, online, vetmed) with display name, levels_offered, rate_basis, and source URL. Use this to discover valid `campus` values before calling get_msu_tuition_rate.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_online_programs",
    description: "Browse / filter MSU's online programs from online.msstate.edu. Returns lightweight rows {slug, name, degree_level, short_description, url}; for full details follow up with get_online_program. `level` filters by degree level. `subject_keyword` is case-insensitive substring on name + short_description. `limit` (default 50, max 200) + `offset` paginate. Every response carries the online disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        level: { type: "string", enum: ["bachelor","master","specialist","doctoral","certificate","endorsement"] },
        subject_keyword: { type: "string", description: "Substring match, max 4096 chars" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        offset: { type: "integer", minimum: 0 },
      },
    },
  },
  {
    name: "get_online_program",
    description: "Fetch one online program's full record. Provide `slug` (e.g. 'mba', 'bsee') for direct lookup, OR `name_query` (e.g. 'online psychology bachelor') for fuzzy match. Exactly one required. When name_query routes via BM25, top-1 is in matched and next-2 in did_you_mean. Every response carries the online disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "URL-tail slug, max 4096 chars" },
        name_query: { type: "string", description: "Fuzzy name query, max 4096 chars" },
      },
    },
  },
  {
    name: "get_online_admissions_process",
    description: "Return MSU Online's admissions process sectioned by student type (undergraduate / graduate / transfer / readmit / international). Pass `student_type` for one section; omit for all five. Always returns shared_prelude + central_contact + application_fee_tiers + external_apply_urls. Carries the online disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        student_type: { type: "string", enum: ["undergraduate","graduate","transfer","readmit","international"] },
      },
    },
  },
  {
    name: "find_online_info",
    description: "BM25 search over MSU Online's support pages (state-authorization, military-assistance, orientation, faq, financial-matters) + the central staff directory. Use when the question isn't about a specific program or the general admissions process. `scope` pre-filters to one slug. Top-k matches with verbatim excerpt + full_body + source_url. Carries the online disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Free-text query, max 4096 chars" },
        k: { type: "integer", minimum: 1, maximum: 10 },
        scope: { type: "string", enum: ["all","state-authorization","military-assistance","orientation","faq","financial-matters","staff"] },
      },
      required: ["q"],
    },
  },
  {
    name: "list_programs_by_staff",
    description:
      "Look up the MSU Online programs a Center for Distance Education staff member is responsible for. " +
      "Query by email (preferred) or name (first, last, or full). Returns matching staff with full program portfolio + per-program role labels. " +
      "Ambiguous names surface ≥2 matches; no match returns did_you_mean closest names.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 4096, description: "Email or name." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "list_msu_dining_locations",
    description: "Browse / filter MSU's dining locations from the Touchpoint platform (dining.msstate.edu redirects there). Returns lightweight rows {slug, name, url, hours_today, status_now}. `open_now=true` filters to currently-open venues (uses America/Chicago). `name_substring` is case-insensitive substring on name + slug. `limit` (default 50, max 200) + `offset` paginate. Carries the dining disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        open_now: { type: "boolean" },
        name_substring: { type: "string", description: "Substring match, max 4096 chars" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        offset: { type: "integer", minimum: 0 },
      },
    },
  },
  {
    name: "get_msu_dining_hours",
    description: "Fetch one dining venue's full record (hours per day, today's meal periods, status_now in America/Chicago). Provide `slug` (e.g. 'perry-food-hall') for direct lookup, OR `name_query` (e.g. 'perry') for fuzzy match. Exactly one required. Top-1 in matched, next-2 in did_you_mean. Carries the dining disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "URL-tail slug, max 4096 chars" },
        name_query: { type: "string", description: "Fuzzy name query, max 4096 chars" },
      },
    },
  },
  {
    name: "match_online_program",
    description:
      "Rank MSU Online programs against a prospective-student profile. ALL fields optional — supply only what the user has stated. " +
      "`career_goal` (free text — keyword overlap vs. program name + short_description), " +
      "`level_preference` (HARD filter: bachelor / master / specialist / doctoral / certificate / endorsement), " +
      "`budget_usd` (soft cap — programs over budget score lower but still appear; see estimate_program_cost for breakdown), " +
      "`time_budget_months` (penalises doctoral < 36mo and bachelor < 24mo), " +
      "`state` (2-letter postal code; cross-referenced against the state-authorization info page when present), " +
      "`estimated_credits` (optional override for cost estimation; defaults per degree level), " +
      "`include_application_fee` (default false). " +
      "Returns up to 5 matches sorted by fit_score (0–100) with fit_reasons, estimated_total_usd, application_deadline_next, primary_contact_name/email, and state_authorization_flag (ok / unknown / check_state_authorization_page). " +
      "Does NOT predict admission probability — only ranks fit. Always carries the online disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        career_goal: { type: "string", description: "Free-text goal; max 4096 chars" },
        level_preference: { type: "string", enum: ["bachelor", "master", "specialist", "doctoral", "certificate", "endorsement"] },
        budget_usd: { type: "number", minimum: 0, maximum: 1000000 },
        time_budget_months: { type: "integer", minimum: 1, maximum: 120 },
        state: { type: "string", pattern: "^[A-Za-z]{2}$", description: "2-letter US postal code" },
        estimated_credits: { type: "integer", minimum: 0, maximum: 500 },
        include_application_fee: { type: "boolean" },
      },
    },
  },
  {
    name: "estimate_program_cost",
    description:
      "Estimate the total cost of an MSU Online program: per_credit × credits + per-credit instructional fee, optionally + application fee. " +
      "Provide `slug` (exact, from list_online_programs); `credits` (int 0–500) is OPTIONAL — when omitted, defaults to 30 (master/cert/specialist), 120 (bachelor), or 60 (doctoral). " +
      "MSU Online does NOT publish total required credits in a structured field for every program; for an exact number, consult the program page (raw_prose is included in the response). " +
      "`include_application_fee` defaults to false. " +
      "Response carries the online disclaimer, source_url, and any explanatory notes when fields are missing. " +
      "Out-of-state? MSU Online tuition is largely flat-rate; the published per_credit_usd is what applies to most residency cases.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Exact slug from list_online_programs; max 4096 chars" },
        credits: { type: "integer", minimum: 0, maximum: 500 },
        include_application_fee: { type: "boolean" },
      },
      required: ["slug"],
    },
  },
  {
    name: "citation_card",
    description:
      "Trust-surface meta-tool. Given an answer `text`, splits it into sentence-level claims and returns one citation card per claim — {claim, domain, source_url, source_title, last_updated, snippet, confidence}. " +
      "When the model produces an answer about MSU, call this tool with the answer text to attach receipts. Each card cites the canonical MSU page the claim came from, the last-updated timestamp from the corpus snapshot, and a confidence level. " +
      "`domain_hints` (optional) is an ordered list of domain preferences ('policies', 'calendar', 'courses', 'emergency', 'tuition', 'online', 'dining') applied to all claims, taking priority over the keyword router. " +
      "Cards with confidence='none' mean we could not trace the claim to an MSU source — present those claims as unverified to the user. NEVER fabricate a citation for a 'none' card. " +
      "Caps: input up to 8000 chars, up to 40 claims processed per call (the rest is truncated and flagged via claims_truncated).",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Answer text to split into claims; max 8000 chars." },
        domain_hints: {
          type: "array",
          description: "Optional ordered list of domain preferences applied before the router.",
          items: {
            type: "string",
            enum: ["policies", "calendar", "courses", "emergency", "tuition", "online", "dining", "hr"],
          },
        },
      },
      required: ["text"],
    },
  },
  {
    name: "find_msu_hr_info",
    description: "BM25 search across MSU HR pages (hrm.msstate.edu): benefits, retirement, onboarding, manager resources, learn & grow, forms-index, about. `scope` (optional) restricts to one section: 'benefits' / 'retirement' / 'onboarding' / 'manager_resources' / 'learn_grow' / 'forms' / 'about' / 'all' (default). `limit` (default 5, max 20). Returns top-k {page_title, snippet, url, last_updated, scope, score}. Carries the HR disclaimer. Use when the user's question doesn't map cleanly to a specific benefit or form (catch-all). For benefit pages with structured fields (leave, retirement), prefer get_msu_hr_benefit.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 4096 },
        scope: { type: "string", enum: ["benefits", "retirement", "onboarding", "manager_resources", "learn_grow", "forms", "about", "all"] },
        limit: { type: "integer", minimum: 1, maximum: 20 },
      },
      required: ["query"],
    },
  },
  {
    name: "find_msu_hr_form",
    description: "Search/filter over MSU HR's ~170 forms (hrm.msstate.edu/forms). `query` (optional) substring-matches the form name. `category` (optional) filters by one of: 'benefits' / 'compensation' / 'development' / 'employment' / 'student_affairs' / 'all' (default). `limit` (default 10, max 50). Returns top-k {form_name, category, url, format ('pdf' | 'workflow' | 'external_vendor'), retrieved_at}. 'external_vendor' formats link to third-party sites (CVS Caremark, Delta Dental, AFLAC, etc.) — the user is leaving msstate.edu. Carries the HR disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 4096 },
        category: { type: "string", enum: ["benefits", "compensation", "development", "employment", "student_affairs", "all"] },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: "get_msu_hr_benefit",
    description: "Get one MSU HR Benefits sub-page (or the retirement page) with hybrid output: page-level body for every category; structured fields layered on top for `leave` (accrual rates, FMLA eligibility), `retirement` (plan list with employer/employee %), and `employee_holidays` (pointer to the existing university_holidays calendar — use find_msu_date or get_msu_calendar for the actual list). Categories: new_employee_forms | insurance | employee_perks | work_life_balance | leave | employee_assistance_program | tax_forms | dual_career_program | employee_holidays | retirement. Returns {page, structured, related_forms, related_contacts, notes}. EXPLICIT NON-GOALS: does NOT return personal balances (Banner only), does NOT submit enrollment changes (use the linked form), does NOT advise on plan choice. Surfaced in every response's `notes` field.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["new_employee_forms", "insurance", "employee_perks", "work_life_balance", "leave", "employee_assistance_program", "tax_forms", "dual_career_program", "employee_holidays", "retirement"] },
      },
      required: ["category"],
    },
  },
  {
    name: "list_msu_hr_contacts",
    description: "Look up MSU HR staff by name substring OR role keyword. `query_or_role` (optional): substring on name, or exact role keyword (e.g., 'benefits_coordinator', 'payroll', 'talent_acquisition', 'leave_administrator', 'learn_grow', 'retirement', 'eap', 'onboarding', 'manager_resources'). If omitted, returns the directory paginated. `limit` default 20, max 50. Returns {matches: [{name, title, email, phone, office, role_keywords}], total, filtered_total, did_you_mean: string[]}. did_you_mean is populated via trigram similarity when no direct match is found. Carries the HR disclaimer.",
    inputSchema: {
      type: "object",
      properties: {
        query_or_role: { type: "string", maxLength: 4096 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: "health_check",
    description:
      "Inspect the Worker's corpus state. Returns counts, build timestamp, and runtime info. Visible to the LLM so it can apologize coherently if the corpus is stale or empty.",
    inputSchema: { type: "object", properties: {} },
  },
] as const;

// Allowlist of tool names we ourselves defined. Used to guard the telemetry
// write so that arbitrary caller-supplied strings can never reach AE.
const KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set(TOOLS.map((t) => t.name));

// ---- Tool handlers ----------------------------------------------------------

interface McpContent {
  type: "text";
  text: string;
}

interface McpToolResponse {
  content: McpContent[];
  isError?: boolean;
}

function jsonContent(obj: unknown): McpToolResponse {
  return { content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] };
}

function errorContent(message: string): McpToolResponse {
  return { content: [{ type: "text", text: message }], isError: true };
}

// Cap user-provided query/question strings before tokenize() runs over them.
// Rejecting at the boundary prevents a malicious caller from forcing the
// Worker to allocate hundreds of MB of token arrays from a megabyte-sized
// payload, which would push us past free-tier memory limits.
const MAX_QUERY_CHARS = 4096;

function tooLong(name: string, value: string): McpToolResponse {
  return errorContent(
    `${name} too long: ${value.length} chars (max ${MAX_QUERY_CHARS}). Refine the query.`,
  );
}

// ---- Telemetry (v1.2.0+) ---------------------------------------------------
// Anonymous aggregate only. See PRIVACY.md. NO IPs, NO payloads, NO user
// identifiers, NO sub-day timestamps. The country code from request.cf is
// bucketed before recording to prevent quasi-identification at small volumes.

interface TelemetryEnv {
  TELEMETRY?: AnalyticsEngineDataset;
  TELEMETRY_DISABLED?: string;
}

const EU_COUNTRIES: ReadonlySet<string> = new Set([
  // GB included post-Brexit for privacy bucketing — see PRIVACY.md §1.
  // Categorization choice (rough geographic signal), not a factual EU membership claim.
  "AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT",
  "LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","GB",
]);

function bucketCountry(raw: string | undefined | null): "US" | "NA-other" | "EU" | "Other" | "??" {
  if (!raw) return "??";
  if (raw === "US") return "US";
  if (raw === "CA" || raw === "MX") return "NA-other";
  if (EU_COUNTRIES.has(raw)) return "EU";
  return "Other";
}

/**
 * Fire-and-forget event recording. AnalyticsEngineDataset.writeDataPoint is
 * non-blocking by Cloudflare's contract — no Promise to await. We keep
 * recordEvent synchronous and swallow all errors so user requests are never
 * affected by telemetry failure.
 */
function recordEvent(
  env: TelemetryEnv,
  request: Request<unknown, IncomingRequestCfProperties>,
  toolName: string,
  ok: boolean,
): void {
  try {
    if (env.TELEMETRY_DISABLED === "1") return;
    if (!env.TELEMETRY) return;
    const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD UTC, day granularity only
    const country = request.cf?.country;
    const bucket = bucketCountry(country);
    env.TELEMETRY.writeDataPoint({
      blobs: [toolName, bucket],
      doubles: [ok ? 1 : 0],
      indexes: [date],
    });
  } catch {
    // Telemetry failure is never propagated.
  }
}

function buildCalendarNotes(
  matches: Array<{ event: string; term?: string }>,
  fallbackTriggered: boolean,
  term: string | null,
): string {
  const modeNote = "BM25 with synonyms";
  if (matches.length === 0) {
    return `No MSU calendar row matched this query. ${modeNote}. Try a more specific phrasing or check the source calendar directly.`;
  }
  if (fallbackTriggered && term) {
    return `Surfaced academic_calendar rows for ${term} as fallback — if your primary source didn't have this term, the academic calendar is authoritative for term-boundary dates. ${modeNote}.`;
  }
  const byStem = new Map<string, Set<string>>();
  for (const m of matches) {
    const firstWord = m.event.split(/\s+/).filter((w) => !/^(the|a|an|of|for|to|in|on|at)$/i.test(w))[0] ?? m.event;
    const stem = firstWord.toLowerCase();
    if (!byStem.has(stem)) byStem.set(stem, new Set());
    if (m.term) byStem.get(stem)!.add(m.term);
  }
  const multiYearStems = [...byStem.entries()].filter(([, terms]) => terms.size >= 2);
  if (multiYearStems.length > 0) {
    const [stem, terms] = multiYearStems[0];
    return `Multi-year matches: '${stem}' appears in ${terms.size} distinct terms (${[...terms].join(", ")}). Present each year-version separately. ${modeNote}.`;
  }
  return modeNote;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<McpToolResponse> {
  switch (name) {
    case "search_policies": {
      const query = String(args.query ?? "");
      if (query.length > MAX_QUERY_CHARS) return tooLong("query", query);
      const limit = Math.min(Math.max(1, Number(args.limit ?? 10)), 50);
      const hits = bm25Search(query, limit);
      const results = hits.map((h) => ({
        number: h.policy.number,
        title: h.policy.title,
        url: h.policy.landingUrl,
        snippet: snippetFor(h.policy.text, query),
        score: Number(h.score.toFixed(4)),
      }));
      return jsonContent({ query, results });
    }

    case "get_policy": {
      const number = args.number ? String(args.number) : undefined;
      const url = args.url ? String(args.url) : undefined;
      const p = findPolicy(number, url);
      if (!p) {
        return errorContent(`Policy ${number ?? url ?? "(no key)"} not found in corpus`);
      }
      return jsonContent({
        number: p.number,
        slug: p.slug,
        title: p.title,
        landingUrl: p.landingUrl,
        pdfUrl: p.pdfUrl,
        text: p.text,
        retrievedAt: corpus.builtAt,
        effectiveDate: p.effectiveDate,
        reviewedDate: p.reviewedDate,
        lastRevisedDate: p.lastRevisedDate,
        responsibleOffice: p.responsibleOffice,
        approvedBy: p.approvedBy,
      });
    }

    case "chain_find_relevant_policies": {
      const question = String(args.question ?? "");
      if (question.length > MAX_QUERY_CHARS) return tooLong("question", question);
      const k = Math.min(Math.max(1, Number(args.k ?? 2)), 5);
      const hits = bm25Search(question, k);
      if (hits.length === 0) {
        return jsonContent({
          question,
          results: [],
          note: "No policies matched this question. Recommend contacting the responsible MSU office.",
        });
      }
      const results = hits.map((h) => ({
        number: h.policy.number,
        title: h.policy.title,
        url: h.policy.landingUrl,
        pdfUrl: h.policy.pdfUrl,
        effectiveDate: h.policy.effectiveDate,
        lastRevisedDate: h.policy.lastRevisedDate,
        responsibleOffice: h.policy.responsibleOffice,
        retrievedAt: corpus.builtAt,
        text: h.policy.text,
      }));
      return jsonContent({ question, k, results });
    }

    case "cite_policy": {
      const number = String(args.number ?? "");
      const style = args.style === "full" ? "full" : "short";
      const p = findPolicy(number);
      if (!p) return errorContent(`Policy ${number} not found in corpus`);
      const today = new Date().toISOString().slice(0, 10);
      const cite =
        style === "full"
          ? `Mississippi State University Operating Policy ${p.number}, "${p.title}"${p.effectiveDate ? `, effective ${p.effectiveDate}` : ""}. Retrieved from ${p.landingUrl} on ${today}.`
          : `OP ${p.number} (${p.title})`;
      return { content: [{ type: "text", text: cite }] };
    }

    case "find_msu_date": {
      const q = String(args.q ?? "");
      if (q.length === 0) return errorContent("q is required.");
      if (q.length > MAX_QUERY_CHARS) return tooLong("q", q);
      const hits = bm25SearchCalendars(q, 10);
      const matches: Array<CalendarRow & { score?: number }> = hits.map((h) => ({
        ...h.row,
        score: Number(h.score.toFixed(6)),
      }));

      // Smart fallback path (parity with stdio server).
      const term = matchTerm(q);
      let fallbackTriggered = false;
      if (term) {
        const nonAcademicForTerm = matches.filter(
          (m) => m.source !== "academic_calendar" && m.term === term,
        ).length;
        const hasNonAcademicResults = matches.some(
          (m) => m.source !== "academic_calendar",
        );
        if (nonAcademicForTerm === 0 && hasNonAcademicResults) {
          // Tag existing academic rows for this term as fallback.
          const academicForTerm = matches.filter(
            (m) => m.source === "academic_calendar" && m.term === term,
          );
          for (const m of academicForTerm) {
            m.fallback = true;
            fallbackTriggered = true;
          }
          // Append additional academic_calendar rows not already in matches.
          const matchedUrls = new Set(academicForTerm.map((m) => m.source_url));
          const extras = CAL_ROWS.filter(
            (r) => r.source === "academic_calendar"
              && r.term === term
              && !matchedUrls.has(r.source_url),
          );
          const sorted = sortByEventPriority(extras as CalendarRow[]).slice(
            0,
            Math.max(0, 3 - academicForTerm.length),
          );
          for (const e of sorted) {
            matches.push({ ...e, fallback: true });
            fallbackTriggered = true;
          }
        }
      }

      // v1.2.8 (defect #1): also strip `synonyms` and `score` (see stdio handler).
      const wireMatches = matches.map(({
        contentHash: _contentHash,
        synonyms: _synonyms,
        score: _score,
        ...rest
      }) => rest);

      return jsonContent({
        q,
        matches: wireMatches,
        notes: buildCalendarNotes(wireMatches, fallbackTriggered, term),
        corpus_built_at: CAL_BUILT_AT,
      });
    }

    case "get_msu_calendar": {
      const source = String(args.source ?? "");
      if (!CAL_SOURCES.includes(source as (typeof CAL_SOURCES)[number])) {
        return errorContent(
          `Unknown source: ${source}. Must be one of: ${CAL_SOURCES.join(", ")}.`,
        );
      }
      const term = args.term ? String(args.term).toLowerCase() : null;
      if (term && term.length > 64) return errorContent("term filter too long (max 64 chars).");
      const rows = CAL_ROWS.filter((r) => r.source === source).filter(
        (r) => !term || (r.term ?? "").toLowerCase().includes(term),
      );
      const sourceUrl = rows[0]?.source_url ?? "";
      // v1.2.8 (defect #1): strip `contentHash` and `synonyms` from wire response.
      const wireRows = rows.map(({ contentHash: _contentHash, synonyms: _synonyms, ...rest }) => rest);
      return jsonContent({
        source,
        term: args.term ?? null,
        rows: wireRows,
        source_url: sourceUrl,
        corpus_built_at: CAL_BUILT_AT,
      });
    }

    case "search_msu_courses": {
      const q = String(args.q ?? "");
      if (q.length === 0) return errorContent("q is required.");
      if (q.length > MAX_QUERY_CHARS) return tooLong("q", q);
      const limit = Math.min(Math.max(1, Number(args.limit ?? 10)), 50);
      const hits = searchCourses(q, limit);
      const matches = hits.map((h) => ({
        code: h.course.code,
        title: h.course.title,
        hours: h.course.hours,
        dept: h.course.code.split(/\s+/)[0],
        level: h.course.level,
        score: h.score,
      }));
      return jsonContent({ matches, notes: [] as string[] });
    }

    case "get_msu_course": {
      const raw = String(args.code ?? "");
      if (raw.length === 0) return errorContent("code is required.");
      if (raw.length > MAX_QUERY_CHARS) return tooLong("code", raw);
      const normalized = isCourseCodeValid(raw);
      if (!normalized) return errorContent("invalid_course_code");
      const course = getCourse(normalized);
      if (course) return jsonContent({ found: true, course });
      const suggestions = searchCourses(normalized, 3).map((h) => ({
        code: h.course.code,
        title: h.course.title,
      }));
      return jsonContent({ found: false, code: normalized, suggestions });
    }

    case "get_msu_course_graph": {
      const raw = String(args.code ?? "");
      if (raw.length === 0) return errorContent("code is required.");
      if (raw.length > MAX_QUERY_CHARS) return tooLong("code", raw);
      const normalized = isCourseCodeValid(raw);
      if (!normalized) return errorContent("invalid_course_code");
      const direction = args.direction === "unlocks" ? "unlocks" : "prereqs";
      const depthRaw = args.depth;
      const depth = depthRaw === undefined || depthRaw === null ? undefined : Number(depthRaw);
      if (!COURSES) return errorContent("course_corpus_not_loaded");
      const g = walkGraph(normalized, direction, depth);
      return jsonContent(g);
    }

    case "plan_semester": {
      const department = typeof args?.department === "string" ? args.department : "";
      if (department.length < 2) return errorContent("plan_semester requires a `department` argument (2-4 letters).");
      if (department.length > MAX_QUERY_CHARS) return tooLong("department", department);
      const focus_keyword = typeof args?.focus_keyword === "string" ? args.focus_keyword : undefined;
      if (focus_keyword !== undefined && focus_keyword.length > MAX_QUERY_CHARS) return tooLong("focus_keyword", focus_keyword);
      const level = (args?.level === "undergraduate" || args?.level === "graduate") ? args.level : undefined;
      const target_credits_min = typeof args?.target_credits_min === "number" ? args.target_credits_min : 12;
      const target_credits_max = typeof args?.target_credits_max === "number" ? args.target_credits_max : 18;
      if (target_credits_min < 0 || target_credits_min > 30) return errorContent("target_credits_min must be 0-30");
      if (target_credits_max < 0 || target_credits_max > 30) return errorContent("target_credits_max must be 0-30");
      if (target_credits_max < target_credits_min) return errorContent("target_credits_max must be >= target_credits_min");
      const completed_input = Array.isArray(args?.completed_courses) ? args.completed_courses : [];
      if (completed_input.length > 200) return errorContent("completed_courses must be <= 200 entries");
      for (const cc of completed_input) {
        if (typeof cc !== "string") return errorContent("completed_courses[] must be strings");
        if (cc.length > MAX_QUERY_CHARS) return tooLong("completed_courses[]", cc);
      }

      if (!COURSES) {
        return jsonContent({
          department: department.toUpperCase().trim(),
          completed_courses_normalized: [],
          target_credits_min,
          target_credits_max,
          candidates: [],
          candidate_pool_size: 0,
          notes: ["course corpus not loaded — server may be in cold-start", ...PLAN_NON_GOAL_NOTES],
        });
      }

      const completed = new Set((completed_input as string[]).map(normalizePlanWorker).filter((c) => c.length > 0));
      let candidates: Course[];
      try {
        candidates = filterCandidateCoursesWorker(department, completed, focus_keyword, level);
      } catch (err) {
        return errorContent(err instanceof Error ? err.message : String(err));
      }
      const bundles = generateBundlesWorker(candidates, target_credits_min, target_credits_max);

      const notes = [...PLAN_NON_GOAL_NOTES];
      if (bundles.length === 0) {
        notes.unshift(
          candidates.length === 0
            ? `no valid bundle: no courses in ${department.toUpperCase().trim()} satisfied prereqs from completed_courses (pool=${candidates.length})`
            : `no valid bundle: ${candidates.length} candidate course(s) but none combine to a total within [${target_credits_min}, ${target_credits_max}] credit-hour window`,
        );
      }

      const result: SemesterPlanResultWorker = {
        department: department.toUpperCase().trim(),
        completed_courses_normalized: [...completed],
        target_credits_min,
        target_credits_max,
        candidates: bundles,
        candidate_pool_size: candidates.length,
        notes,
      };
      return jsonContent(result);
    }

    case "get_msu_emergency_guideline": {
      const raw = String(args.emergency_type ?? "");
      if (raw.length === 0) return errorContent("emergency_type is required.");
      if (raw.length > MAX_QUERY_CHARS) return tooLong("emergency_type", raw);
      const r = resolveEmergencyGuideline(raw);
      const contactsQuick: { label: string; phone: string }[] = [];
      const e911 = EMERGENCY?.contacts.find((c) => c.phone === "911");
      const pd = EMERGENCY?.contacts.find(
        (c) => /police/i.test(c.label) && c.category === "campus_non_emergency",
      );
      if (e911) contactsQuick.push({ label: e911.label, phone: e911.phone });
      if (pd) contactsQuick.push({ label: pd.label, phone: pd.phone });
      if (r.matched) {
        return jsonContent({
          disclaimer: MANDATORY_DISCLAIMER,
          matched: {
            slug: r.matched.slug,
            title: r.matched.title,
            url: r.matched.url,
            body_markdown: r.matched.body_markdown,
            retrieved_at: r.matched.retrieved_at,
          },
          did_you_mean: r.did_you_mean.map((g) => ({ slug: g.slug, title: g.title })),
          contacts_quick: contactsQuick,
        });
      }
      return jsonContent({
        disclaimer: MANDATORY_DISCLAIMER,
        matched: null,
        did_you_mean: [],
        suggestions: (EMERGENCY?.guidelines ?? []).map((g) => ({ slug: g.slug, title: g.title })),
        contacts_quick: contactsQuick,
      });
    }

    case "list_msu_emergency_types": {
      return jsonContent({
        disclaimer: MANDATORY_DISCLAIMER,
        types: (EMERGENCY?.guidelines ?? []).map((g) => ({ slug: g.slug, title: g.title, url: g.url })),
      });
    }

    case "find_msu_severe_weather_refuge": {
      const raw = String(args.building_name ?? "");
      if (raw.length === 0) return errorContent("building_name is required.");
      if (raw.length > MAX_QUERY_CHARS) return tooLong("building_name", raw);
      const SCOPE_NOTE =
        "Severe-weather refuge areas only. For fires, evacuate via the nearest exit (see `smoke-fire` / `building-evacuations`). For active threats, see `violence-threats-of-violence`.";
      const FALLBACK_GUIDANCE =
        "If your building isn't listed, the published guidance is: go to the lowest interior level, away from windows, in a small interior room or hallway.";
      const matches = findEmergencyRefuge(raw);
      if (matches.length > 0) {
        return jsonContent({
          disclaimer: MANDATORY_DISCLAIMER,
          scope_note: SCOPE_NOTE,
          matches,
        });
      }
      return jsonContent({
        disclaimer: MANDATORY_DISCLAIMER,
        scope_note: SCOPE_NOTE,
        matches: [],
        fallback_when_no_match: {
          guidance: FALLBACK_GUIDANCE,
          source_url: "https://www.emergency.msstate.edu/refuge",
        },
      });
    }

    case "get_msu_emergency_contacts": {
      const raw = String(args.category ?? "all");
      if (raw.length > MAX_QUERY_CHARS) return tooLong("category", raw);
      const contacts = filterEmergencyContacts(raw).map((c) => ({
        label: c.label,
        phone: c.phone,
        category: c.category,
      }));
      return jsonContent({
        disclaimer: MANDATORY_DISCLAIMER,
        contacts,
        source_url: "https://www.emergency.msstate.edu/refuge",
      });
    }

    case "get_msu_tuition_rate": {
      const a = args as Record<string, unknown>;
      const campus = String(a.campus ?? "") as CampusSlug;
      const level  = String(a.level ?? "")  as Level;
      const residency = String(a.residency ?? "") as Residency;
      const term = a.term ? (String(a.term) as TermT) : undefined;
      const credit_hours = typeof a.credit_hours === "number" ? a.credit_hours : undefined;
      const VALID_CAMPUS = ["starkville","meridian","mgccc","online","vetmed"];
      const VALID_LEVEL  = ["undergrad","grad","dvm"];
      const VALID_RES    = ["resident","non_resident"];
      if (!VALID_CAMPUS.includes(campus)) return errorContent("campus must be one of: " + VALID_CAMPUS.join(", "));
      if (!VALID_LEVEL.includes(level))   return errorContent("level must be one of: " + VALID_LEVEL.join(", "));
      if (!VALID_RES.includes(residency)) return errorContent("residency must be one of: " + VALID_RES.join(", "));
      if (typeof credit_hours === "number" && (credit_hours < 1 || credit_hours > 30 || !Number.isInteger(credit_hours))) {
        return errorContent("credit_hours must be an integer between 1 and 30.");
      }
      const r = tuiRouteRate({ campus, level, residency, term, credit_hours });
      return jsonContent({
        disclaimer: TUITION_DISCLAIMER,
        matches: r.matches,
        ...(r.not_found_reason ? { not_found_reason: r.not_found_reason } : {}),
        corpus_built_at: TUITION?.builtAt ?? null,
      });
    }
    case "get_msu_enrollment_fees": {
      const a = args as Record<string, unknown>;
      const kind = String(a.kind ?? "");
      const filter = typeof a.filter === "string" ? a.filter : undefined;
      if (filter !== undefined && filter.length > MAX_QUERY_CHARS) return tooLong("filter", filter);
      if (!["college", "program", "course_distance"].includes(kind)) {
        return errorContent("kind must be one of: college, program, course_distance");
      }
      let rows = (TUITION?.fee_rows ?? []).filter((r) => r.kind === kind);
      if (filter && filter.trim().length > 0) {
        const f = filter.trim().toLowerCase();
        rows = rows.filter((r) => r.label.toLowerCase().includes(f));
      }
      return jsonContent({
        disclaimer: TUITION_DISCLAIMER,
        matches: rows,
        corpus_built_at: TUITION?.builtAt ?? null,
      });
    }
    case "find_msu_tuition_faq": {
      const a = args as Record<string, unknown>;
      const q = String(a.q ?? "");
      if (q.length === 0) return errorContent("q is required.");
      if (q.length > MAX_QUERY_CHARS) return tooLong("q", q);
      const k = typeof a.k === "number" ? a.k : 3;
      if (!Number.isInteger(k) || k < 1 || k > 10) return errorContent("k must be an integer between 1 and 10.");
      const hits = tuiSearchFaq(q, k);
      return jsonContent({
        disclaimer: TUITION_DISCLAIMER,
        matches: hits.map((h) => ({
          question: h.row.question, answer: h.row.answer,
          source_url: h.row.source_url, bm25_score: h.score,
          retrieved_at: h.row.retrieved_at,
        })),
        corpus_built_at: TUITION?.builtAt ?? null,
      });
    }
    case "list_msu_tuition_campuses": {
      return jsonContent({
        disclaimer: TUITION_DISCLAIMER,
        campuses: TUITION?.campuses ?? [],
        corpus_built_at: TUITION?.builtAt ?? null,
      });
    }

    case "list_online_programs": {
      const a = args as Record<string, unknown>;
      const VALID_LEVELS = ["bachelor","master","specialist","doctoral","certificate","endorsement"];
      const level = a.level !== undefined ? String(a.level) : undefined;
      if (level !== undefined && !VALID_LEVELS.includes(level)) {
        return errorContent("level must be one of: " + VALID_LEVELS.join(", "));
      }
      const subject_keyword = typeof a.subject_keyword === "string" ? a.subject_keyword : undefined;
      if (subject_keyword !== undefined && subject_keyword.length > MAX_QUERY_CHARS) return tooLong("subject_keyword", subject_keyword);
      const limit = typeof a.limit === "number" ? a.limit : undefined;
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) return errorContent("limit must be an integer 1-200.");
      const offset = typeof a.offset === "number" ? a.offset : undefined;
      if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) return errorContent("offset must be a non-negative integer.");
      const r = onlFilterPrograms({ level: level as DegreeLevel | undefined, subject_keyword, limit, offset });
      return jsonContent({
        disclaimer: ONLINE_DISCLAIMER,
        matches: r.matches,
        total: r.total,
        filtered_total: r.filtered_total,
        corpus_built_at: ONLINE?.builtAt ?? null,
      });
    }
    case "get_online_program": {
      const a = args as Record<string, unknown>;
      const slug = typeof a.slug === "string" ? a.slug : undefined;
      const name_query = typeof a.name_query === "string" ? a.name_query : undefined;
      if ((slug && name_query) || (!slug && !name_query)) {
        return errorContent("Exactly one of slug or name_query is required.");
      }
      if (slug && slug.length > MAX_QUERY_CHARS) return tooLong("slug", slug);
      if (name_query && name_query.length > MAX_QUERY_CHARS) return tooLong("name_query", name_query);
      let matched: OnlineProgram | null = null;
      let did_you_mean: Array<{ slug: string; name: string }> = [];
      let not_found_reason: string | null = null;
      if (slug) {
        matched = (ONLINE?.programs ?? []).find((p) => p.slug === slug) ?? null;
        if (!matched) not_found_reason = `No program with slug '${slug}'. Try list_online_programs to see valid slugs.`;
      } else if (name_query) {
        const r = onlFuzzyResolveProgram(name_query);
        matched = r.matched;
        did_you_mean = r.did_you_mean;
        if (!matched) {
          not_found_reason = r.match_strategy === "no_signal"
            ? `Query '${name_query}' had no discriminating tokens after stripping common words (online, program, degree, msu, msstate). Add a program name or subject keyword.`
            : `No program matched '${name_query}'. Try list_online_programs(subject_keyword=…).`;
        }
      }
      return jsonContent({
        disclaimer: ONLINE_DISCLAIMER,
        matched,
        did_you_mean,
        not_found_reason,
        corpus_built_at: ONLINE?.builtAt ?? null,
      });
    }
    case "get_online_admissions_process": {
      const a = args as Record<string, unknown>;
      const VALID_TYPES = ["undergraduate","graduate","transfer","readmit","international"];
      const student_type = a.student_type !== undefined ? String(a.student_type) : undefined;
      if (student_type !== undefined && !VALID_TYPES.includes(student_type)) {
        return errorContent("student_type must be one of: " + VALID_TYPES.join(", "));
      }
      const ap = ONLINE?.admissions_process;
      if (!ap) {
        return jsonContent({
          disclaimer: ONLINE_DISCLAIMER,
          shared_prelude: "",
          sections: {},
          central_contact: { name: "", title: "", email: null, phone: null },
          application_fee_tiers: [],
          external_apply_urls: [],
          source_url: "https://www.online.msstate.edu/admissions-process",
          not_found_reason: "Online admissions process is not loaded in the corpus.",
          corpus_built_at: ONLINE?.builtAt ?? null,
        });
      }
      const sections = student_type ? { [student_type]: ap.sections[student_type as StudentType] } : ap.sections;
      return jsonContent({
        disclaimer: ONLINE_DISCLAIMER,
        shared_prelude: ap.shared_prelude,
        sections,
        central_contact: ap.central_contact,
        application_fee_tiers: ap.application_fee_tiers,
        external_apply_urls: ap.external_apply_urls,
        source_url: ap.url,
        corpus_built_at: ONLINE?.builtAt ?? null,
      });
    }
    case "find_online_info": {
      const a = args as Record<string, unknown>;
      const q = String(a.q ?? "");
      if (q.length === 0) return errorContent("q is required.");
      if (q.length > MAX_QUERY_CHARS) return tooLong("q", q);
      const k = typeof a.k === "number" ? a.k : 3;
      if (!Number.isInteger(k) || k < 1 || k > 10) return errorContent("k must be an integer 1-10.");
      const VALID_SCOPES = ["all","state-authorization","military-assistance","orientation","faq","financial-matters","staff"];
      const scope = a.scope !== undefined ? String(a.scope) : "all";
      if (!VALID_SCOPES.includes(scope)) return errorContent("scope must be one of: " + VALID_SCOPES.join(", "));
      const hits = onlSearchInfo(q, k, scope as OnlineScope);
      const matches = hits.map((h) => ({
        slug: h.row.slug,
        title: h.row.title,
        excerpt: h.row.body_markdown.length <= 300 ? h.row.body_markdown : h.row.body_markdown.slice(0, 300) + "…",
        full_body: h.row.body_markdown,
        source_url: h.row.url,
        bm25_score: h.score,
      }));
      return jsonContent({
        disclaimer: ONLINE_DISCLAIMER,
        matches,
        corpus_built_at: ONLINE?.builtAt ?? null,
      });
    }

    case "list_programs_by_staff": {
      const a = args as Record<string, unknown>;
      const query = typeof a.query === "string" ? a.query : "";
      if (!query) return errorContent("query is required.");
      if (query.length > MAX_QUERY_CHARS) return tooLong("query", query);
      const matches = workerResolveStaff(ONLINE_STAFF_INDEX, query);
      return jsonContent({
        disclaimer: ONLINE_DISCLAIMER,
        query,
        match_count: matches.length,
        matches: matches.map((m) => ({
          staff: {
            display_name: m.display_name,
            email: m.email,
            role: m.role,
            match_kind: m.match_kind,
          },
          programs: m.programs,
          program_count: m.programs.length,
        })),
        did_you_mean: matches.length === 0 ? workerSuggestStaff(ONLINE_STAFF_INDEX, query) : [],
        corpus_built_at: ONLINE?.builtAt ?? null,
      });
    }

    case "match_online_program": {
      const career_goal = typeof args?.career_goal === "string" ? args.career_goal : undefined;
      if (career_goal !== undefined && career_goal.length > MAX_QUERY_CHARS) return tooLong("career_goal", career_goal);
      const level_preference = typeof args?.level_preference === "string"
        ? args.level_preference as DegreeLevel
        : undefined;
      const budget_usd = typeof args?.budget_usd === "number" ? args.budget_usd : undefined;
      const time_budget_months = typeof args?.time_budget_months === "number" ? args.time_budget_months : undefined;
      const state = typeof args?.state === "string" && /^[A-Za-z]{2}$/.test(args.state) ? args.state : undefined;
      const estimated_credits = typeof args?.estimated_credits === "number" ? args.estimated_credits : undefined;
      const include_application_fee = typeof args?.include_application_fee === "boolean" ? args.include_application_fee : undefined;

      const programs = ONLINE?.programs ?? [];
      const stateAuth = state ? parseStateAuthorizationWorker() : null;
      const matches = rankProgramsWorker(programs, {
        career_goal, level_preference, budget_usd, time_budget_months,
        state, estimated_credits, include_application_fee,
      }, stateAuth);
      return jsonContent({
        disclaimer: ONLINE_DISCLAIMER,
        matches,
        state_authorization_source: stateAuth ? "state-authorization info page" : null,
        corpus_built_at: ONLINE?.builtAt ?? null,
      });
    }

    case "estimate_program_cost": {
      const slug = typeof args?.slug === "string" ? args.slug : "";
      if (slug.length === 0) return errorContent("estimate_program_cost requires a non-empty `slug` argument.");
      if (slug.length > MAX_QUERY_CHARS) return tooLong("slug", slug);
      const credits = typeof args?.credits === "number" ? args.credits : null;
      if (credits !== null && credits < 0) return errorContent("credits must be >= 0");
      const include_application_fee = typeof args?.include_application_fee === "boolean" ? args.include_application_fee : false;

      const program = (ONLINE?.programs ?? []).find((p) => p.slug === slug);
      if (!program) {
        return jsonContent({
          disclaimer: ONLINE_DISCLAIMER,
          estimate: null,
          not_found_reason: `No program with slug '${slug}' in the corpus. Use list_online_programs to find valid slugs.`,
          corpus_built_at: ONLINE?.builtAt ?? null,
        });
      }
      const estimate = estimateCostWorker(program, credits, include_application_fee);
      return jsonContent({
        disclaimer: ONLINE_DISCLAIMER,
        estimate,
        not_found_reason: null,
        corpus_built_at: ONLINE?.builtAt ?? null,
      });
    }

    case "list_msu_dining_locations": {
      const a = args as Record<string, unknown>;
      const open_now = typeof a.open_now === "boolean" ? a.open_now : undefined;
      const name_substring = typeof a.name_substring === "string" ? a.name_substring : undefined;
      if (name_substring !== undefined && name_substring.length > MAX_QUERY_CHARS) return tooLong("name_substring", name_substring);
      const limit = typeof a.limit === "number" ? a.limit : undefined;
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) return errorContent("limit must be 1-200.");
      const offset = typeof a.offset === "number" ? a.offset : undefined;
      if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) return errorContent("offset must be non-negative.");
      const r = dnFilterLocations({ name_substring, limit, offset });
      const now = new Date();
      const all = DINING?.locations ?? [];
      const rows = r.matches.map((m) => {
        const full = all.find((l) => l.slug === m.slug)!;
        return { ...m, status_now: dnComputeOpenStatus(full, now) };
      });
      const matches = open_now
        ? rows.filter((row) => row.status_now === "open" || (typeof row.status_now === "object" && row.status_now.status === "closes_at"))
        : rows;
      return jsonContent({
        disclaimer: DINING_DISCLAIMER,
        matches,
        total: r.total,
        filtered_total: r.filtered_total,
        corpus_built_at: DINING?.builtAt ?? null,
      });
    }
    case "get_msu_dining_hours": {
      const a = args as Record<string, unknown>;
      const slug = typeof a.slug === "string" ? a.slug : undefined;
      const name_query = typeof a.name_query === "string" ? a.name_query : undefined;
      if ((slug && name_query) || (!slug && !name_query)) {
        return errorContent("Exactly one of slug or name_query is required.");
      }
      if (slug && slug.length > MAX_QUERY_CHARS) return tooLong("slug", slug);
      if (name_query && name_query.length > MAX_QUERY_CHARS) return tooLong("name_query", name_query);
      let matched: DiningLocation | null = null;
      let did_you_mean: Array<{ slug: string; name: string }> = [];
      let not_found_reason: string | null = null;
      if (slug) {
        matched = (DINING?.locations ?? []).find((l) => l.slug === slug) ?? null;
        if (!matched) not_found_reason = `No location with slug '${slug}'. Try list_msu_dining_locations.`;
      } else if (name_query) {
        const r = dnFuzzyResolveLocation(name_query);
        matched = r.matched;
        did_you_mean = r.did_you_mean;
        if (!matched) not_found_reason = `No location matched '${name_query}'.`;
      }
      const status_now = matched ? dnComputeOpenStatus(matched, new Date()) : null;
      return jsonContent({
        disclaimer: DINING_DISCLAIMER,
        matched,
        status_now,
        did_you_mean,
        not_found_reason,
        corpus_built_at: DINING?.builtAt ?? null,
        source_url: matched?.url ?? null,
      });
    }
    case "citation_card": {
      const text = typeof args?.text === "string" ? args.text : "";
      if (text.length === 0) return errorContent("citation_card requires a non-empty `text` argument.");
      if (text.length > MAX_CITATION_INPUT_CHARS) {
        return errorContent(`text too long: ${text.length} chars (max ${MAX_CITATION_INPUT_CHARS}). Trim the input.`);
      }
      const hintsRaw = args?.domain_hints;
      let hints: string[] | undefined;
      if (Array.isArray(hintsRaw)) {
        hints = hintsRaw.filter((h): h is string => typeof h === "string");
        const bad = hints.find((h) => !(CITATION_ALL_DOMAINS as readonly string[]).includes(h));
        if (bad) return errorContent(`citation_card: unknown domain_hint '${bad}'. Valid: ${CITATION_ALL_DOMAINS.join(", ")}.`);
      }
      const split = citSplitClaims(text);
      const rawClaims = split.claims;
      const truncated = split.totalBeforeCap > MAX_CITATION_CLAIMS;
      const cards: CitationCard[] = [];
      const counts: Record<string, number> = {
        policies: 0, calendar: 0, courses: 0, emergency: 0,
        tuition: 0, online: 0, dining: 0, hr: 0, none: 0,
      };
      for (const claim of rawClaims) {
        const domain = citRouteClaim(claim, hints);
        const card: CitationCard = domain
          ? citSearchInDomain(claim, domain)
          : {
              claim, domain: null, source_url: null, source_title: null,
              last_updated: null, snippet: null, confidence: "none",
              reason: "router could not assign a domain",
            };
        cards.push(card);
        counts[card.domain ?? "none"]++;
      }
      return jsonContent({
        disclaimer: CITATION_DISCLAIMER,
        cards,
        claims_processed: cards.length,
        claims_truncated: truncated,
        by_domain_counts: counts,
      });
    }
    case "find_msu_hr_info": {
      const query = typeof args?.query === "string" ? args.query : "";
      if (query.length === 0) return errorContent("find_msu_hr_info requires a `query` argument.");
      if (query.length > MAX_QUERY_CHARS) return tooLong("query", query);
      const scope = (typeof args?.scope === "string" && ["benefits", "retirement", "onboarding", "manager_resources", "learn_grow", "forms", "about", "all"].includes(args.scope))
        ? (args.scope as HrScopeWorker | "all") : "all";
      const limit = typeof args?.limit === "number" ? Math.max(1, Math.min(20, args.limit | 0)) : 5;
      const hits = bm25SearchHrPagesWorker(query, limit, scope);
      return jsonContent({
        disclaimer: HR_DISCLAIMER_WORKER,
        matches: hits.map((h) => ({
          page_title: h.row.title,
          snippet: h.row.body_markdown.slice(0, 240),
          url: h.row.url,
          last_updated: h.row.retrieved_at,
          scope: h.row.scope,
          score: h.score,
        })),
        total: hits.length,
        corpus_built_at: HR?.builtAt ?? null,
      });
    }
    case "find_msu_hr_form": {
      const query = typeof args?.query === "string" ? args.query : undefined;
      if (query !== undefined && query.length > MAX_QUERY_CHARS) return tooLong("query", query);
      const category = (typeof args?.category === "string" && ["benefits", "compensation", "development", "employment", "student_affairs", "all"].includes(args.category))
        ? (args.category as HrFormCategoryWorker | "all") : undefined;
      const limit = typeof args?.limit === "number" ? Math.max(1, Math.min(50, args.limit | 0)) : undefined;
      const result = filterHrFormsWorker({ query, category, limit });
      return jsonContent({
        disclaimer: HR_DISCLAIMER_WORKER,
        matches: result.matches,
        total: result.total,
        filtered_total: result.filtered_total,
        corpus_built_at: HR?.builtAt ?? null,
      });
    }
    case "get_msu_hr_benefit": {
      const category = typeof args?.category === "string" ? args.category : "";
      if (!HR_BENEFIT_SLUG_BY_CATEGORY_W[category]) return errorContent(`get_msu_hr_benefit: unknown category '${category}'.`);
      const slug = HR_BENEFIT_SLUG_BY_CATEGORY_W[category];
      const page = (HR?.pages ?? []).find((p) => p.slug === slug);
      let structured: unknown = null;
      if (category === "leave") structured = HR?.benefit_structured?.leave ?? null;
      else if (category === "retirement") structured = HR?.benefit_structured?.retirement ?? null;
      else if (category === "employee_holidays") {
        structured = { holidays_ref: HR?.benefit_structured?.holidays_ref ?? "university_holidays" };
      }
      const kw = category.split("_")[0];
      const related_forms = (HR?.forms ?? []).filter((f) => f.name.toLowerCase().includes(kw)).slice(0, 5);
      const target = category === "leave" ? "leave_administrator"
        : category === "retirement" ? "retirement"
        : category === "employee_assistance_program" ? "eap"
        : "benefits_coordinator";
      const related_contacts = (HR?.contacts ?? []).filter((c) => c.role_keywords.includes(target)).slice(0, 3);
      const notes_w = [...HR_NON_GOAL_NOTES_WORKER];
      // v1.2.8 (defect #5): mirror of stdio tool logic — when accruals empty
      // for category=leave, prepend a note pointing the model at the linked OP.
      if (category === "leave" && structured !== null && typeof structured === "object") {
        const leaveStructuredW = structured as unknown as {
          accruals?: unknown[];
          accruals_canonical_source_url?: string | null;
        };
        if (
          Array.isArray(leaveStructuredW.accruals) &&
          leaveStructuredW.accruals.length === 0 &&
          leaveStructuredW.accruals_canonical_source_url
        ) {
          notes_w.unshift(
            `Accrual rates were not extractable from the /benefits/leave/ landing page (procedural content only). The rates are published in MSU's Leave/Leave Without Pay Policy: ${leaveStructuredW.accruals_canonical_source_url} — fetch it via get_policy if needed.`
          );
        }
      }
      return jsonContent({
        disclaimer: HR_DISCLAIMER_WORKER,
        category,
        page: page ? {
          title: page.title,
          url: page.url,
          body_markdown: page.body_markdown,
          retrieved_at: page.retrieved_at,
        } : null,
        structured,
        related_forms,
        related_contacts,
        notes: notes_w,
        corpus_built_at: HR?.builtAt ?? null,
      });
    }
    case "list_msu_hr_contacts": {
      const query_or_role = typeof args?.query_or_role === "string" ? args.query_or_role : undefined;
      if (query_or_role !== undefined && query_or_role.length > MAX_QUERY_CHARS) return tooLong("query_or_role", query_or_role);
      const limit = typeof args?.limit === "number" ? Math.max(1, Math.min(50, args.limit | 0)) : 20;
      const contacts = HR?.contacts ?? [];
      const result = query_or_role ? resolveHrContactWorker(query_or_role) : { matches: contacts.slice(0, limit), did_you_mean: [] as string[] };
      return jsonContent({
        disclaimer: HR_DISCLAIMER_WORKER,
        matches: result.matches.slice(0, limit),
        total: contacts.length,
        filtered_total: result.matches.length,
        did_you_mean: result.did_you_mean,
        corpus_built_at: HR?.builtAt ?? null,
      });
    }
    case "health_check": {
      return jsonContent({
        runtime: "cloudflare-workers",
        version: "1.2.0",
        index_row_count: corpus.indexRowCount,
        policies_in_corpus: POLICIES.length,
        corpus_built_at: corpus.builtAt,
        corpus_source: corpus.source,
        bm25_corpus_stats: { N, avg_doc_length: Math.round(avgLen) },
        calendars_row_count: CAL_ROWS.length,
        calendars_built_at: CAL_BUILT_AT,
        calendars_per_source: CAL_PER_SOURCE,
        courses_in_corpus: COURSES ? Object.keys(COURSES.records).length : 0,
        courses_scraped_at: COURSES?.scraped_at ?? null,
        emergency_guideline_count: EMERGENCY?.guidelines.length ?? 0,
        emergency_refuge_count: EMERGENCY?.refuge_areas.length ?? 0,
        emergency_contact_count: EMERGENCY?.contacts.length ?? 0,
        emergency_built_at: EMERGENCY?.builtAt ?? null,
        tuition_rate_count: TUITION?.rate_rows.length ?? 0,
        tuition_fee_count: TUITION?.fee_rows.length ?? 0,
        tuition_faq_count: TUITION?.faq_rows.length ?? 0,
        tuition_campus_count: TUITION?.campuses.length ?? 0,
        online_program_count: ONLINE?.programs.length ?? 0,
        online_info_page_count: ONLINE?.info_pages.length ?? 0,
        online_staff_count: ONLINE?.staff.length ?? 0,
        dining_location_count: DINING?.locations.length ?? 0,
        courses_parse_quality: coursesParseQualityWorker(),
        note: "This is the Cloudflare Workers variant. Corpus is a pre-extracted snapshot; rebuild via scripts/build-worker-corpus.mjs to refresh.",
      });
    }

    default:
      return errorContent(`Unknown tool: ${name}`);
  }
}

// ---- JSON-RPC over HTTP -----------------------------------------------------

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const PROTOCOL_VERSION = "2025-06-18";

/**
 * Server-provided routing + anti-hallucination guidance, surfaced to the
 * model via MCP's InitializeResult.instructions field. KEEP IN SYNC with
 * the same constant in msstate-policies/src/index.ts (single source of
 * truth is documented there).
 */
const SERVER_INSTRUCTIONS = `You answer questions about Mississippi State University using the msstate-policies MCP server, which covers MSU Operating Policies, six academic-date calendars (registrar, exams, holidays, grad school, financial aid, housing), the course catalog, emergency guidance, and tuition.

Routing rules — pick the tool whose CATEGORY matches the question. If your first tool returns nothing useful, try the next-most-likely tool BEFORE giving up:

1. Policy / rule questions ("what's the policy on...", "is X allowed?", "what's the rule for...") → chain_find_relevant_policies with k=5.
2. Date / deadline / holiday / closure / break / exam-schedule questions ("when is...", "what days off", "spring break", "staff holidays", "fall 2026 exams") → find_msu_date. Use get_msu_calendar with source="university_holidays" for the full holiday list. If the user does NOT specify a year, present ALL year-versions returned.
3. Course questions ("what's the prereq for...", "what does X unlock?", "find a class about Y", "what should I take next semester in CSE?") → search_msu_courses, get_msu_course, get_msu_course_graph, plan_semester. Use plan_semester when the user gives a department + completed courses and wants a candidate schedule. Always surface the non-goals from plan_semester.notes (no live sections, no degree-audit, no admission prediction).
4. Emergency / safety questions (tornado, fire, active shooter, refuge area, MSU PD) → get_msu_emergency_guideline, find_msu_severe_weather_refuge, get_msu_emergency_contacts. For life-threatening situations, ALWAYS lead with "Call 911 now."
5. Tuition / fee / cost questions ("how much is tuition", "college fees", "DVM cost") → get_msu_tuition_rate (structured: campus + level + residency), get_msu_enrollment_fees, find_msu_tuition_faq, list_msu_tuition_campuses.
6. Online-program / online-admissions / online-student-services questions ("does MSU have an online MBA?", "how do I apply to MSU online?", "who's the advisor for the online psychology program?", "what's the application deadline for the online MS in Cybersecurity?", "does MSU online operate in my state?", "military assistance for MSU online", "which online program fits me?", "how much does an online master's cost?") → list_online_programs / get_online_program / get_online_admissions_process / find_online_info / list_programs_by_staff / match_online_program / estimate_program_cost, picked by question shape. Use match_online_program when the user describes a profile (career goal, budget, level, state) and wants a shortlist; use estimate_program_cost when the user names a specific program and asks "how much". Distinction from policies/courses/tuition: the online module covers MSU's ONLINE program offerings via online.msstate.edu — distinct from the broader policy/course/tuition corpus. Online-specific tuition rates from controller.msstate.edu stay under get_msu_tuition_rate.
7. Dining / food / meal-hour questions ("is Perry open?", "what time does Chick-fil-A close?", "where can I get coffee right now?", "list dining halls", "what's open at 9 pm") → get_msu_dining_hours for a specific venue (slug or fuzzy name), list_msu_dining_locations for browse/filter. Always surface corpus_built_at and the disclaimer - dining hours change frequently and the local-install snapshot may be days-months old. Distinct from meal-plan-cost questions which are not yet covered.
8. Citation / "where did you get that?" / "is this true?" / trust questions, OR when the model has just composed an MSU-related answer and wants to attach receipts → citation_card(text=…). Pass the full answer text. Returns one card per claim with source_url + last_updated + confidence. Confidence='none' = could not verify; surface the claim as unverified, do NOT fabricate a URL.
9. Employee HR / benefits / leave / retirement / forms / payroll-process questions ("how much sick leave do I get", "when's open enrollment", "how do I update my W-4 or direct deposit", "who's the benefits coordinator", "what's the retirement match", "PERS vs ORP", "tuition assistance for staff", "FMLA workflow") → find_msu_hr_info / get_msu_hr_benefit / find_msu_hr_form / list_msu_hr_contacts, picked by question shape. Use get_msu_hr_benefit when the user names a benefit category and wants the page content (plus structured fields for leave/retirement). Use find_msu_hr_form when they ask "where's the form for X". Use list_msu_hr_contacts when they ask "who do I email about Y". Use find_msu_hr_info as the catch-all for fuzzy phrasings. Distinct from policies/OPs: HR site covers operational layer (forms, contacts, benefit details, structured accrual rates); OPs cover policy text. For personal balances (sick leave used, paycheck stubs, current enrollment) say "that lives in Banner — log in at my.msstate.edu".

Anti-hallucination rules — load-bearing:
- Use ONLY data returned by the tools. Never substitute training-data knowledge of "what universities usually have" for actual tool results.
- Quote dates, policy text, fee amounts, and emergency guidance VERBATIM from the tool result. Always include the source URL or pre-formatted citation field returned by the tool.
- If the question is not about MSU, or no tool returns a useful result after a reasonable attempt, say so plainly. Do NOT invent dates, dollar amounts, holiday lists, or policy text.
- If your first tool guess returns an empty/unhelpful result, try the next-most-likely tool before falling back to general knowledge.`;

function coursesParseQualityWorker(): {
  total_records: number;
  with_prose: number;
  fully_parsed: number;
  with_warnings: number;
  warning_breakdown: Record<string, number>;
} {
  const records = (corpusData as {
    courses?: {
      records?: Record<
        string,
        { prereqs?: { raw_prose: string | null; parse_warnings?: string[] } | null }
      >;
    };
  }).courses?.records ?? {};
  let withProse = 0, fullyParsed = 0, withWarnings = 0;
  const breakdown: Record<string, number> = {
    non_course_unparsed: 0,
    grade_signal_present_but_unparsed: 0,
    grade_signal_ambiguous: 0,
    logic_ambiguous: 0,
  };
  for (const rec of Object.values(records)) {
    if (rec.prereqs?.raw_prose) {
      withProse++;
      const ws = rec.prereqs.parse_warnings ?? [];
      if (ws.length === 0) {
        fullyParsed++;
      } else {
        withWarnings++;
        for (const w of ws) if (w in breakdown) breakdown[w]++;
      }
    }
  }
  return {
    total_records: Object.keys(records).length,
    with_prose: withProse,
    fully_parsed: fullyParsed,
    with_warnings: withWarnings,
    warning_breakdown: breakdown,
  };
}

async function handleRpc(req: JsonRpcRequest, env: TelemetryEnv, request: Request<unknown, IncomingRequestCfProperties>): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  switch (req.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          serverInfo: { name: "msstate-policies", version: "1.2.0" },
          capabilities: { tools: { listChanged: false } },
          instructions: SERVER_INSTRUCTIONS,
        },
      };

    case "notifications/initialized":
    case "notifications/cancelled":
      // Notifications get no response.
      return null;

    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };

    case "tools/call": {
      const params = req.params ?? {};
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const result = await callTool(name, args);
      const safeToolName = KNOWN_TOOL_NAMES.has(name) ? name : "[unknown]";
      recordEvent(env, request, safeToolName, !result.isError);
      return { jsonrpc: "2.0", id, result };
    }

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    default:
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      };
  }
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  // N10: no auth surface exists, so don't advertise Authorization in the
  // allow-list. Re-add only when real auth lands; until then it's a
  // confused-deputy hint to future maintainers.
  "Access-Control-Allow-Headers": "Content-Type, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// ---- Worker entry -----------------------------------------------------------

export default {
  async fetch(
    request: Request<unknown, IncomingRequestCfProperties>,
    env: TelemetryEnv,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS });
    }

    // Friendly root page — useful when someone hits the URL in a browser.
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/info")) {
      return withCors(
        new Response(
          JSON.stringify(
            {
              name: "msstate-policies-mcp",
              version: "1.2.0",
              runtime: "cloudflare-workers",
              policies: POLICIES.length,
              builtAt: corpus.builtAt,
              source: corpus.source,
              endpoints: {
                mcp: "POST /mcp (JSON-RPC 2.0)",
                health: "GET /health",
              },
              repo: "https://github.com/3uLLd0gs/msstate-mcp",
              note: "Unofficial. Verify against the official source at policies.msstate.edu.",
            },
            null,
            2,
          ),
          { headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return withCors(
        new Response(
          JSON.stringify(
            {
              status: "ok",
              policies: POLICIES.length,
              builtAt: corpus.builtAt,
            },
            null,
            2,
          ),
          { headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    // MCP JSON-RPC endpoint.
    if (request.method === "POST" && url.pathname === "/mcp") {
      // N4: reject oversize bodies BEFORE request.json() runs. MAX_QUERY_CHARS
      // (4096) only fires on tool args after parse; without this gate, a 50MB
      // JSON body whose query field is small still costs us full JSON-parse
      // CPU. 64 KB is more than 10x the largest legitimate JSON-RPC envelope
      // we ever produce.
      //
      // v1.0.2: fail-closed on missing / non-numeric Content-Length. Codex
      // review surfaced that `Number(null ?? "0")` was 0, which bypassed the
      // 64K cap for chunked or header-omitted requests. Cloudflare's runtime
      // currently always sets Content-Length (so the bypass wasn't exploitable
      // in practice), but defense-in-depth: require a finite, non-negative,
      // ≤ 64 KB value. Every legitimate MCP client sends Content-Length.
      const contentLengthHeader = request.headers.get("content-length");
      const contentLength = contentLengthHeader === null ? NaN : Number(contentLengthHeader);
      if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > 64_000) {
        return withCors(
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32600, message: "Request too large or missing Content-Length." },
            }),
            { status: 413, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      let body: JsonRpcRequest;
      try {
        body = (await request.json()) as JsonRpcRequest;
      } catch (err) {
        // Don't echo (err as Error).message to the client — a malformed body's
        // exception text could leak parser internals or mirror attacker input
        // back into a response. Log server-side via the platform's runtime
        // logs and return a generic JSON-RPC parse error.
        console.error("MCP parse error", { name: (err as Error)?.name });
        return withCors(
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: "Parse error. Body must be valid JSON-RPC 2.0." },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      try {
        const response = await handleRpc(body, env, request);
        if (response === null) {
          return withCors(new Response(null, { status: 202 }));
        }
        return withCors(
          new Response(JSON.stringify(response), {
            headers: { "Content-Type": "application/json" },
          }),
        );
      } catch (err) {
        // Don't echo (err as Error).message to the client — could leak
        // internal paths, stack frames, or partially-evaluated state. Log
        // server-side via the platform's runtime logs and return a
        // generic message with the request id for correlation.
        //
        // N5: log only structured fields, not the bare `err` — passing the
        // Error object lets CF Workers Logs auto-serialize err.stack, which
        // leaks internal paths to anyone with dashboard access.
        console.error("MCP handler error", {
          method: body.method,
          name: (err as Error)?.name,
          message: (err as Error)?.message,
        });
        return withCors(
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id ?? null,
              error: {
                code: -32603,
                message: "Internal server error. The request id is in `id`.",
              },
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
    }

    return withCors(new Response("Not found. POST /mcp for the MCP endpoint.", { status: 404 }));
  },
};
