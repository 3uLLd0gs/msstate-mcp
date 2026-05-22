# Trust-Surface Follow-up (v1.2.8) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close five concrete defects discovered in a live MCP investigation that hurt downstream answer quality (especially in clients that quote tool output literally, e.g. ChatGPT Developer Mode), without changing the public tool surface.

**Architecture:** Each defect is fixed independently as its own TDD-driven task. No new tools, no new corpus sources, no security-score regression. Worker mirror and stdio bundle stay in sync. Patch release v1.2.7 → v1.2.8.

**Tech Stack:** TypeScript (esbuild → CJS bundle), Cloudflare Workers (worker mirror), Node test runner (`tsx --test`), Zod, Cheerio.

---

## Background

Investigation on 2026-05-21 identified five defects in the live Worker (https://msstate-policies-mcp.mminsub90.workers.dev/mcp):

1. **`find_msu_date` ships per-row `synonyms` arrays.** The CalendarRow contract in `src/calendars/types.ts:77-82` says synonyms are "stripped from `find_msu_date` JSON-RPC responses". The handler does NOT strip them — `worker/src/index.ts:2844` and `msstate-policies/src/tools/find_msu_date.ts:56-59` spread `h.row` whole and only omit `contentHash`. Effect: ~500-700 tokens of zero-value indexing noise per call; downstream models quote synonyms as if they were MSU's wording.
2. **`citation_card` returns hard-coded `confidence: "high"` for any BM25 hit in `calendar` / `courses` / `emergency` / `dining` domains.** `src/citation/router.ts:200-212` (calendar), 214-228 (courses), 230-244 (emergency), 264-276 (dining) all set `"high"` regardless of token overlap. Reproduced live: claim "MSU spring break runs March 9-13, 2026" → cited row "MSU-Meridian Commencement", `confidence: "high"`. Trust surface is broken.
3. **`plan_semester` crashes the Worker** with HTTP 503 / Cloudflare error 1102 on realistic inputs (`{department:"CSE", completed_courses:["CSE 1284","CSE 2383","MA 1713","MA 1723"]}`). Root cause: `src/courses/planner.ts:97-134` enumerates up to 5-element subsets of `MAX_CANDIDATE_POOL = 80`, i.e. up to C(80,5) ≈ 24M tuples before the credit-hour filter prunes — over the Worker's CPU budget.
4. **`match_online_program` ships parser garbage as data.** Live result: `application_deadline_next: {term: "Summer", date_text: "WFA 87"}` for Conservation Education. Source: `src/online/parser.ts:543-555` (BAS-style fallback) accepts any text inside `<strong id="deadline">` as `date_text` with no date-plausibility check.
5. **`get_msu_hr_benefit(leave)` returns empty `structured.accruals` with `parse_warnings: ["leave_accrual_rate_not_found"]`** because the `/benefits/leave/` HR landing page describes procedures, not accrual rates (the rates live in the linked OP). `src/hr/benefits.ts:46-61` works correctly given the input — the page just doesn't contain extractable data. Fix is informational: when accruals empty, surface the linked policy URL discovered in the page body so the model has a path forward.

Side finding: `msstate-policies/package.json` `test` script omits `tests/hr/*.test.ts`. HR tests exist on disk but never run via `npm test`. Will fix as Task 6.

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `msstate-policies/src/tools/find_msu_date.ts` | modify | strip synonyms/score before wire serialization |
| `msstate-policies/src/tools/get_msu_calendar.ts` | modify | same strip applied to calendar getter |
| `worker/src/index.ts` | modify | mirror strip in worker handlers; mirror citation-domain overlap; mirror planner pool cap; (no new descriptors) |
| `msstate-policies/src/citation/router.ts` | modify | claim-vs-row token overlap gate for calendar/courses/emergency/dining searchers |
| `msstate-policies/src/courses/planner.ts` | modify | reduce `MAX_CANDIDATE_POOL` to 30 + deterministic pre-sort |
| `msstate-policies/src/online/parser.ts` | modify | date-plausibility regex on Pattern-B deadline fallback |
| `msstate-policies/src/hr/benefits.ts` | modify | surface `accruals_canonical_source_url` when accruals empty (extracted from page HTML at build time) |
| `msstate-policies/src/hr/types.ts` | modify | add `accruals_canonical_source_url?: string \| null` to `HrLeaveStructured` |
| `msstate-policies/tests/tool-find-msu-date.test.ts` | modify | add wire-format regression test |
| `msstate-policies/tests/citation/router.test.ts` | modify | add overlap-downgrade tests for calendar/courses/emergency/dining |
| `msstate-policies/tests/courses/planner.test.ts` | modify | add CSE-like input that previously crashed; assert returns under budget |
| `msstate-policies/tests/online/parser-program.test.ts` | modify | add "WFA 87"-style fixture; assert deadline rejected as implausible |
| `msstate-policies/tests/hr/parser-leave-structured.test.ts` | modify | add fixture with linked-policy URL; assert canonical_source_url extracted |
| `msstate-policies/eval/citation.jsonl` | modify | add ≥2 cross-domain cases where a wrong row had been ranked top |
| `msstate-policies/package.json` | modify | add `tests/hr/*.test.ts` to the `test` script; bump version to 1.2.8 |
| `tools/security-checklist.sh` | modify | add SYN7 (synonyms not in wire response) +5 pts; bump expected score 330 → 335 |
| `CLAUDE.md` | modify | append v1.2.8 entry + updated security-score history |
| `worker/wrangler.toml` (if present) | leave | no change |

---

## Conventions

- Test runner: `npm test` from `msstate-policies/`. Single-test invocation: `tsx --test tests/<path>` (relative to `msstate-policies/`).
- After every code change, run `npm test` from `msstate-policies/`. Do not move to next task until green.
- Worker bundles are *not* automatically regenerated. After modifying `msstate-policies/src/`, run `npm run build` from `msstate-policies/` to update `dist/` (which is committed). For changes to `worker/src/`, the Worker is deployed via the `corpus-release.yml` / `dining-refresh.yml` GitHub Actions — do not deploy from this plan; the merge does that.
- Security checklist: run `bash tools/security-checklist.sh | tail -1` after each task. Score must stay ≥ 330 throughout; rises to 335 after Task 7.
- Commit per task. Use Conventional Commits style consistent with existing log (e.g., `fix(calendar): strip synonyms from wire response (defect #1)`).

---

### Task 1: Strip `synonyms` (and `score`) from `find_msu_date` and `get_msu_calendar` wire responses

**Defect:** see Background #1. The CalendarRow contract documents that synonyms are stripped; the handler doesn't actually strip them.

**Files:**
- Modify: `msstate-policies/src/tools/find_msu_date.ts:105`
- Modify: `msstate-policies/src/tools/get_msu_calendar.ts` (similar strip on the rows it returns)
- Modify: `worker/src/index.ts:2888` (`find_msu_date` case) and the `get_msu_calendar` case
- Modify: `msstate-policies/tests/tool-find-msu-date.test.ts`

- [ ] **Step 1: Write the failing wire-format test**

Open `msstate-policies/tests/tool-find-msu-date.test.ts` and add at the end of the file:

```ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { find_msu_date } from "../src/tools/find_msu_date.js";

describe("find_msu_date wire format (defect #1)", () => {
  test("response rows do NOT contain `synonyms` or `score` keys", async () => {
    const res = await find_msu_date.handler({ q: "spring break" });
    const payload = JSON.parse(res.content[0].text);
    assert.ok(Array.isArray(payload.matches), "matches must be an array");
    assert.ok(payload.matches.length > 0, "expected at least one calendar match");
    for (const row of payload.matches) {
      assert.equal(row.synonyms, undefined, `row.synonyms must be stripped from wire response (row.event=${row.event})`);
      // score is a debug field; we strip it too for the same reason.
      assert.equal(row.score, undefined, `row.score must be stripped from wire response (row.event=${row.event})`);
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd msstate-policies && npx tsx --test tests/tool-find-msu-date.test.ts
```

Expected: fails on the `row.synonyms must be stripped` assertion (synonyms array present).

- [ ] **Step 3: Fix the stdio `find_msu_date` handler**

In `msstate-policies/src/tools/find_msu_date.ts:105`, replace:

```ts
    // v0.5.0: strip internal contentHash from wire response.
    const wireMatches = matches.map(({ contentHash: _omit, ...rest }) => rest);
```

with:

```ts
    // v0.5.0: strip internal contentHash from wire response.
    // v1.2.8 (defect #1): also strip `synonyms` (BM25 index-time artifact;
    // the row-type docs already say this is stripped) and `score` (debug field).
    const wireMatches = matches.map(({
      contentHash: _omit1,
      synonyms: _omit2,
      score: _omit3,
      ...rest
    }) => rest);
```

- [ ] **Step 4: Fix the stdio `get_msu_calendar` handler**

Open `msstate-policies/src/tools/get_msu_calendar.ts`. Find the handler section that returns the row list (search for the JSON.stringify call inside the handler). Apply the same strip on each row before serialization. If the handler does `JSON.stringify({rows})` directly, replace with:

```ts
const wireRows = rows.map(({
  contentHash: _omit1,
  synonyms: _omit2,
  ...rest
}) => rest);
```

and reference `wireRows` in the serialization. (No `score` to strip here — `get_msu_calendar` is a getter, not a search.)

- [ ] **Step 5: Fix the worker mirror**

In `worker/src/index.ts:2886-2888`, replace:

```ts
      // Strip contentHash from the wire response: it's a build-time
      // dedup/cache key, never useful to clients, and not worth the bytes.
      const wireMatches = matches.map(({ contentHash: _omit, ...rest }) => rest);
```

with:

```ts
      // v1.2.8 (defect #1): also strip `synonyms` and `score` (see stdio handler).
      const wireMatches = matches.map(({
        contentHash: _omit1,
        synonyms: _omit2,
        score: _omit3,
        ...rest
      }) => rest);
```

Then find the worker's `get_msu_calendar` case (search for `case "get_msu_calendar":`) and apply the same strip to its returned rows. Match the stdio change exactly so both surfaces stay in sync.

- [ ] **Step 6: Run the test to verify it passes**

```bash
cd msstate-policies && npx tsx --test tests/tool-find-msu-date.test.ts
```

Expected: passes.

- [ ] **Step 7: Run the full test suite to confirm no regression**

```bash
cd msstate-policies && npm test
```

Expected: all passing. If `tool-get-msu-calendar.test.ts` regresses, the test was likely asserting the presence of synonyms (it shouldn't be) — read it and update if it was asserting on internal fields.

- [ ] **Step 8: Rebuild the stdio bundle**

```bash
cd msstate-policies && npm run build
```

Verify `dist/index.js` updated. Re-run `npm test` after the rebuild to confirm.

- [ ] **Step 9: Commit**

```bash
git add msstate-policies/src/tools/find_msu_date.ts \
        msstate-policies/src/tools/get_msu_calendar.ts \
        msstate-policies/dist/index.js \
        worker/src/index.ts \
        msstate-policies/tests/tool-find-msu-date.test.ts
git commit -m "$(cat <<'EOF'
fix(calendar): strip synonyms + score from find_msu_date / get_msu_calendar wire responses

The CalendarRow contract in src/calendars/types.ts:77-82 already documented
that `synonyms` are stripped from find_msu_date JSON-RPC responses, but the
handler only stripped `contentHash`. Effect: ~500-700 tokens of BM25
index-time noise per call, which downstream models (esp. those that quote
tool output literally) treat as authoritative MSU wording.

Defect #1 in 2026-05-21 trust-surface investigation. Worker mirror updated.
EOF
)"
```

---

### Task 2: Gate citation-card confidence on claim-vs-row token overlap

**Defect:** see Background #2. `searchCalendarDomain`, `searchCoursesDomain`, `searchEmergencyDomain`, `searchDiningDomain` all return hard-coded `confidence: "high"`. Need to downgrade when the claim's content words don't appear in the matched row.

**Files:**
- Modify: `msstate-policies/src/citation/router.ts:200-276`
- Modify: `worker/src/index.ts` (mirror in citation router section — search for `searchCalendarDomain` / `searchCoursesDomain` / etc.)
- Modify: `msstate-policies/tests/citation/router.test.ts`
- Modify: `msstate-policies/eval/citation.jsonl`

- [ ] **Step 1: Write failing test for calendar overlap downgrade**

Open `msstate-policies/tests/citation/router.test.ts` and append:

```ts
import { setCalendarRows } from "../../src/calendars/corpus.js";
import type { CalendarRow } from "../../src/calendars/types.js";

describe("citation_card confidence overlap gate (defect #2)", () => {
  test("calendar: claim with no event-token overlap downgrades to low/none", async () => {
    const rows: CalendarRow[] = [
      {
        source: "academic_calendar",
        event: "MSU-Meridian Commencement",
        start: "2026-05-09", end: "2026-05-09",
        term: "Spring 2026",
        source_url: "https://www.registrar.msstate.edu/calendars/academic-calendar/2026/spring",
        retrieved_at: "2026-05-13T00:00:00Z",
        citation: "[MSU-Meridian Commencement, Spring 2026](https://www.registrar.msstate.edu/calendars/academic-calendar/2026/spring)",
      },
      {
        source: "academic_calendar",
        event: "Spring Break - No Classes Scheduled",
        start: "2026-03-09", end: "2026-03-13",
        term: "Spring 2026",
        source_url: "https://www.registrar.msstate.edu/calendars/academic-calendar/2026/spring",
        retrieved_at: "2026-05-13T00:00:00Z",
        citation: "[Spring Break - No Classes Scheduled, Spring 2026](https://www.registrar.msstate.edu/calendars/academic-calendar/2026/spring)",
      },
    ];
    setCalendarRows(rows);

    // If the top BM25 hit happens to be the commencement row but the claim
    // is about spring break, confidence must NOT be "high".
    const card = await searchInDomain("MSU spring break runs March 9-13, 2026", "calendar");
    assert.notEqual(card.confidence, "high",
      `confidence must not be "high" when claim tokens don't overlap matched row's event (got reason=${card.reason})`);
  });

  test("calendar: claim with strong event-token overlap stays high", async () => {
    const rows: CalendarRow[] = [{
      source: "academic_calendar",
      event: "Spring Break - No Classes Scheduled",
      start: "2026-03-09", end: "2026-03-13",
      term: "Spring 2026",
      source_url: "https://www.registrar.msstate.edu/calendars/academic-calendar/2026/spring",
      retrieved_at: "2026-05-13T00:00:00Z",
      citation: "[Spring Break - No Classes Scheduled, Spring 2026](https://www.registrar.msstate.edu/calendars/academic-calendar/2026/spring)",
    }];
    setCalendarRows(rows);
    const card = await searchInDomain("MSU spring break is in March", "calendar");
    assert.equal(card.confidence, "high");
  });
});
```

If `setCalendarRows` doesn't exist as a test seam, check `src/calendars/corpus.ts` for the equivalent setter or add one (export the rows reference). Use whatever the existing calendar tests use (see `tests/calendar-search.test.ts` for the pattern).

- [ ] **Step 2: Run the new tests to verify they fail**

```bash
cd msstate-policies && npx tsx --test tests/citation/router.test.ts
```

Expected: the overlap-downgrade test fails (confidence is `"high"`).

- [ ] **Step 3: Add the overlap helper and gate `searchCalendarDomain`**

In `msstate-policies/src/citation/router.ts`, just below the `snippet` helper around line 146, add:

```ts
const STOPWORDS = new Set([
  "the","a","an","of","for","to","in","on","at","is","are","was","were","be","been",
  "and","or","but","this","that","these","those","msu","msstate","mississippi","state",
  "university","i","it","its","you","your","not","no","yes","when","what","which","how",
]);

function contentTokens(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of (s ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3) continue;
    if (STOPWORDS.has(w)) continue;
    out.add(w);
  }
  return out;
}

/** Fraction of claim content-tokens that appear in the matched-row text.
 *  Returns 0 when there are no content tokens in the claim. */
function overlapRatio(claim: string, rowText: string): number {
  const a = contentTokens(claim);
  const b = contentTokens(rowText);
  if (a.size === 0) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / a.size;
}
```

Then replace the calendar searcher (lines 200-212) with:

```ts
async function searchCalendarDomain(claim: string): Promise<CitationCard> {
  const hits = searchCalendarRows(claim, 1);
  if (!hits || hits.length === 0) return none(claim, "calendar", "no calendar row matched");
  const row = hits[0].row;
  const rowText = `${row.event ?? ""} ${row.term ?? ""} ${row.description ?? ""}`;
  const ratio = overlapRatio(claim, rowText);
  // ratio thresholds: chosen so a claim like "MSU spring break runs March 9-13, 2026"
  // (content tokens: spring, break, runs, march) against an MSU-Meridian Commencement
  // row (content tokens: meridian, commencement, spring) → ratio ~= 1/4 = 0.25 → "low";
  // a claim that mostly matches stays "high".
  const conf: "high" | "medium" | "low" =
    ratio >= 0.5 ? "high" : ratio >= 0.25 ? "medium" : "low";
  const dateText = row.end && row.end !== row.start ? `${row.start} → ${row.end}` : row.start;
  return {
    claim, domain: "calendar", source_url: row.source_url ?? null,
    source_title: row.event ?? row.source,
    last_updated: row.retrieved_at ?? null,
    snippet: snippet(`${row.event} (${dateText})${row.description ? ": " + row.description : ""}`),
    confidence: conf,
    reason: `calendar match (source=${row.source}, score=${hits[0].score.toFixed(2)}, overlap=${ratio.toFixed(2)})`,
  };
}
```

- [ ] **Step 4: Apply the same overlap gate to courses, emergency, dining**

For `searchCoursesDomain` (lines 214-228), replace the hard-coded `"high"` with an overlap check between the claim and `${course.title} ${course.description}`:

```ts
async function searchCoursesDomain(claim: string): Promise<CitationCard> {
  const m = claim.match(/\b([A-Z]{3,4})\s(\d{4})\b/);
  if (!m) return none(claim, "courses", "no course-code regex match in claim");
  const code = `${m[1]} ${m[2]}`;
  const course = getCourse(code);
  if (!course) return none(claim, "courses", `course ${code} not in catalog corpus`);
  const corpus = getCourseCorpus();
  const rowText = `${course.code} ${course.title} ${course.description ?? ""}`;
  const ratio = overlapRatio(claim, rowText);
  // The exact code match is itself strong signal; we only downgrade when the
  // surrounding claim has near-zero overlap with the course's title/description.
  const conf: "high" | "medium" | "low" =
    ratio >= 0.3 ? "high" : ratio >= 0.1 ? "medium" : "low";
  return {
    claim, domain: "courses", source_url: course.source_url,
    source_title: `${course.code}: ${course.title}`,
    last_updated: corpus?.scraped_at ?? null,
    snippet: snippet(course.description),
    confidence: conf,
    reason: `exact course-code match on ${code} (overlap=${ratio.toFixed(2)})`,
  };
}
```

For `searchEmergencyDomain` (lines 230-244) — already gated by slug match, but the slug match alone is not strong enough when the claim is about something unrelated that just happens to contain the slug as substring. Add overlap:

```ts
async function searchEmergencyDomain(claim: string): Promise<CitationCard> {
  const c = getEmergencyCorpus();
  if (!c) return none(claim, "emergency", "emergency corpus not loaded");
  const claimLower = claim.toLowerCase();
  const guideline = c.guidelines.find((g) => claimLower.includes(g.slug.replace(/-/g, " ")));
  if (!guideline) return none(claim, "emergency", "no slug match in emergency guidelines");
  const ratio = overlapRatio(claim, `${guideline.title} ${guideline.body_markdown}`);
  const conf: "high" | "medium" | "low" =
    ratio >= 0.3 ? "high" : ratio >= 0.1 ? "medium" : "low";
  return {
    claim, domain: "emergency", source_url: guideline.url, source_title: guideline.title,
    last_updated: c.builtAt ?? null,
    snippet: snippet(guideline.body_markdown), confidence: conf,
    reason: `slug match in emergency guideline (${guideline.slug}, overlap=${ratio.toFixed(2)})`,
  };
}
```

For `searchDiningDomain` (lines 264-276):

```ts
async function searchDiningDomain(claim: string): Promise<CitationCard> {
  const c = getDiningCorpus();
  if (!c) return none(claim, "dining", "dining corpus not loaded");
  const claimLower = claim.toLowerCase();
  const loc = c.locations.find((l) => claimLower.includes(l.name.toLowerCase()));
  if (!loc) return none(claim, "dining", "no dining-location name found in claim");
  const ratio = overlapRatio(claim, `${loc.name} ${loc.hours_raw_text ?? ""}`);
  const conf: "high" | "medium" | "low" =
    ratio >= 0.3 ? "high" : ratio >= 0.1 ? "medium" : "low";
  return {
    claim, domain: "dining", source_url: loc.url ?? null, source_title: loc.name,
    last_updated: c.builtAt ?? null,
    snippet: snippet(loc.hours_raw_text ?? ""), confidence: conf,
    reason: `dining-location name match (${loc.slug}, overlap=${ratio.toFixed(2)})`,
  };
}
```

- [ ] **Step 5: Mirror the gate in the worker**

Open `worker/src/index.ts`, search for `function searchCalendarDomainW`, `searchCoursesDomainW`, `searchEmergencyDomainW`, `searchDiningDomainW` (or whichever suffix the worker uses for the citation router mirror). Apply the exact same overlap-helper + gate logic. Place the `STOPWORDS`/`contentTokens`/`overlapRatio` helpers immediately above the first `searchXxxDomainW` so they are shared.

The worker is a single bundled file — keep the mirror byte-identical in behavior to the stdio router. The CLAUDE.md note "Worker mirror inlines [...] with Hr*Worker suffix to avoid name collisions" applies.

- [ ] **Step 6: Run the citation tests to verify they pass**

```bash
cd msstate-policies && npx tsx --test tests/citation/router.test.ts tests/citation/tool-citation-card.test.ts
```

Expected: green, including the new overlap-downgrade tests.

- [ ] **Step 7: Add eval cases that demonstrate the fix**

Open `msstate-policies/eval/citation.jsonl` and append two new lines (one JSON object per line, matching the existing schema in that file — open it first to confirm the field names; typical shape is `{"id":"...","claim":"...","expected_domain":"calendar","expected_confidence_at_most":"medium"}`):

```jsonl
{"id":"defect2-cal-mismatch","claim":"MSU spring break runs March 9-13, 2026","expected_domain":"calendar","expected_confidence_at_most":"medium","note":"defect #2 regression: prior to v1.2.8 this returned an MSU-Meridian Commencement card with confidence=high"}
{"id":"defect2-cal-match","claim":"MSU spring break is in March 2026","expected_domain":"calendar","expected_confidence_at_least":"medium","note":"control: claim that should still cite spring-break row with reasonable confidence"}
```

Re-read the existing file's first line to confirm the field schema; adjust the keys to match if they differ.

- [ ] **Step 8: Run the eval harness**

```bash
cd msstate-policies && npm test
```

If the citation eval is wired into `npm test` (check `evals/` or `tests/citation/*` for the runner), confirm 19+2 = 21 cases pass. If not wired in, leave the new cases in place — they'll be picked up by the next eval pass.

- [ ] **Step 9: Rebuild bundle and commit**

```bash
cd msstate-policies && npm run build
git add msstate-policies/src/citation/router.ts \
        msstate-policies/dist/index.js \
        worker/src/index.ts \
        msstate-policies/tests/citation/router.test.ts \
        msstate-policies/eval/citation.jsonl
git commit -m "$(cat <<'EOF'
fix(citation): gate confidence on claim-vs-row token overlap (defect #2)

searchCalendarDomain, searchCoursesDomain, searchEmergencyDomain, and
searchDiningDomain previously hard-coded confidence: "high" for any
match. Live repro on 2026-05-21: claim "MSU spring break runs March
9-13, 2026" → cited row "MSU-Meridian Commencement" with confidence
"high". The trust surface was broken.

New shared overlapRatio() over content tokens drives a high/medium/low
ladder. Worker mirror updated. Adds 2 eval cases (citation.jsonl 19→21).
EOF
)"
```

---

### Task 3: Cap `plan_semester` candidate-pool enumeration to stay under the Worker CPU budget

**Defect:** see Background #3. With `MAX_CANDIDATE_POOL = 80`, the 5-deep nested loop in `generateBundles` enumerates up to C(80,5) ≈ 24M tuples before pruning — exceeds Worker CPU limit (Cloudflare error 1102).

**Files:**
- Modify: `msstate-policies/src/courses/planner.ts:72` and `:97-134`
- Modify: `msstate-policies/tests/courses/planner.test.ts` (and `tests/courses/tool-plan-semester.test.ts`)

- [ ] **Step 1: Write a failing test that exercises the previously-crashing input**

Open `msstate-policies/tests/courses/planner.test.ts` and append:

```ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { filterCandidateCourses, generateBundles } from "../../src/courses/planner.js";
import { getCourseCorpus } from "../../src/courses/corpus.js";

describe("planner enumeration budget (defect #3)", () => {
  test("CSE pool with 4 completed courses returns a result under 1 second", () => {
    const corpus = getCourseCorpus();
    if (!corpus) {
      // Local-only courseload — if corpus isn't loaded in unit tests, skip.
      return;
    }
    const completed = new Set(["CSE 1284", "CSE 2383", "MA 1713", "MA 1723"]);
    const candidates = filterCandidateCourses(corpus, "CSE", completed, undefined, undefined);
    const t0 = Date.now();
    const bundles = generateBundles(candidates, 12, 18);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 1000, `generateBundles took ${elapsed}ms; must be under 1000ms to fit Worker CPU budget`);
    assert.ok(bundles.length > 0 || candidates.length === 0,
      "expected at least one bundle when candidate pool is non-empty");
  });
});
```

- [ ] **Step 2: Run the test**

```bash
cd msstate-policies && npx tsx --test tests/courses/planner.test.ts
```

The test may already pass locally (Node has more CPU than Cloudflare Workers); the wall-clock budget of 1 s is a proxy for CF's CPU budget. If it passes locally but the Worker still crashes, also add a hard combinatorial cap check below.

- [ ] **Step 3: Cap the pool and pre-sort**

In `msstate-policies/src/courses/planner.ts:72`, change:

```ts
const MAX_CANDIDATE_POOL = 80;
```

to:

```ts
// v1.2.8 (defect #3): tightened from 80 → 30 to keep the 5-deep enumeration
// under the Cloudflare Workers CPU budget. C(30,5) = 142,506 tuples vs
// C(80,5) ≈ 24M. Pre-sort below ensures the truncation is meaningful.
const MAX_CANDIDATE_POOL = 30;
```

Then in `generateBundles` at line 97, replace:

```ts
  const pool = candidates.slice(0, MAX_CANDIDATE_POOL);
```

with:

```ts
  // v1.2.8: deterministic pre-sort by (a) numeric-hours present, (b) lower
  // course number first (intro courses preferred for sub-pools), (c) code
  // tie-break — so MAX_CANDIDATE_POOL truncation is reproducible and not
  // arbitrary insertion order from filterCandidateCourses.
  const sortedCandidates = [...candidates].sort((a, b) => {
    const aN = typeof a.hours === "number" ? 0 : 1;
    const bN = typeof b.hours === "number" ? 0 : 1;
    if (aN !== bN) return aN - bN;
    const aNum = parseInt(a.code.replace(/\D+/g, ""), 10) || 9999;
    const bNum = parseInt(b.code.replace(/\D+/g, ""), 10) || 9999;
    if (aNum !== bNum) return aNum - bNum;
    return a.code.localeCompare(b.code);
  });
  const pool = sortedCandidates.slice(0, MAX_CANDIDATE_POOL);
```

- [ ] **Step 4: Update planner.ts header comment block**

The function-level comment at lines 94-96 currently says "candidate pool is sliced to MAX_CANDIDATE_POOL first". Update to reflect the deterministic sort:

```ts
// Enumerate up-to-MAX_BUNDLE_SIZE-element subsets of candidates such that
// the credit-hour sum falls in [minCr, maxCr]. To keep this within the
// Cloudflare Workers CPU budget the candidate pool is deterministically
// sorted (numeric-hours-first, then by course number) and sliced to
// MAX_CANDIDATE_POOL = 30 first. C(30,5) = 142,506 tuples worst-case.
```

- [ ] **Step 5: Run the planner tests**

```bash
cd msstate-policies && npx tsx --test tests/courses/planner.test.ts tests/courses/tool-plan-semester.test.ts
```

Expected: all green, including the new budget test. If any existing test asserted that a specific course was in the bundle output and that course is now outside the top-30 pool, update the test to assert at the API-shape level (number of bundles, credit-hour total) rather than membership.

- [ ] **Step 6: Mirror the cap in the worker**

In `worker/src/index.ts`, search for the planner mirror (look for `MAX_CANDIDATE_POOL` or `generateBundlesW` or the planner-style nested loops). Apply the same cap (80 → 30) and the same pre-sort. Keep the helper inline within the worker bundle.

- [ ] **Step 7: Rebuild and full test**

```bash
cd msstate-policies && npm run build && npm test
```

- [ ] **Step 8: Verify live by curl after deploy is out of scope here — but document the local-Worker test**

(Don't deploy from this plan.) Note in the commit message that post-deploy, the verification call is:

```bash
curl -s -X POST 'https://msstate-policies-mcp.mminsub90.workers.dev/mcp' \
  -H 'Content-Type: application/json' -H 'Accept: application/json' \
  -H 'User-Agent: Mozilla/5.0 msstate-debug/1.0' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"plan_semester","arguments":{"department":"CSE","completed_courses":["CSE 1284","CSE 2383","MA 1713","MA 1723"]}}}'
```

Expected: HTTP 200 with a non-empty `candidates` array, no Cloudflare 1102.

- [ ] **Step 9: Commit**

```bash
git add msstate-policies/src/courses/planner.ts \
        msstate-policies/dist/index.js \
        worker/src/index.ts \
        msstate-policies/tests/courses/planner.test.ts
git commit -m "$(cat <<'EOF'
fix(plan_semester): cap candidate pool at 30 with deterministic pre-sort (defect #3)

Live repro on 2026-05-21: plan_semester(department=CSE, completed=[CSE 1284,
CSE 2383, MA 1713, MA 1723]) returns Cloudflare 1102 from the hosted Worker
because the 5-deep nested enumeration over MAX_CANDIDATE_POOL=80 hits
C(80,5) ≈ 24M tuples before the credit-hour filter prunes — over CF's CPU
budget per request.

Tightens MAX_CANDIDATE_POOL to 30 (C(30,5) = 142,506) and pre-sorts the
candidate set deterministically so the truncation is reproducible rather
than dependent on filterCandidateCourses iteration order.
EOF
)"
```

---

### Task 4: Validate the "BAS-style" online-program deadline against a date-plausibility regex

**Defect:** see Background #4. Pattern-B fallback at `src/online/parser.ts:540-555` accepts any text inside `<strong id="deadline">` as `date_text`. Live repro: Conservation Education returns `{"term":"Summer","date_text":"WFA 87"}`.

**Files:**
- Modify: `msstate-policies/src/online/parser.ts:540-555`
- Modify: `msstate-policies/tests/online/parser-program.test.ts`
- Modify: `msstate-policies/src/online/types.ts` if adding a new parse_warning (`deadline_implausible`)

- [ ] **Step 1: Confirm the existing OnlineParseWarning union**

```bash
grep -n "OnlineParseWarning" /Users/minsub/vscode/msstate-mcp/msstate-mcp/msstate-policies/src/online/types.ts
```

Expected: a union type like `"no_contacts_extracted" | "no_deadlines_extracted" | "tuition_unparsed" | "admissions_section_missing" | "format_field_missing"`. Add `| "deadline_implausible"` to the union in `src/online/types.ts`.

- [ ] **Step 2: Write a failing parser test using a fixture HTML snippet**

In `msstate-policies/tests/online/parser-program.test.ts`, append:

```ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { parseProgramHtml } from "../../src/online/parser.js";

describe("parseProgramHtml deadline plausibility (defect #4)", () => {
  test("rejects deadline date_text that doesn't look like a date", () => {
    const html = `
      <html><body><main>
        <h1>Master of Conservation Education</h1>
        <div class="quickInner">
          <p>Next Application Deadline: <strong id="deadline">WFA 87</strong></p>
        </div>
        <div class="tuitioncowbell"><table><tr><td>Tuition per credit hour</td><td>$606.00</td></tr></table></div>
      </main></body></html>
    `;
    const result = parseProgramHtml({
      slug: "conservationed", html, url: "https://www.online.msstate.edu/conservationed",
    });
    // Either application_deadlines is empty OR no item has date_text === "WFA 87"
    for (const d of result.application_deadlines) {
      assert.notEqual(d.date_text, "WFA 87",
        "implausible date_text 'WFA 87' must be filtered out");
    }
    assert.ok(
      result.parse_warnings.includes("deadline_implausible") ||
      result.parse_warnings.includes("no_deadlines_extracted"),
      `expected deadline_implausible or no_deadlines_extracted warning, got: ${JSON.stringify(result.parse_warnings)}`
    );
  });

  test("accepts plausible deadline date_text", () => {
    const html = `
      <html><body><main>
        <div class="quickInner">
          <p>Fall Semester: <strong id="deadline">August 1</strong></p>
        </div>
      </main></body></html>
    `;
    const result = parseProgramHtml({
      slug: "demo", html, url: "https://www.online.msstate.edu/demo",
    });
    assert.ok(result.application_deadlines.length > 0, "plausible date_text must be retained");
    assert.equal(result.application_deadlines[0].date_text, "August 1");
  });
});
```

Note: the exact `parseProgramHtml` signature may differ — check the file to confirm. If it takes `(html, slug, url)` positionally, adjust the call. The signature is at `src/online/parser.ts:417`.

- [ ] **Step 3: Run the test to verify it fails**

```bash
cd msstate-policies && npx tsx --test tests/online/parser-program.test.ts
```

Expected: the "WFA 87" test fails (it's currently retained).

- [ ] **Step 4: Add a plausibility helper and gate the BAS-style fallback**

In `msstate-policies/src/online/parser.ts`, just above `extractDeadlines` (around line 233), add:

```ts
// v1.2.8 (defect #4): a date_text is plausible only if it contains at least
// one of: a month name, a "rolling" / "continuous" / "open" phrase, an ISO
// date, or "N/A" / "TBD". Pure course-code-shaped strings like "WFA 87"
// fail and are rejected.
const PLAUSIBLE_DATE_RE = new RegExp(
  [
    "\\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\b",
    "\\b(rolling|continuous|open|year[-\\s]round|see\\s+website|n/?a|tbd|tba)\\b",
    "\\b\\d{4}-\\d{2}-\\d{2}\\b",                      // ISO
    "\\b\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\b",            // M/D[/Y]
  ].join("|"),
  "i",
);

export function isPlausibleDeadlineText(s: string): boolean {
  if (!s) return false;
  return PLAUSIBLE_DATE_RE.test(s);
}
```

Then in the Pattern-B fallback (around line 543), replace:

```ts
  // Fallback A.3: quickInner deadlines (BAS style)
  if (application_deadlines.length === 0) {
    const seen = new Set<string>();
    $("strong#deadline").each((_, el) => {
      const $strong = $(el);
      const dateText = $strong.text().trim();
      if (!dateText) return;
      const $block = $strong.closest("div.quickInner");
      const blockText = $block.text().replace(/\s+/g, " ").trim();
      const termMatch = blockText.match(/\b(Spring|Summer|Fall|Winter)\s+(?:Semester|Term|\d{4})?/i);
      const term = termMatch ? termMatch[0].trim() : "Next Application Deadline";
      const key = `${term.toLowerCase()}|${dateText.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      application_deadlines.push({ term, date_text: dateText });
    });
  }
```

with:

```ts
  // Fallback A.3: quickInner deadlines (BAS style)
  // v1.2.8 (defect #4): reject implausible date_text (e.g., "WFA 87" leaked
  // from a misused strong#deadline element on the conservationed page).
  let implausibleSeen = false;
  if (application_deadlines.length === 0) {
    const seen = new Set<string>();
    $("strong#deadline").each((_, el) => {
      const $strong = $(el);
      const dateText = $strong.text().trim();
      if (!dateText) return;
      if (!isPlausibleDeadlineText(dateText)) {
        implausibleSeen = true;
        return;
      }
      const $block = $strong.closest("div.quickInner");
      const blockText = $block.text().replace(/\s+/g, " ").trim();
      const termMatch = blockText.match(/\b(Spring|Summer|Fall|Winter)\s+(?:Semester|Term|\d{4})?/i);
      const term = termMatch ? termMatch[0].trim() : "Next Application Deadline";
      const key = `${term.toLowerCase()}|${dateText.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      application_deadlines.push({ term, date_text: dateText });
    });
  }
```

Then in the parse-warnings block around line 591, replace:

```ts
  if (application_deadlines.length === 0) parse_warnings.push("no_deadlines_extracted");
```

with:

```ts
  if (application_deadlines.length === 0) {
    parse_warnings.push(
      implausibleSeen ? "deadline_implausible" : "no_deadlines_extracted",
    );
  }
```

- [ ] **Step 5: Verify build-time ceiling for deadline_implausible**

Open `scripts/build-worker-corpus.mjs` and find the online-poison aborts (search for "refusing to ship a poisoned online corpus"). Add a ceiling for `deadline_implausible` proportionate to the existing `no_deadlines_extracted` policy. Since ~38% of programs legitimately have no deadline, we expect implausible to be rare. Choose ceiling = 5:

Look for an existing similar abort:

```js
if (no_contacts_extracted > 5) {
  console.error("refusing to ship a poisoned online corpus: no_contacts_extracted > 5");
  process.exit(1);
}
```

and add immediately after:

```js
const deadlineImplausibleCount = programs.filter(
  p => (p.parse_warnings || []).includes("deadline_implausible")
).length;
if (deadlineImplausibleCount > 5) {
  console.error(`refusing to ship a poisoned online corpus: deadline_implausible > 5 (got ${deadlineImplausibleCount})`);
  process.exit(1);
}
```

- [ ] **Step 6: Run online tests**

```bash
cd msstate-policies && npx tsx --test tests/online/parser-program.test.ts tests/online/tool-match-online-program.test.ts
```

Expected: green.

- [ ] **Step 7: Rebuild bundle and commit**

```bash
cd msstate-policies && npm run build
git add msstate-policies/src/online/parser.ts \
        msstate-policies/src/online/types.ts \
        msstate-policies/dist/index.js \
        msstate-policies/tests/online/parser-program.test.ts \
        scripts/build-worker-corpus.mjs
git commit -m "$(cat <<'EOF'
fix(online): reject implausible deadline date_text in BAS-style fallback (defect #4)

Live repro on 2026-05-21: match_online_program returned
application_deadline_next.date_text = "WFA 87" for the Conservation
Education program because the Pattern-B (`strong#deadline`) fallback
extractor accepted any inner text without a date-plausibility check.

Adds isPlausibleDeadlineText() requiring a month name / rolling phrase /
ISO date / M/D[/Y]; otherwise emits the new "deadline_implausible" parse
warning. Build aborts if deadline_implausible > 5 across the corpus.
EOF
)"
```

---

### Task 5: Surface the linked policy URL when `get_msu_hr_benefit("leave")` accruals are empty

**Defect:** see Background #5. MSU's `/benefits/leave/` page is procedural — accrual rates live in the linked OP. The structured extractor correctly returns empty; the runtime accessor should still give the model a path forward by surfacing the linked-policy URL.

**Files:**
- Modify: `msstate-policies/src/hr/types.ts` (add field)
- Modify: `msstate-policies/src/hr/benefits.ts:27-71` (extract linked policy URL from HTML; populate new field)
- Modify: `msstate-policies/src/tools/get_msu_hr_benefit.ts` (when accruals empty, append a note pointing to the policy URL)
- Modify: `msstate-policies/tests/hr/parser-leave-structured.test.ts`

- [ ] **Step 1: Add the field to `HrLeaveStructured`**

In `msstate-policies/src/hr/types.ts`, find the `HrLeaveStructured` interface and add:

```ts
  /** v1.2.8 (defect #5): when accruals[] is empty because the page is
   *  procedural rather than data-bearing, this is the URL of the linked
   *  Operating Policy that DOES carry the rates — extracted from the
   *  page body's anchor list. Null when no such anchor is found. */
  accruals_canonical_source_url: string | null;
```

- [ ] **Step 2: Write a failing parser test**

In `msstate-policies/tests/hr/parser-leave-structured.test.ts`, append:

```ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { extractLeaveStructured } from "../../src/hr/benefits.js";

describe("extractLeaveStructured canonical source URL (defect #5)", () => {
  test("when accruals empty, extracts linked policy URL from page anchors", () => {
    const html = `
      <html><body>
        <h1>Leave/Leave Without Pay</h1>
        <p>Leave accrual rates and eligibility information are detailed in the policy.</p>
        <a href="https://www.policies.msstate.edu/policy/60501">Policy: Leave/Leave Without Pay Policy</a>
      </body></html>
    `;
    const out = extractLeaveStructured(html);
    assert.equal(out.accruals.length, 0, "accruals should be empty for this procedural page");
    assert.ok(out.accruals_canonical_source_url, "must surface the linked policy URL");
    assert.match(out.accruals_canonical_source_url!, /policies\.msstate\.edu/);
  });

  test("when accruals present, canonical_source_url may be null", () => {
    const html = `
      <html><body>
        <p>12-month staff: 8 hours per month sick, 10 hours per month annual.</p>
      </body></html>
    `;
    const out = extractLeaveStructured(html);
    assert.ok(out.accruals.length > 0, "extractor finds the inline accrual line");
  });
});
```

- [ ] **Step 3: Run the test to confirm it fails**

```bash
cd msstate-policies && npx tsx --test tests/hr/parser-leave-structured.test.ts
```

Expected: fails because `accruals_canonical_source_url` doesn't exist yet.

- [ ] **Step 4: Add the canonical-source-url extraction**

In `msstate-policies/src/hr/benefits.ts:27-71`, replace the body of `extractLeaveStructured` with:

```ts
export function extractLeaveStructured(html: string): HrLeaveStructured {
  const $ = cheerio.load(html);
  const text = $("body").text().replace(/\s+/g, " ");
  const accruals: HrLeaveAccrualRow[] = [];
  const warnings: HrParseWarning[] = [];

  const fmlaMatch = text.match(/([0-9]+)\s*months?\s*(?:of\s*)?(?:tenure|service|employment)/i);
  const fmla_eligibility_months = fmlaMatch ? Number(fmlaMatch[1]) : null;

  const holidayMatch = text.match(/([0-9]{1,2})\s*paid\s*holidays?/i);
  const paid_holiday_count_annual = holidayMatch ? Number(holidayMatch[1]) : null;

  const candidateRows = text.split(/(?=\b(?:12-month|9-month|faculty|staff|administrator|employee))/i);
  for (const row of candidateRows) {
    const m = row.match(ACCRUAL_LINE_RE);
    if (!m) continue;
    const employee_type = row.split(":")[0]?.trim().slice(0, 60) || "unspecified";
    const sickMatch = row.match(/([0-9.]+)\s*hours?\s*per\s*month[^a-z]*sick/i);
    const annualMatch = row.match(/([0-9.]+)\s*hours?\s*per\s*month[^a-z]*(?:annual|vacation)/i);
    accruals.push({
      employee_type,
      sick_hours_per_month: sickMatch ? Number(sickMatch[1]) : null,
      annual_hours_per_month: annualMatch ? Number(annualMatch[1]) : null,
      notes: row.trim().slice(0, 200),
    });
  }

  // v1.2.8 (defect #5): when accruals empty, find a linked OP that probably
  // carries the rates. Heuristic: an <a> whose text contains "policy" AND
  // "leave" (case-insensitive), pointing at policies.msstate.edu.
  let accruals_canonical_source_url: string | null = null;
  if (accruals.length === 0) {
    $("a").each((_, el) => {
      if (accruals_canonical_source_url) return;
      const href = ($(el).attr("href") ?? "").trim();
      const label = $(el).text().toLowerCase();
      if (
        href.includes("policies.msstate.edu") &&
        label.includes("policy") &&
        label.includes("leave")
      ) {
        accruals_canonical_source_url = href;
      }
    });
    warnings.push("leave_accrual_rate_not_found");
  }

  return {
    accruals,
    fmla_eligibility_months,
    paid_holiday_count_annual,
    parse_warnings: warnings,
    accruals_canonical_source_url,
  };
}
```

- [ ] **Step 5: Surface the URL in the tool response**

In `msstate-policies/src/tools/get_msu_hr_benefit.ts`, find where `notes` is built up for the tool response. After the existing `NON_GOAL_NOTES.push(...)` (or in the response assembly), add:

```ts
// v1.2.8 (defect #5): when accruals are empty for category=leave, point
// the consuming model at the linked Operating Policy that DOES carry the
// rates so it has a credible path forward rather than guessing.
if (
  input.category === "leave" &&
  structured &&
  typeof structured === "object" &&
  "accruals" in structured &&
  Array.isArray((structured as any).accruals) &&
  (structured as any).accruals.length === 0 &&
  (structured as any).accruals_canonical_source_url
) {
  notes.unshift(
    `Accrual rates were not extractable from the /benefits/leave/ landing page (procedural content only). The rates are published in MSU's Leave/Leave Without Pay Policy: ${(structured as any).accruals_canonical_source_url} — fetch it via get_policy if needed.`
  );
}
```

(Locate the exact insertion point by reading the existing tool body. The `notes` variable is built from `NON_GOAL_NOTES`; insert this just before the response is returned.)

Mirror the same logic in the worker. Search `worker/src/index.ts` for the `case "get_msu_hr_benefit":` handler and apply the same shape.

- [ ] **Step 6: Run the test to verify it passes**

```bash
cd msstate-policies && npx tsx --test tests/hr/parser-leave-structured.test.ts tests/hr/tool-get-msu-hr-benefit.test.ts
```

Expected: green.

- [ ] **Step 7: Rebuild bundle and commit**

```bash
cd msstate-policies && npm run build
git add msstate-policies/src/hr/types.ts \
        msstate-policies/src/hr/benefits.ts \
        msstate-policies/src/tools/get_msu_hr_benefit.ts \
        msstate-policies/dist/index.js \
        worker/src/index.ts \
        msstate-policies/tests/hr/parser-leave-structured.test.ts
git commit -m "$(cat <<'EOF'
fix(hr): surface linked Leave policy URL when accruals not extractable (defect #5)

The /benefits/leave/ landing page is procedural — accrual rates live in
the linked Operating Policy. The build-time extractor correctly returned
an empty accruals array, but the runtime tool then gave the model a
9,000-char prose brick with no path forward.

Adds accruals_canonical_source_url to HrLeaveStructured (extracted at
build time from the page's policy anchors), and a note in the tool
response pointing the model at get_policy.
EOF
)"
```

---

### Task 6: Fix the `npm test` script so HR tests actually run

**Defect:** side finding. `msstate-policies/package.json` `test` script enumerates `tests/courses/*`, `tests/emergency/*`, `tests/tuition/*`, `tests/online/*`, `tests/dining/*`, `tests/citation/*` — but NOT `tests/hr/*`. The HR module shipped in v1.2.6 with full test coverage that has never been part of `npm test`.

**Files:**
- Modify: `msstate-policies/package.json`

- [ ] **Step 1: Write a failing assertion: the HR tests must be included**

This is a meta-test of the package.json. Add `msstate-policies/tests/npm-test-script.test.ts`:

```ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("npm test script coverage", () => {
  test("includes tests/hr/*.test.ts (defect side-finding)", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8"));
    const testScript: string = pkg.scripts?.test ?? "";
    assert.match(testScript, /tests\/hr\/\*\.test\.ts/,
      `package.json test script must include tests/hr/*.test.ts (got: ${testScript})`);
  });
});
```

Note: `__dirname` may need to be derived from `import.meta.url` under ESM. Pattern from other tests in this repo:

```ts
import { fileURLToPath } from "node:url";
const __dirname = fileURLToPath(new URL(".", import.meta.url));
```

Adjust to match the repo's existing convention by reading one of the existing test files first.

- [ ] **Step 2: Run the test to confirm it fails**

```bash
cd msstate-policies && npx tsx --test tests/npm-test-script.test.ts
```

Expected: fails (script does not include the HR path).

- [ ] **Step 3: Update the test script**

In `msstate-policies/package.json`, change:

```json
"test": "tsx --test tests/*.test.ts tests/courses/*.test.ts tests/emergency/*.test.ts tests/tuition/*.test.ts tests/online/*.test.ts tests/dining/*.test.ts tests/citation/*.test.ts",
```

to:

```json
"test": "tsx --test tests/*.test.ts tests/courses/*.test.ts tests/emergency/*.test.ts tests/tuition/*.test.ts tests/online/*.test.ts tests/dining/*.test.ts tests/citation/*.test.ts tests/hr/*.test.ts",
```

- [ ] **Step 4: Run the full suite to confirm HR tests now run and all pass**

```bash
cd msstate-policies && npm test
```

Expected: full suite green, including HR tests. If any HR test fails because it was silently broken since v1.2.6 — that is itself a finding worth surfacing. Pause the plan and report to the user before proceeding.

- [ ] **Step 5: Commit**

```bash
git add msstate-policies/package.json msstate-policies/tests/npm-test-script.test.ts
git commit -m "$(cat <<'EOF'
fix(tests): include tests/hr/*.test.ts in npm test (side finding)

HR module shipped in v1.2.6 with 10 test files (parser-contacts,
parser-forms, parser-leave-structured, parser-pages,
parser-retirement-structured, search, tool-find-msu-hr-form,
tool-find-msu-hr-info, tool-get-msu-hr-benefit, tool-list-msu-hr-contacts)
but the package.json test script never included tests/hr/*.test.ts —
so those tests were silently absent from `npm test` and CI.

Adds a meta-test that asserts the test script covers tests/hr/*.test.ts
so this can't silently regress.
EOF
)"
```

---

### Task 7: Add a SYN7 security check that asserts `synonyms` is absent from wire responses; bump score 330 → 335

**Rationale:** SYN6 currently checks `row.synonyms` is not *accessed* in `tools/` — but the leak in defect #1 is a "spread-and-omit" pattern that doesn't access the field at all. A new SYN7 check makes the wire-omit explicit and prevents future regressions.

**Files:**
- Modify: `tools/security-checklist.sh`

- [ ] **Step 1: Read the existing checklist to understand the format**

```bash
sed -n '1,40p' /Users/minsub/vscode/msstate-mcp/msstate-mcp/tools/security-checklist.sh
grep -n "SYN6\|SYN5" /Users/minsub/vscode/msstate-mcp/msstate-mcp/tools/security-checklist.sh | head -10
```

The script is a bash file with per-check pass/fail sections that accumulate a score. Read SYN5/SYN6 in full to mimic the style.

- [ ] **Step 2: Add SYN7 (+5 pts) — grep that `synonyms` is destructured out in the wire response**

Append after SYN6:

```bash
# --- SYN7 (5 pts) -----------------------------------------------------------
# Defect #1 (2026-05-21 trust-surface investigation): find_msu_date and
# get_msu_calendar must NOT ship the per-row synonyms array (BM25 index-time
# noise; downstream models quote it as MSU wording). The check confirms each
# wire-serialization site explicitly destructures `synonyms` out.
SYN7_OK=1
for f in msstate-policies/src/tools/find_msu_date.ts msstate-policies/src/tools/get_msu_calendar.ts; do
  if ! grep -qE "synonyms:\s*_omit" "$f"; then
    echo "SYN7 FAIL: $f does not destructure synonyms out of wire response"
    SYN7_OK=0
  fi
done
if ! grep -qE "synonyms:\s*_omit" worker/src/index.ts; then
  echo "SYN7 FAIL: worker/src/index.ts does not destructure synonyms out of wire response"
  SYN7_OK=0
fi
if [ $SYN7_OK -eq 1 ]; then
  echo "SYN7 PASS: synonyms stripped from wire responses"
  SCORE=$((SCORE+5))
fi
```

(Match the existing script's variable names and style — adjust `SCORE` reference if the script uses `score` or similar.)

- [ ] **Step 3: Bump the expected score in CI/README**

Search for the expected score string:

```bash
grep -rn "330\b" /Users/minsub/vscode/msstate-mcp/msstate-mcp/CLAUDE.md /Users/minsub/vscode/msstate-mcp/msstate-mcp/docs/BUILD.md /Users/minsub/vscode/msstate-mcp/msstate-mcp/.github/ 2>/dev/null | head -10
```

For each match referencing the current expected score, update to `335`.

- [ ] **Step 4: Run the checklist**

```bash
bash tools/security-checklist.sh | tail -10
```

Expected: final score is now `335` (or `335/335` depending on format), with SYN7 PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/security-checklist.sh
git commit -m "$(cat <<'EOF'
chore(security): add SYN7 (synonyms stripped from wire response), 330 → 335

SYN6 prohibited row.synonyms ACCESS in tools/, but the v1.2.8 defect #1
leak was a "spread-and-omit" pattern that never read the field. SYN7 makes
the wire-omit explicit by greping that each serialization site destructures
synonyms into a discard binding.
EOF
)"
```

---

### Task 8: Update `CLAUDE.md`, bump version, and prepare release

**Files:**
- Modify: `CLAUDE.md`
- Modify: `msstate-policies/package.json` (version 1.2.7 → 1.2.8)
- Modify: `worker/src/index.ts` (`serverInfo.version` 1.2.0 → 1.2.8 — check current value first; it lags stdio)

- [ ] **Step 1: Bump the stdio version**

In `msstate-policies/package.json`, change:

```json
"version": "1.2.7",
```

to:

```json
"version": "1.2.8",
```

- [ ] **Step 2: Bump the worker version**

In `worker/src/index.ts:3689`, change `version: "1.2.0"` to `version: "1.2.8"` so the worker's `serverInfo.version` reflects the current bundle.

- [ ] **Step 3: Add a v1.2.8 entry to CLAUDE.md**

Open `CLAUDE.md`. Find the **"### Patch release (2026-05-21) — v1.2.7 trust-surface follow-up"** section and add a new section immediately above it (so the file stays in newest-first order):

```markdown
### Patch release (2026-05-21) — v1.2.8 trust-surface follow-up #2

Five defects caught in a live-MCP investigation on 2026-05-21 (post-v1.2.7).
No new tools, no new corpus sources. Security score 330 → 335 via SYN7.

**1. `find_msu_date` shipped per-row `synonyms` (HIGH).** The CalendarRow
contract documented that synonyms are stripped from JSON-RPC responses, but
the handler only stripped `contentHash`. Live calls returned ~500-700 tokens
of BM25 index-time noise per response, which downstream models quote as if
it were MSU wording. Fix: also destructure `synonyms` and `score` out of the
wire response in `src/tools/find_msu_date.ts`, `src/tools/get_msu_calendar.ts`,
and `worker/src/index.ts`. Test: `tests/tool-find-msu-date.test.ts` asserts
no `synonyms`/`score` keys in the response.

**2. `citation_card` returned `confidence: "high"` for any BM25 hit (HIGH).**
`searchCalendarDomain`, `searchCoursesDomain`, `searchEmergencyDomain`, and
`searchDiningDomain` hard-coded `"high"` regardless of token overlap with the
matched row. Live repro: claim "MSU spring break runs March 9-13, 2026" →
cited row "MSU-Meridian Commencement", confidence "high". Fix: new
`overlapRatio()` helper in `src/citation/router.ts` gates the confidence on
claim-vs-row content-token overlap (`≥0.5` → high, `≥0.25` → medium, else
low). Mirror in worker. 2 new eval cases (`eval/citation.jsonl` 19 → 21).

**3. `plan_semester` crashed the Worker (HIGH).** `plan_semester(CSE, [4
completed courses])` returned Cloudflare error 1102. `MAX_CANDIDATE_POOL =
80` × 5-deep enumeration = up to C(80,5) ≈ 24M tuples — over the CF CPU
budget. Fix: lowered to 30 (C(30,5) = 142,506) with a deterministic pre-sort
so the truncation is reproducible. Regression test in
`tests/courses/planner.test.ts` asserts the realistic CSE input completes in
< 1 s.

**4. `match_online_program` returned junk in `application_deadline_next`
(MEDIUM).** The "BAS-style" Pattern-B fallback at
`src/online/parser.ts:540` accepted any text inside `<strong id="deadline">`
as `date_text`. Live: Conservation Education returned `date_text: "WFA 87"`.
Fix: new `isPlausibleDeadlineText()` helper requires a month name / rolling
phrase / ISO date / M/D[/Y] — otherwise emits the new `deadline_implausible`
parse warning. Build aborts if `deadline_implausible > 5` across the corpus.

**5. `get_msu_hr_benefit("leave")` returned empty `structured.accruals`
without a path forward (MEDIUM).** The `/benefits/leave/` landing page is
procedural — accrual rates live in the linked Operating Policy. Extractor
behavior was correct (`leave_accrual_rate_not_found`); the runtime tool
left the model holding a 9,000-char prose brick. Fix: new
`HrLeaveStructured.accruals_canonical_source_url` field is populated at
build time from the page's `policies.msstate.edu` anchor whose label
contains both "policy" and "leave". The tool prepends a note pointing
`get_policy` at that URL when accruals empty.

**Side finding (LOW):** `msstate-policies/package.json` `test` script
omitted `tests/hr/*.test.ts`. HR tests existed since v1.2.6 but never
ran via `npm test`. Fixed in this release; new meta-test
`tests/npm-test-script.test.ts` asserts the script enumerates `tests/hr/`.

**Security check (+5 pts, 330 → 335):**
- SYN7 (5 pts): `find_msu_date`, `get_msu_calendar`, and worker mirror
  must destructure `synonyms` into a discard binding when serializing the
  wire response. Complements SYN6 (which prohibits `row.synonyms` ACCESS
  in `tools/`) by catching the spread-and-omit leak pattern.
```

Update the score-history string in the **"After any change in scope..."** paragraph at the top of CLAUDE.md to insert `335 (was 330 pre-v1.2.8)` ahead of the existing `330` entry.

- [ ] **Step 4: Run the full security checklist + test suite as final acceptance**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
bash tools/security-checklist.sh | tail -3
cd msstate-policies && npm test
```

Expected:
- Security score line shows `335` (or `335/335`).
- All tests pass.

- [ ] **Step 5: Rebuild bundle one final time**

```bash
cd msstate-policies && npm run build
```

- [ ] **Step 6: Commit the version bump + CLAUDE.md**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add CLAUDE.md \
        msstate-policies/package.json \
        msstate-policies/dist/index.js \
        worker/src/index.ts
git commit -m "$(cat <<'EOF'
chore(release): v1.2.8 trust-surface follow-up #2

Five defects + one side finding from the 2026-05-21 live-MCP investigation.
No new tools or corpus sources. Security score 330 → 335 via SYN7.

See CLAUDE.md "Patch release (2026-05-21) — v1.2.8" for the per-defect
write-up.
EOF
)"
```

- [ ] **Step 7: (Optional, only if user requests release) push and tag**

Do NOT push or tag without explicit user confirmation. If asked:

```bash
git push origin HEAD
git tag v1.2.8 && git push origin v1.2.8
```

The existing GitHub Actions (`corpus-release.yml`, `dining-refresh.yml`) will pick up the new bundle / push to npm on the appropriate schedule.

---

## Acceptance checklist

After all 8 tasks:

- [ ] `npm test` green from `msstate-policies/`, including new tests for defects #1-#5 and Task 6's meta-test.
- [ ] `bash tools/security-checklist.sh | tail -1` reports `335` (or `335/335`).
- [ ] `msstate-policies/dist/index.js` regenerated and committed.
- [ ] `worker/src/index.ts` updated for all five defects (mirror parity with stdio).
- [ ] CLAUDE.md has a v1.2.8 entry; package.json version is 1.2.8.
- [ ] Live verification (post-deploy, out of band):
  - `find_msu_date` response contains no `synonyms` / `score` keys.
  - `citation_card` for a mismatched claim returns confidence `low` or `medium`, not `high`.
  - `plan_semester(CSE, [4 completed])` returns HTTP 200 with a non-empty candidates array.
  - `match_online_program` for Conservation Education returns no `application_deadline_next` with `date_text` like a course code.
  - `get_msu_hr_benefit("leave")` response's `notes[0]` contains a `policies.msstate.edu` URL.

---

## Out of scope (deferred)

- Adding MCP `outputSchema` to tool descriptors. Would help GPT-5 structure tool output more reliably but is a wider change touching all 33 tool descriptors.
- Moving the post-call RULES from tool `description` fields into response `notes` fields. Touches every tool; treat as its own brainstorm + plan.
- Live-scraping the Leave/Leave Without Pay Operating Policy to actually extract accrual rates. The v1.2.8 fix gives the model a pointer; doing the structured extraction from the OP PDF is its own work item.
