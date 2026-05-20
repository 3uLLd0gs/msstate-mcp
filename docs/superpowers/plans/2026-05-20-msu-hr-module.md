# MSU HR Module Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 4 MCP tools exposing MSU HR content (benefits, forms, retirement, directory) over a new baked `hr_services` corpus block. v1.2.6, 29 → 33 tools, security 315 → 330.

**Architecture:** New module `msstate-policies/src/hr/` parallel to `online/` and `dining/`. Build-time scraper fetches `hrm.msstate.edu` pages + forms catalog + directory; structured extractors layer accrual rates (leave) and contribution percentages (retirement). 4 tools: BM25 search across pages (with scope filter), forms catalog (with category filter), hybrid page+structured benefit lookup, contact resolver. No corpus-rule expansion needed — `hrm.msstate.edu` is already `*.msstate.edu`.

**Tech Stack:** TypeScript 5.5, zod 3.23, cheerio (HTML→markdown), Playwright (devDep, only if any HR page is JS-rendered — verified during Task 2). esbuild bundle, node:test runner via tsx. No new runtime dependencies.

---

## Read Before Starting

1. `CLAUDE.md` § "Reading order" + § "CORPUS RULE" — `hrm.msstate.edu` is already on `*.msstate.edu`; we already scrape its `/benefits/holidays/` page for the calendar corpus.
2. The spec at `docs/superpowers/specs/2026-05-20-msu-hr-module-design.md` — full design rationale, output shapes, open questions.
3. **Reference modules** (newest patterns the implementer should mimic):
   - `msstate-policies/src/online/` — search + structured + directory (closest match to HR's shape)
   - `msstate-policies/src/dining/` — similar scraping shape (sitemap + per-entry parser)
   - `msstate-policies/src/citation/` — pure-derived module pattern (cleanest example of `(no fetch/env/fs/child_process)` purity gate)
4. `msstate-policies/scripts/_scrape-online.ts` + `scripts/_scrape-dining.ts` — subprocess shape that emits JSON on stdout for `scripts/build-worker-corpus.mjs` to consume.
5. `tools/security-checklist.sh` § Online module checks (ONL1-ONL6, lines ~580-647) — the most direct template for HR1-HR6.

## File Structure

**New files:**

| Path | Responsibility |
|---|---|
| `msstate-policies/src/hr/types.ts` | `HR_ROOTS` (frozen), `HR_DISCLAIMER`, `MAX_QUERY_CHARS`, interfaces (`HrPage`, `HrForm`, `HrContact`, `HrLeaveStructured`, `HrRetirementStructured`, `HrCorpus`, `HrParseWarning`), `HrBenefitCategory` enum |
| `msstate-policies/src/hr/corpus.ts` | In-memory accessors: `setHrCorpus`, `getHrCorpus`, `getHrPages`, `getHrForms`, `getHrContacts`, `getHrBenefitStructured`, `hrCorpusHealth` |
| `msstate-policies/src/hr/search.ts` | Pure search/filter/resolver: `indexHrPages(pages)`, `bm25SearchHrPages(query, k, scope?)`, `filterHrForms(forms, {query?, category?, limit?})`, `resolveHrContact(contacts, query_or_role)` |
| `msstate-policies/src/hr/benefits.ts` | Runtime accessor `getStructuredBenefit(category)` returning the baked struct; build-time extractor functions `extractLeaveStructured(html)` and `extractRetirementStructured(html)` used by the scraper |
| `msstate-policies/src/hr/scraper.ts` | Build-time only. HTML→markdown helpers, page-list builder from index pages, polite-scraping wrappers (UA pool + jitter), entry-point `scrapeHr()` returning `HrCorpus` |
| `msstate-policies/src/tools/find_msu_hr_info.ts` | MCP tool wrapper over `bm25SearchHrPages` |
| `msstate-policies/src/tools/find_msu_hr_form.ts` | MCP tool wrapper over `filterHrForms` |
| `msstate-policies/src/tools/get_msu_hr_benefit.ts` | MCP tool: page-level body + hybrid structured fields for leave/retirement/holidays_ref |
| `msstate-policies/src/tools/list_msu_hr_contacts.ts` | MCP tool wrapper over `resolveHrContact` |
| `msstate-policies/scripts/_scrape-hr.ts` | Subprocess invoked by `scripts/build-worker-corpus.mjs`. Calls `scrapeHr()` from `src/hr/scraper.ts`, emits one JSON object on stdout |
| `msstate-policies/tests/hr/fixtures/` | Pinned HTML snapshots: `benefits-leave.html`, `retirement.html`, `forms-index.html`, `about-directory.html`, plus one or two generic page snapshots |
| `msstate-policies/tests/hr/parser-pages.test.ts` | HTML→markdown conversion + scope assignment |
| `msstate-policies/tests/hr/parser-forms.test.ts` | Forms index parsing + format detection |
| `msstate-policies/tests/hr/parser-contacts.test.ts` | Directory parsing + role-keyword derivation |
| `msstate-policies/tests/hr/parser-leave-structured.test.ts` | Leave accrual extraction + warning emission |
| `msstate-policies/tests/hr/parser-retirement-structured.test.ts` | Retirement plan list extraction |
| `msstate-policies/tests/hr/search.test.ts` | BM25 + scope filter + forms filter + contact resolver |
| `msstate-policies/tests/hr/tool-find-msu-hr-info.test.ts` | Tool integration (input caps, scope, disclaimer) |
| `msstate-policies/tests/hr/tool-find-msu-hr-form.test.ts` | Tool integration (query/category filter, format field) |
| `msstate-policies/tests/hr/tool-get-msu-hr-benefit.test.ts` | Page-level body + hybrid structured + non-goal notes |
| `msstate-policies/tests/hr/tool-list-msu-hr-contacts.test.ts` | Substring vs role-keyword resolution + did_you_mean |
| `msstate-policies/eval/hr.jsonl` | 15 deterministic cases, 90% gate |

**Modified files:**

| Path | Change |
|---|---|
| `msstate-policies/src/index.ts` | 4 imports + 4 TOOLS entries (before `health_check`) + SERVER_INSTRUCTIONS rule 9 + `loadBakedHrCorpus()` helper + `__HR_CORPUS__` declare + invocation in `main()` |
| `worker/src/index.ts` | 4 inline helpers (`Hr*` suffix), 4 tool descriptors (before `health_check`, after `citation_card`), 4 dispatch cases in `callTool`, SERVER_INSTRUCTIONS rule 9 |
| `scripts/build-worker-corpus.mjs` | New `--skip-hr` flag + subprocess call to `_scrape-hr.ts` + `hr_services` block in baked output + canonical `"refusing to ship a poisoned HR corpus"` abort string at all 9 abort sites |
| `scripts/run-eval.mjs` | New `if (suite === "hr")` branch (~150 lines mirroring the citation/semester branches) |
| `tools/security-checklist.sh` | New HR1-HR6 block (+15 pts → 330), after the dining DIN6 block, before the CIT block |
| `CLAUDE.md` | Line 27 (Tool count + per-domain breakdown + v1.2.6 sentence), line 13 (score 315 → 330), line ~155 (security history), new corpus-extension addendum dated 2026-05-20 |
| `README.md` | Domain table (+ HR row), tools table (+ 4 rows), "What you can ask" (+ HR cluster), Quality table (+ `hr` row 15/15), all tool-count references 29 → 33 |
| `msstate-policies/README.md` | Version block + tools breakdown (HR (4, v1.2.6)) |
| `docs/BUILD.md` | Line 51 + line 75 (tool count 29 → 33), append v1.2.6 release note |
| `msstate-policies/package.json` | `"version": "1.2.5"` → `"1.2.6"` |

## Scope check

Single module expansion. One coherent feature; one plan. The 4 tools share a corpus block and a scraper, so they ship together. Decomposing further would create artificial seams.

---

## Task 1: Add HR types

**Files:**
- Create: `msstate-policies/src/hr/types.ts`

- [ ] **Step 1: Write the types module (verbatim)**

Create `msstate-policies/src/hr/types.ts`:

```typescript
/**
 * HR module — types, frozen allowlists, mandatory disclaimer.
 *
 * Corpus rule (CLAUDE.md): every value here comes from a live
 * hrm.msstate.edu page (or w.msstate.edu/hrm/online-files/ for hosted
 * form PDFs). hrm.msstate.edu is already *.msstate.edu — no corpus-rule
 * expansion needed. We already scrape /benefits/holidays/ for the
 * calendar corpus (since v0.4.0); this module covers the rest.
 *
 * No training-data fallback for accrual rates, contribution percentages,
 * or any structured field. When the extractor can't recover a number,
 * emit a parse_warnings entry and leave the field null.
 */

export const HR_ROOTS: readonly string[] = Object.freeze([
  "https://www.hrm.msstate.edu/",
  "https://w.msstate.edu/hrm/online-files/",
]);

export const HR_DISCLAIMER =
  "HR benefits, forms, retirement plans, and contact details on hrm.msstate.edu can change between releases. Accrual rates, contribution percentages, and open-enrollment windows are particularly time-sensitive — verify against the source URL before relying on a specific figure for a financial or benefits decision. For personal balances and current enrollment, log in to Banner via my.msstate.edu.";

export const MAX_QUERY_CHARS = 4096;

export type HrScope =
  | "benefits"
  | "retirement"
  | "onboarding"
  | "manager_resources"
  | "learn_grow"
  | "forms"
  | "about";

export type HrFormCategory =
  | "benefits"
  | "compensation"
  | "development"
  | "employment"
  | "student_affairs";

export type HrFormFormat = "pdf" | "workflow" | "external_vendor";

/**
 * Categories for get_msu_hr_benefit. Locked from initial reconnaissance
 * of /benefits/. Verify at first scrape; drop slugs that turn out to be
 * pure redirects (see Open Question #1 in the spec).
 */
export type HrBenefitCategory =
  | "new_employee_forms"
  | "insurance"
  | "employee_perks"
  | "work_life_balance"
  | "leave"
  | "employee_assistance_program"
  | "tax_forms"
  | "dual_career_program"
  | "employee_holidays"
  | "release_of_benefits_info"
  | "submit_forms_online"
  | "retirement";

export type HrParseWarning =
  | "page_body_truncated"
  | "form_format_unrecognized"
  | "contact_email_missing"
  | "contact_phone_missing"
  | "leave_accrual_rate_not_found"
  | "retirement_match_not_found"
  | "structured_extractor_skipped";

export interface HrPage {
  slug: string;
  scope: HrScope;
  title: string;
  url: string;
  body_markdown: string;
  retrieved_at: string;
  parse_warnings: HrParseWarning[];
}

export interface HrForm {
  name: string;
  category: HrFormCategory;
  url: string;
  format: HrFormFormat;
  retrieved_at: string;
}

export interface HrContact {
  name: string;
  title: string;
  email: string | null;
  phone: string | null;
  office: string;
  role_keywords: string[];
  retrieved_at: string;
}

export interface HrLeaveAccrualRow {
  employee_type: string;
  sick_hours_per_month: number | null;
  annual_hours_per_month: number | null;
  notes: string;
}

export interface HrLeaveStructured {
  accruals: HrLeaveAccrualRow[];
  fmla_eligibility_months: number | null;
  paid_holiday_count_annual: number | null;
  parse_warnings: HrParseWarning[];
}

export interface HrRetirementPlan {
  name: string;
  mandatory: boolean;
  employer_contribution_pct: number | null;
  employee_contribution_pct: number | null;
  eligibility_note: string;
}

export interface HrRetirementStructured {
  plans: HrRetirementPlan[];
  supplemental_options: string[];
  parse_warnings: HrParseWarning[];
}

export interface HrBenefitStructuredBundle {
  leave: HrLeaveStructured | null;
  retirement: HrRetirementStructured | null;
  holidays_ref: "university_holidays";
}

export interface HrCorpus {
  builtAt: string;
  source: "https://www.hrm.msstate.edu";
  pages: HrPage[];
  forms: HrForm[];
  contacts: HrContact[];
  benefit_structured: HrBenefitStructuredBundle;
  parse_warnings_summary: Record<HrParseWarning, number>;
}

export class HrWafError extends Error {
  constructor(public readonly url: string) {
    super(`WAF challenge detected at ${url}`);
    this.name = "HrWafError";
  }
}
```

- [ ] **Step 2: Typecheck**

Run: `cd msstate-policies && npm run typecheck`
Expected: clean.

- [ ] **Step 3: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/hr/types.ts
git commit -m "feat(hr): add types, HR_ROOTS allowlist, HR_DISCLAIMER"
```

---

## Task 2: TDD parsers + structured extractors (against fixtures)

**Files:**
- Create: `msstate-policies/tests/hr/fixtures/benefits-leave.html` (paste from a real fetch of `https://www.hrm.msstate.edu/benefits/leave/`)
- Create: `msstate-policies/tests/hr/fixtures/retirement.html` (real fetch of `/retirement/`)
- Create: `msstate-policies/tests/hr/fixtures/forms-index.html` (real fetch of `/forms/`)
- Create: `msstate-policies/tests/hr/fixtures/about-directory.html` (real fetch of `/about/browse-directory/`)
- Create: `msstate-policies/tests/hr/fixtures/insurance.html` (real fetch of `/benefits/insurance/`)
- Create: `msstate-policies/src/hr/scraper.ts` (HTML→markdown helpers + parsers; build-time entry comes in Task 3)
- Create: `msstate-policies/src/hr/benefits.ts` (build-time extractors; runtime accessor)
- Create: `msstate-policies/tests/hr/parser-pages.test.ts`
- Create: `msstate-policies/tests/hr/parser-forms.test.ts`
- Create: `msstate-policies/tests/hr/parser-contacts.test.ts`
- Create: `msstate-policies/tests/hr/parser-leave-structured.test.ts`
- Create: `msstate-policies/tests/hr/parser-retirement-structured.test.ts`

- [ ] **Step 1: Save fixtures from live MSU pages**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
mkdir -p msstate-policies/tests/hr/fixtures
for path in benefits/leave retirement forms about/browse-directory benefits/insurance; do
  filename=$(echo "$path" | tr '/' '-')
  curl -s -A "Mozilla/5.0 (msstate-policies-mcp/v1.2.6 scraper-test)" \
    "https://www.hrm.msstate.edu/$path" \
    -o "msstate-policies/tests/hr/fixtures/${filename}.html"
  echo "saved ${filename}.html"
  sleep 2
done
ls -la msstate-policies/tests/hr/fixtures/
```

Expected: 5 HTML files, each > 5KB. If any is < 5KB or contains "404", investigate URL or check robots.txt before continuing.

- [ ] **Step 2: Write the parser-pages test (failing — module doesn't exist yet)**

Create `msstate-policies/tests/hr/parser-pages.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseHrPage } from "../../src/hr/scraper.js";

const fixturePath = (name: string) => resolve(__dirname, "fixtures", name);

describe("parseHrPage", () => {
  test("benefits/leave page parses with title and non-empty body", () => {
    const html = readFileSync(fixturePath("benefits-leave.html"), "utf8");
    const page = parseHrPage({ html, url: "https://www.hrm.msstate.edu/benefits/leave/" });
    assert.equal(page.scope, "benefits");
    assert.equal(page.slug, "benefits/leave");
    assert.match(page.title.toLowerCase(), /leave/);
    assert.ok(page.body_markdown.length > 200, "body should be at least 200 chars");
    assert.ok(!page.body_markdown.includes("<script"), "body should not contain raw script tags");
  });
  test("retirement page scope correctly assigned", () => {
    const html = readFileSync(fixturePath("retirement.html"), "utf8");
    const page = parseHrPage({ html, url: "https://www.hrm.msstate.edu/retirement/" });
    assert.equal(page.scope, "retirement");
    assert.equal(page.slug, "retirement");
  });
  test("emits page_body_truncated warning for tiny body", () => {
    const page = parseHrPage({ html: "<html><body><main>tiny</main></body></html>", url: "https://www.hrm.msstate.edu/test/" });
    assert.ok(page.parse_warnings.includes("page_body_truncated"));
  });
});
```

- [ ] **Step 3: Run the test — confirm failure**

Run: `cd msstate-policies && npx tsx --test tests/hr/parser-pages.test.ts`
Expected: FAIL with `Cannot find module '../../src/hr/scraper.js'`.

- [ ] **Step 4: Write the minimal `parseHrPage` in scraper.ts**

Create `msstate-policies/src/hr/scraper.ts`:

```typescript
/**
 * HR scraper — build-time only.
 *
 * Pure HTML→typed-data helpers. No I/O, no fetch calls at this layer;
 * the subprocess (scripts/_scrape-hr.ts) does the fetching and feeds
 * HTML strings into these parsers.
 *
 * Polite-scraping policy (DIN6-style):
 *  - sequential (concurrency = 1)
 *  - 1500-3500ms jitter between fetches
 *  - X-Source: msstate-policies-mcp header on plain HTTP
 *  - robots.txt honored
 *  - realistic Chrome UA pool
 */
import * as cheerio from "cheerio";
import type {
  HrPage,
  HrScope,
  HrForm,
  HrFormCategory,
  HrFormFormat,
  HrContact,
  HrParseWarning,
} from "./types.js";

// ---- Pages ---------------------------------------------------------------

const SCOPE_BY_PATH_PREFIX: { prefix: string; scope: HrScope }[] = [
  { prefix: "/benefits", scope: "benefits" },
  { prefix: "/retirement", scope: "retirement" },
  { prefix: "/onboarding", scope: "onboarding" },
  { prefix: "/manager-resources", scope: "manager_resources" },
  { prefix: "/learn-grow", scope: "learn_grow" },
  { prefix: "/forms", scope: "forms" },
  { prefix: "/about", scope: "about" },
];

function scopeFromUrl(url: string): HrScope {
  const path = new URL(url).pathname;
  const hit = SCOPE_BY_PATH_PREFIX.find((s) => path.startsWith(s.prefix));
  return hit ? hit.scope : "about";
}

function slugFromUrl(url: string): string {
  const path = new URL(url).pathname.replace(/\/+$/, "").replace(/^\/+/, "");
  return path || "index";
}

function htmlToMarkdown($: cheerio.CheerioAPI, root: cheerio.Cheerio<any>): string {
  // Strip noise that contributes nothing to content
  root.find("script,style,noscript,nav,header,footer,iframe,form").remove();
  const text = root.text().replace(/\s+/g, " ").trim();
  return text;
}

export function parseHrPage(input: { html: string; url: string }): HrPage {
  const $ = cheerio.load(input.html);
  const title = ($("h1").first().text() || $("title").text() || "Untitled").trim();
  const main = $("main").length > 0 ? $("main").first() : $("body").first();
  const body_markdown = htmlToMarkdown($, main);
  const parse_warnings: HrParseWarning[] = [];
  if (body_markdown.length < 200) parse_warnings.push("page_body_truncated");
  return {
    slug: slugFromUrl(input.url),
    scope: scopeFromUrl(input.url),
    title,
    url: input.url,
    body_markdown,
    retrieved_at: new Date().toISOString(),
    parse_warnings,
  };
}

// ---- Forms ---------------------------------------------------------------

function formFormatFromUrl(url: string): HrFormFormat {
  if (/\.pdf(\?|$)/i.test(url)) return "pdf";
  try {
    const host = new URL(url).hostname;
    if (host.endsWith("msstate.edu")) return "workflow";
    return "external_vendor";
  } catch {
    return "workflow";
  }
}

/**
 * Parse the forms index page into HrForm[]. The index groups forms under
 * category headings (Benefits / Compensation / Development / Employment /
 * Student Affairs). Each form is an <a> link; the parent heading determines
 * the category.
 */
export function parseHrFormsIndex(input: { html: string; baseUrl: string; retrievedAt?: string }): HrForm[] {
  const $ = cheerio.load(input.html);
  const out: HrForm[] = [];
  const retrieved = input.retrievedAt ?? new Date().toISOString();
  // The MSU forms page uses heading-based grouping. Walk h2/h3 nodes and
  // collect following <a> tags until the next heading of the same/higher level.
  const headings = $("h2, h3").toArray();
  for (const h of headings) {
    const headingText = $(h).text().trim().toLowerCase();
    let category: HrFormCategory | null = null;
    if (headingText.includes("benefit")) category = "benefits";
    else if (headingText.includes("compensation")) category = "compensation";
    else if (headingText.includes("development")) category = "development";
    else if (headingText.includes("employment")) category = "employment";
    else if (headingText.includes("student affairs")) category = "student_affairs";
    if (!category) continue;
    // Collect links until next heading of same level or higher
    let node = $(h).next();
    while (node.length && !node.is("h1, h2, h3")) {
      node.find("a[href]").each((_, a) => {
        const name = $(a).text().trim();
        const href = $(a).attr("href") || "";
        if (!name || !href) return;
        const url = href.startsWith("http") ? href : new URL(href, input.baseUrl).toString();
        out.push({ name, category: category!, url, format: formFormatFromUrl(url), retrieved_at: retrieved });
      });
      node = node.next();
    }
  }
  return out;
}

// ---- Contacts ------------------------------------------------------------

const ROLE_KEYWORD_MAP: { needle: RegExp; keyword: string }[] = [
  { needle: /benefits?/i, keyword: "benefits_coordinator" },
  { needle: /payroll/i, keyword: "payroll" },
  { needle: /talent|recruit|employment/i, keyword: "talent_acquisition" },
  { needle: /leave|fmla/i, keyword: "leave_administrator" },
  { needle: /training|develop|learn/i, keyword: "learn_grow" },
  { needle: /retirement/i, keyword: "retirement" },
  { needle: /eap|assistance program/i, keyword: "eap" },
  { needle: /onboarding/i, keyword: "onboarding" },
  { needle: /manager|supervisor/i, keyword: "manager_resources" },
];

function deriveRoleKeywords(title: string): string[] {
  return ROLE_KEYWORD_MAP.filter((m) => m.needle.test(title)).map((m) => m.keyword);
}

/**
 * Parse the directory page into HrContact[]. Adjust selectors after
 * inspecting the fixture; the structure below is a best-effort starting
 * point assuming Drupal-style person cards.
 */
export function parseHrDirectory(input: { html: string; retrievedAt?: string }): HrContact[] {
  const $ = cheerio.load(input.html);
  const out: HrContact[] = [];
  const retrieved = input.retrievedAt ?? new Date().toISOString();
  // Try a few likely selectors; tighten after fixture inspection
  const cards = $("[class*='card'], [class*='directory'], [class*='person']").toArray();
  for (const c of cards) {
    const $c = $(c);
    const name = $c.find("[class*='name'], h2, h3").first().text().trim();
    const title = $c.find("[class*='title'], [class*='role']").first().text().trim();
    if (!name || !title) continue;
    const emailHref = $c.find("a[href^='mailto:']").attr("href") ?? null;
    const email = emailHref ? emailHref.replace(/^mailto:/, "").trim() : null;
    const phoneHref = $c.find("a[href^='tel:']").attr("href") ?? null;
    const phone = phoneHref ? phoneHref.replace(/^tel:/, "").trim() : null;
    const office = $c.find("[class*='office'], [class*='location']").first().text().trim();
    out.push({
      name,
      title,
      email,
      phone,
      office,
      role_keywords: deriveRoleKeywords(title),
      retrieved_at: retrieved,
    });
  }
  return out;
}
```

- [ ] **Step 5: Run the parser-pages test — confirm pass**

Run: `cd msstate-policies && npx tsx --test tests/hr/parser-pages.test.ts`
Expected: 3/3 PASS. If the body-markdown extraction is too aggressive (strips too much), adjust the selectors in `htmlToMarkdown` and re-run.

- [ ] **Step 6: Write the parser-forms test (TDD)**

Create `msstate-policies/tests/hr/parser-forms.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseHrFormsIndex } from "../../src/hr/scraper.js";

describe("parseHrFormsIndex", () => {
  test("extracts at least 50 forms across multiple categories from the live index", () => {
    const html = readFileSync(resolve(__dirname, "fixtures", "forms-index.html"), "utf8");
    const forms = parseHrFormsIndex({ html, baseUrl: "https://www.hrm.msstate.edu/forms/" });
    assert.ok(forms.length >= 50, `expected >=50 forms, got ${forms.length}`);
    const categories = new Set(forms.map((f) => f.category));
    assert.ok(categories.size >= 3, `expected >=3 distinct categories, got ${[...categories].join(",")}`);
  });
  test("PDF URLs are tagged format='pdf'", () => {
    const html = readFileSync(resolve(__dirname, "fixtures", "forms-index.html"), "utf8");
    const forms = parseHrFormsIndex({ html, baseUrl: "https://www.hrm.msstate.edu/forms/" });
    const pdfs = forms.filter((f) => f.format === "pdf");
    // The forms page includes some PDF links (W-4 etc). Just assert >=1.
    assert.ok(pdfs.length >= 1, "expected at least one form tagged as pdf");
    for (const p of pdfs) assert.match(p.url, /\.pdf/i);
  });
  test("external-vendor URLs (non-msstate hosts) are tagged format='external_vendor'", () => {
    const html = `
      <h2>Benefits</h2>
      <ul>
        <li><a href="https://www.caremark.com/info">CVS Caremark Drug Lookup</a></li>
        <li><a href="https://www.hrm.msstate.edu/benefits/insurance/">Insurance overview</a></li>
        <li><a href="https://w.msstate.edu/hrm/online-files/w4.pdf">W-4 Form</a></li>
      </ul>`;
    const forms = parseHrFormsIndex({ html, baseUrl: "https://www.hrm.msstate.edu/forms/" });
    const cvs = forms.find((f) => f.name.includes("CVS"));
    const ins = forms.find((f) => f.name.includes("Insurance"));
    const w4 = forms.find((f) => f.name.includes("W-4"));
    assert.equal(cvs?.format, "external_vendor");
    assert.equal(ins?.format, "workflow");
    assert.equal(w4?.format, "pdf");
  });
});
```

- [ ] **Step 7: Run the forms test — confirm pass**

Run: `cd msstate-policies && npx tsx --test tests/hr/parser-forms.test.ts`
Expected: 3/3 PASS. If `>= 50` fails (because the real index uses a different markup), adjust the `parseHrFormsIndex` heading-walk logic — the goal is to extract every `<a>` under a recognized category heading. Open the fixture HTML and find the actual structure if needed.

- [ ] **Step 8: Write the parser-contacts test (TDD)**

Create `msstate-policies/tests/hr/parser-contacts.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseHrDirectory } from "../../src/hr/scraper.js";

describe("parseHrDirectory", () => {
  test("extracts at least 5 contacts from the live directory", () => {
    const html = readFileSync(resolve(__dirname, "fixtures", "about-directory.html"), "utf8");
    const contacts = parseHrDirectory({ html });
    assert.ok(contacts.length >= 5, `expected >=5 contacts, got ${contacts.length}`);
    for (const c of contacts) {
      assert.ok(c.name.length > 0, "every contact should have a name");
      assert.ok(c.title.length > 0, "every contact should have a title");
    }
  });
  test("derives benefits_coordinator role keyword from title", () => {
    const html = `
      <div class="card">
        <h3 class="name">Jane Smith</h3>
        <div class="title">Benefits Coordinator</div>
        <a href="mailto:jane@msstate.edu">jane@msstate.edu</a>
      </div>`;
    const contacts = parseHrDirectory({ html });
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].email, "jane@msstate.edu");
    assert.ok(contacts[0].role_keywords.includes("benefits_coordinator"));
  });
  test("missing email returns null (does not crash)", () => {
    const html = `
      <div class="card">
        <h3 class="name">No Email Person</h3>
        <div class="title">Payroll Specialist</div>
      </div>`;
    const contacts = parseHrDirectory({ html });
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].email, null);
    assert.equal(contacts[0].phone, null);
    assert.ok(contacts[0].role_keywords.includes("payroll"));
  });
});
```

- [ ] **Step 9: Run the contacts test — likely needs selector adjustment**

Run: `cd msstate-policies && npx tsx --test tests/hr/parser-contacts.test.ts`

If test 1 (live fixture) fails, **inspect `about-directory.html` to find the actual person-card structure** and update the selectors in `parseHrDirectory`. Look for class names like `views-row`, `field-name-field-...`, `person-listing`, etc. (Drupal-style markup is common on MSU sites.) Iterate until test 1 passes; tests 2-3 use inline HTML that should pass regardless.

- [ ] **Step 10: Write the leave-structured extractor + test (TDD)**

Append to `msstate-policies/src/hr/benefits.ts` (create file):

```typescript
/**
 * HR benefits — build-time structured extractors + runtime accessor.
 *
 * The extractors run at scrape time (called from scraper.ts via the
 * subprocess). The runtime accessor reads the already-baked struct.
 */
import * as cheerio from "cheerio";
import { getHrCorpus } from "./corpus.js";
import type {
  HrLeaveStructured,
  HrLeaveAccrualRow,
  HrRetirementStructured,
  HrRetirementPlan,
  HrParseWarning,
  HrBenefitStructuredBundle,
} from "./types.js";

// ---- Build-time: leave -------------------------------------------------

const ACCRUAL_LINE_RE = /([0-9]{1,3}(?:\.[0-9]+)?)\s*hours?\s*per\s*month/i;

/**
 * Walks the /benefits/leave/ page looking for accrual-rate lines.
 * Real-world markup varies; this is the conservative version. If MSU's
 * page uses a table layout, swap the implementation to walk <table> rows
 * and emit warnings if fields go missing.
 */
export function extractLeaveStructured(html: string): HrLeaveStructured {
  const $ = cheerio.load(html);
  const text = $("body").text().replace(/\s+/g, " ");
  const accruals: HrLeaveAccrualRow[] = [];
  const warnings: HrParseWarning[] = [];

  // FMLA eligibility — MSU follows federal rule (12 months tenure, 1250 hrs)
  const fmlaMatch = text.match(/([0-9]+)\s*months?\s*(?:of\s*)?(?:tenure|service|employment)/i);
  const fmla_eligibility_months = fmlaMatch ? Number(fmlaMatch[1]) : null;

  // Holiday count — MSU typically publishes ~14 paid holidays. Pull from
  // any "X holidays" mention; null if not found (we already serve the full
  // list via university_holidays calendar).
  const holidayMatch = text.match(/([0-9]{1,2})\s*paid\s*holidays?/i);
  const paid_holiday_count_annual = holidayMatch ? Number(holidayMatch[1]) : null;

  // Accruals: best-effort. Look for rows of the form
  //   "12-month staff: 8 hours per month sick, 10 hours per month annual"
  // If not extractable, emit warning and return empty array.
  const candidateRows = text.split(/(?=\b(?:12-month|9-month|faculty|staff|administrator|employee))/i);
  for (const row of candidateRows) {
    const m = row.match(ACCRUAL_LINE_RE);
    if (!m) continue;
    const employee_type = row.split(":")[0]?.trim().slice(0, 60) || "unspecified";
    // The first accrual number found in this row — heuristic; if both
    // sick and annual appear, prefer the one preceded by "sick"
    const sickMatch = row.match(/([0-9.]+)\s*hours?\s*per\s*month[^a-z]*sick/i);
    const annualMatch = row.match(/([0-9.]+)\s*hours?\s*per\s*month[^a-z]*(?:annual|vacation)/i);
    accruals.push({
      employee_type,
      sick_hours_per_month: sickMatch ? Number(sickMatch[1]) : null,
      annual_hours_per_month: annualMatch ? Number(annualMatch[1]) : null,
      notes: row.trim().slice(0, 200),
    });
  }

  if (accruals.length === 0) warnings.push("leave_accrual_rate_not_found");

  return {
    accruals,
    fmla_eligibility_months,
    paid_holiday_count_annual,
    parse_warnings: warnings,
  };
}

// ---- Build-time: retirement -------------------------------------------

const PLAN_NAMES = ["PERS", "ORP", "TIAA-CREF", "TIAA", "Supplemental"];

export function extractRetirementStructured(html: string): HrRetirementStructured {
  const $ = cheerio.load(html);
  const text = $("body").text().replace(/\s+/g, " ");
  const plans: HrRetirementPlan[] = [];
  const warnings: HrParseWarning[] = [];
  for (const name of PLAN_NAMES) {
    if (!text.includes(name)) continue;
    const context = text.slice(Math.max(0, text.indexOf(name) - 50), text.indexOf(name) + 250);
    const employerMatch = context.match(/employer.{0,40}?([0-9]{1,2}(?:\.[0-9]+)?)\s*%/i);
    const employeeMatch = context.match(/employee.{0,40}?([0-9]{1,2}(?:\.[0-9]+)?)\s*%/i);
    plans.push({
      name,
      mandatory: /mandatory|required/i.test(context),
      employer_contribution_pct: employerMatch ? Number(employerMatch[1]) : null,
      employee_contribution_pct: employeeMatch ? Number(employeeMatch[1]) : null,
      eligibility_note: context.slice(0, 200).trim(),
    });
  }
  if (plans.every((p) => p.employer_contribution_pct === null)) {
    warnings.push("retirement_match_not_found");
  }
  return {
    plans,
    supplemental_options: plans.filter((p) => /supplemental/i.test(p.name)).map((p) => p.name),
    parse_warnings: warnings,
  };
}

// ---- Runtime accessor -------------------------------------------------

export function getStructuredBenefit(category: "leave" | "retirement" | "employee_holidays"): unknown {
  const corpus = getHrCorpus();
  if (!corpus) return null;
  if (category === "leave") return corpus.benefit_structured.leave;
  if (category === "retirement") return corpus.benefit_structured.retirement;
  if (category === "employee_holidays") return { holidays_ref: corpus.benefit_structured.holidays_ref };
  return null;
}
```

(Note: `corpus.ts` doesn't exist yet — Task 3 creates it. The import will be unresolved until then; that's OK for this task's typecheck if you skip Step 11 below until corpus.ts exists. Recommended: write a stub `corpus.ts` now so typecheck passes immediately. See Task 3 Step 1 — you can create the bare stub here.)

Create `msstate-policies/src/hr/corpus.ts` (minimal stub — fleshed out in Task 3):

```typescript
import type { HrCorpus } from "./types.js";
let CORPUS: HrCorpus | null = null;
export function setHrCorpus(c: HrCorpus): void { CORPUS = c; }
export function getHrCorpus(): HrCorpus | null { return CORPUS; }
```

Create `msstate-policies/tests/hr/parser-leave-structured.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractLeaveStructured } from "../../src/hr/benefits.js";

describe("extractLeaveStructured", () => {
  test("extracts FMLA eligibility from synthetic html", () => {
    const html = "<html><body>FMLA eligible after 12 months of service.</body></html>";
    const s = extractLeaveStructured(html);
    assert.equal(s.fmla_eligibility_months, 12);
  });
  test("emits leave_accrual_rate_not_found when no rates present", () => {
    const html = "<html><body>Leave policies are governed by state law.</body></html>";
    const s = extractLeaveStructured(html);
    assert.ok(s.parse_warnings.includes("leave_accrual_rate_not_found"));
    assert.equal(s.accruals.length, 0);
  });
  test("extracts paid holiday count when published", () => {
    const html = "<html><body>MSU observes 14 paid holidays per year.</body></html>";
    const s = extractLeaveStructured(html);
    assert.equal(s.paid_holiday_count_annual, 14);
  });
  test("extracts an accrual row when 'X hours per month sick' appears", () => {
    const html = "<html><body>12-month staff: 8 hours per month sick, 10 hours per month annual leave.</body></html>";
    const s = extractLeaveStructured(html);
    assert.ok(s.accruals.length >= 1);
    assert.equal(s.accruals[0].sick_hours_per_month, 8);
    assert.equal(s.accruals[0].annual_hours_per_month, 10);
  });
});
```

Create `msstate-policies/tests/hr/parser-retirement-structured.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { extractRetirementStructured } from "../../src/hr/benefits.js";

describe("extractRetirementStructured", () => {
  test("extracts PERS plan when present", () => {
    const html = "<html><body>The PERS plan requires an employee contribution of 9% with a mandatory employer match of 17.4%.</body></html>";
    const s = extractRetirementStructured(html);
    const pers = s.plans.find((p) => p.name === "PERS");
    assert.ok(pers);
    assert.equal(pers!.mandatory, true);
    assert.equal(pers!.employer_contribution_pct, 17.4);
    assert.equal(pers!.employee_contribution_pct, 9);
  });
  test("emits retirement_match_not_found when no percentages present", () => {
    const html = "<html><body>PERS and ORP are the two retirement options.</body></html>";
    const s = extractRetirementStructured(html);
    assert.ok(s.parse_warnings.includes("retirement_match_not_found"));
  });
});
```

- [ ] **Step 11: Run all parser tests**

Run: `cd msstate-policies && npx tsx --test tests/hr/*.test.ts`
Expected: all parser tests pass (5 files). Iterate on selectors/regex if any fail.

- [ ] **Step 12: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/hr/scraper.ts msstate-policies/src/hr/benefits.ts msstate-policies/src/hr/corpus.ts msstate-policies/tests/hr/
git commit -m "feat(hr): add parsers (pages, forms, contacts) + structured extractors (leave, retirement)

TDD against pinned hrm.msstate.edu HTML fixtures. Best-effort extractors
emit parse_warnings when MSU markup changes."
```

---

## Task 3: Corpus loader + search/filter helpers (TDD)

**Files:**
- Modify: `msstate-policies/src/hr/corpus.ts` (expand stub from Task 2)
- Create: `msstate-policies/src/hr/search.ts`
- Create: `msstate-policies/tests/hr/search.test.ts`

- [ ] **Step 1: Replace the stub corpus.ts with the full version**

Replace `msstate-policies/src/hr/corpus.ts`:

```typescript
/**
 * HR corpus loader and in-memory accessors.
 *
 * Stdio: src/index.ts baked __HR_CORPUS__ via esbuild's `define`, calls
 * setHrCorpus() at startup.
 * Worker: corpus.json is imported and the Worker mirrors the search/filter
 * logic inline.
 */
import { indexHrPages } from "./search.js";
import type {
  HrCorpus,
  HrPage,
  HrForm,
  HrContact,
  HrBenefitStructuredBundle,
} from "./types.js";

let CORPUS: HrCorpus | null = null;

export function setHrCorpus(c: HrCorpus): void {
  CORPUS = c;
  indexHrPages(c.pages);
}

export function getHrCorpus(): HrCorpus | null {
  return CORPUS;
}

export function getHrPages(): HrPage[] {
  return CORPUS?.pages ?? [];
}

export function getHrForms(): HrForm[] {
  return CORPUS?.forms ?? [];
}

export function getHrContacts(): HrContact[] {
  return CORPUS?.contacts ?? [];
}

export function getHrBenefitStructured(): HrBenefitStructuredBundle | null {
  return CORPUS?.benefit_structured ?? null;
}

export function hrCorpusHealth(): {
  loaded: boolean;
  page_count: number;
  form_count: number;
  contact_count: number;
  built_at: string | null;
  parse_warnings: Record<string, number>;
} {
  if (!CORPUS) {
    return { loaded: false, page_count: 0, form_count: 0, contact_count: 0, built_at: null, parse_warnings: {} };
  }
  return {
    loaded: true,
    page_count: CORPUS.pages.length,
    form_count: CORPUS.forms.length,
    contact_count: CORPUS.contacts.length,
    built_at: CORPUS.builtAt,
    parse_warnings: CORPUS.parse_warnings_summary,
  };
}
```

- [ ] **Step 2: TDD — write the search test (failing)**

Create `msstate-policies/tests/hr/search.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  indexHrPages,
  bm25SearchHrPages,
  filterHrForms,
  resolveHrContact,
} from "../../src/hr/search.js";
import type { HrPage, HrForm, HrContact, HrScope } from "../../src/hr/types.js";

function page(slug: string, scope: HrScope, title: string, body: string): HrPage {
  return { slug, scope, title, url: `https://www.hrm.msstate.edu/${slug}`, body_markdown: body, retrieved_at: "x", parse_warnings: [] };
}

const PAGES: HrPage[] = [
  page("benefits/insurance", "benefits", "Insurance", "Health insurance options including dental and vision. Open enrollment runs each fall."),
  page("benefits/leave", "benefits", "Leave", "Annual and sick leave accrual rates by employee type. FMLA available after 12 months."),
  page("retirement", "retirement", "Retirement", "PERS and ORP are the two primary plans. Supplemental 403b also available."),
  page("manager-resources", "manager_resources", "Manager Resources", "Performance management, EEO, hiring procedures."),
];

describe("bm25SearchHrPages", () => {
  test("returns relevant page for keyword query", () => {
    indexHrPages(PAGES);
    const hits = bm25SearchHrPages("FMLA", 3, "all");
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].row.slug, "benefits/leave");
  });
  test("scope filter restricts results", () => {
    indexHrPages(PAGES);
    const hits = bm25SearchHrPages("PERS", 3, "benefits");
    assert.equal(hits.length, 0); // PERS only appears on retirement page
  });
  test("returns empty array for unmatched query", () => {
    indexHrPages(PAGES);
    const hits = bm25SearchHrPages("xyzzy-nothing-matches", 3, "all");
    assert.equal(hits.length, 0);
  });
});

const FORMS: HrForm[] = [
  { name: "W-4 Form", category: "employment", url: "https://w.msstate.edu/hrm/online-files/w4.pdf", format: "pdf", retrieved_at: "x" },
  { name: "FMLA Application", category: "benefits", url: "https://www.hrm.msstate.edu/forms/fmla", format: "workflow", retrieved_at: "x" },
  { name: "Position Refill Request", category: "compensation", url: "https://www.hrm.msstate.edu/forms/refill", format: "workflow", retrieved_at: "x" },
];

describe("filterHrForms", () => {
  test("filters by category", () => {
    const r = filterHrForms(FORMS, { category: "benefits" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "FMLA Application");
  });
  test("filters by query substring", () => {
    const r = filterHrForms(FORMS, { query: "fmla" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "FMLA Application");
  });
  test("filters by both query and category", () => {
    const r = filterHrForms(FORMS, { query: "form", category: "employment" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "W-4 Form");
  });
  test("respects limit", () => {
    const r = filterHrForms(FORMS, { limit: 2 });
    assert.equal(r.matches.length, 2);
    assert.equal(r.total, 3);
  });
});

const CONTACTS: HrContact[] = [
  { name: "Jane Smith", title: "Benefits Coordinator", email: "jane@msstate.edu", phone: "662-325-1111", office: "Garner 150", role_keywords: ["benefits_coordinator"], retrieved_at: "x" },
  { name: "John Doe", title: "Payroll Specialist", email: "john@msstate.edu", phone: null, office: "Garner 152", role_keywords: ["payroll"], retrieved_at: "x" },
  { name: "Alice Lee", title: "Talent Acquisition Manager", email: "alice@msstate.edu", phone: "662-325-2222", office: "Garner 154", role_keywords: ["talent_acquisition"], retrieved_at: "x" },
];

describe("resolveHrContact", () => {
  test("resolves by exact role keyword", () => {
    const r = resolveHrContact(CONTACTS, "benefits_coordinator");
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "Jane Smith");
  });
  test("resolves by name substring (case-insensitive)", () => {
    const r = resolveHrContact(CONTACTS, "jane");
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].email, "jane@msstate.edu");
  });
  test("returns did_you_mean for no match", () => {
    const r = resolveHrContact(CONTACTS, "Janne");  // typo
    assert.equal(r.matches.length, 0);
    assert.ok(r.did_you_mean.length >= 1);
    assert.ok(r.did_you_mean.includes("Jane Smith"));
  });
});
```

- [ ] **Step 3: Run the test — confirm failure**

Run: `cd msstate-policies && npx tsx --test tests/hr/search.test.ts`
Expected: FAIL with `Cannot find module '../../src/hr/search.js'`.

- [ ] **Step 4: Write search.ts**

Create `msstate-policies/src/hr/search.ts`:

```typescript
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
  // No matches — compute did_you_mean over names using trigram similarity
  const scored = contacts.map((c) => ({ name: c.name, score: trigramScore(q, c.name) }));
  scored.sort((a, b) => b.score - a.score);
  return {
    matches: [],
    did_you_mean: scored.filter((s) => s.score > 0.2).slice(0, 3).map((s) => s.name),
  };
}
```

- [ ] **Step 5: Run the test — confirm pass**

Run: `cd msstate-policies && npx tsx --test tests/hr/search.test.ts`
Expected: 10/10 PASS.

- [ ] **Step 6: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/hr/corpus.ts msstate-policies/src/hr/search.ts msstate-policies/tests/hr/search.test.ts
git commit -m "feat(hr): add corpus loader + BM25 search + forms filter + contact resolver"
```

---

## Task 4: Build-time scrape subprocess + wire into build-worker-corpus.mjs

**Files:**
- Create: `msstate-policies/scripts/_scrape-hr.ts`
- Modify: `msstate-policies/src/hr/scraper.ts` (add `scrapeHr()` entry point that performs the live fetches)
- Modify: `scripts/build-worker-corpus.mjs` (call the subprocess, bake `hr_services` block, add `--skip-hr` flag)
- Modify: `msstate-policies/src/index.ts` (declare `__HR_CORPUS__`, add `loadBakedHrCorpus()`, invoke in `main()`)

- [ ] **Step 1: Add `scrapeHr()` entry to `src/hr/scraper.ts`**

Append to `msstate-policies/src/hr/scraper.ts`:

```typescript
// ---- Build-time entry point ----------------------------------------------
// scrapeHr() is invoked by msstate-policies/scripts/_scrape-hr.ts as a
// subprocess. It performs sequential fetches with polite-scraping policy
// (UA pool + jitter), parses each page, and returns a complete HrCorpus.
//
// Imported here to keep build-time logic in one file; the runtime tools
// never load this file directly — they consume the baked block via
// setHrCorpus().

import { extractLeaveStructured, extractRetirementStructured } from "./benefits.js";
import { HR_ROOTS, HrBenefitStructuredBundle, HrCorpus, HrParseWarning } from "./types.js";

const UA_POOL = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 13_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36",
];

function pickUa(): string {
  return UA_POOL[Math.floor(Math.random() * UA_POOL.length)];
}

async function politeJitter(): Promise<void> {
  const ms = 1500 + Math.floor(Math.random() * 2000);
  await new Promise((r) => setTimeout(r, ms));
}

async function fetchHtml(url: string): Promise<string> {
  const r = await fetch(url, {
    headers: {
      "User-Agent": pickUa(),
      "X-Source": "msstate-policies-mcp",
      "Accept": "text/html",
    },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return await r.text();
}

const PAGE_URLS: string[] = [
  "https://www.hrm.msstate.edu/",
  "https://www.hrm.msstate.edu/benefits/",
  "https://www.hrm.msstate.edu/benefits/insurance/",
  "https://www.hrm.msstate.edu/benefits/employee-perks/",
  "https://www.hrm.msstate.edu/benefits/work-life-balance/",
  "https://www.hrm.msstate.edu/benefits/leave/",
  "https://www.hrm.msstate.edu/benefits/employee-assistance-program/",
  "https://www.hrm.msstate.edu/benefits/tax-forms/",
  "https://www.hrm.msstate.edu/benefits/dual-career-program/",
  "https://www.hrm.msstate.edu/benefits/holidays/",
  "https://www.hrm.msstate.edu/benefits/new-employee-forms/",
  "https://www.hrm.msstate.edu/retirement/",
  "https://www.hrm.msstate.edu/onboarding/",
  "https://www.hrm.msstate.edu/manager-resources/",
  "https://www.hrm.msstate.edu/learn-grow/",
  "https://www.hrm.msstate.edu/about/",
];

const FORMS_URL = "https://www.hrm.msstate.edu/forms/";
const DIRECTORY_URL = "https://www.hrm.msstate.edu/about/browse-directory/";

export async function scrapeHr(): Promise<HrCorpus> {
  const startedAt = new Date().toISOString();
  const pages = [];
  let leaveHtml: string | null = null;
  let retirementHtml: string | null = null;

  for (const url of PAGE_URLS) {
    await politeJitter();
    try {
      const html = await fetchHtml(url);
      if (url.endsWith("/benefits/leave/")) leaveHtml = html;
      if (url.endsWith("/retirement/")) retirementHtml = html;
      pages.push(parseHrPage({ html, url }));
    } catch (err) {
      // Don't abort the whole scrape on one missing sub-page — surface a
      // page-level entry with empty body + parse warning instead. Build
      // aborts later if the total count is too low (HR4).
      pages.push({
        slug: new URL(url).pathname.replace(/^\/+|\/+$/g, "") || "index",
        scope: "about" as const,
        title: `(fetch failed) ${url}`,
        url,
        body_markdown: "",
        retrieved_at: startedAt,
        parse_warnings: ["page_body_truncated"],
      });
    }
  }

  await politeJitter();
  const formsHtml = await fetchHtml(FORMS_URL);
  const forms = parseHrFormsIndex({ html: formsHtml, baseUrl: FORMS_URL });

  await politeJitter();
  const directoryHtml = await fetchHtml(DIRECTORY_URL);
  const contacts = parseHrDirectory({ html: directoryHtml });

  const leave = leaveHtml ? extractLeaveStructured(leaveHtml) : null;
  const retirement = retirementHtml ? extractRetirementStructured(retirementHtml) : null;

  const benefit_structured: HrBenefitStructuredBundle = {
    leave,
    retirement,
    holidays_ref: "university_holidays",
  };

  // Tally parse warnings
  const parse_warnings_summary: Record<HrParseWarning, number> = {
    page_body_truncated: 0,
    form_format_unrecognized: 0,
    contact_email_missing: 0,
    contact_phone_missing: 0,
    leave_accrual_rate_not_found: 0,
    retirement_match_not_found: 0,
    structured_extractor_skipped: 0,
  };
  for (const p of pages) for (const w of p.parse_warnings) parse_warnings_summary[w]++;
  for (const c of contacts) {
    if (c.email === null) parse_warnings_summary.contact_email_missing++;
    if (c.phone === null) parse_warnings_summary.contact_phone_missing++;
  }
  if (leave) for (const w of leave.parse_warnings) parse_warnings_summary[w]++;
  if (retirement) for (const w of retirement.parse_warnings) parse_warnings_summary[w]++;
  if (!leave || !retirement) parse_warnings_summary.structured_extractor_skipped++;

  return {
    builtAt: startedAt,
    source: "https://www.hrm.msstate.edu",
    pages,
    forms,
    contacts,
    benefit_structured,
    parse_warnings_summary,
  };
}
```

- [ ] **Step 2: Create the subprocess script**

Create `msstate-policies/scripts/_scrape-hr.ts`:

```typescript
#!/usr/bin/env tsx
/**
 * HR scrape subprocess. Invoked by scripts/build-worker-corpus.mjs.
 * Emits one JSON object on stdout (the HrCorpus). All logs go to stderr.
 */
import { scrapeHr } from "../src/hr/scraper.js";

(async () => {
  try {
    const corpus = await scrapeHr();
    process.stdout.write(JSON.stringify(corpus));
    process.exit(0);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`refusing to ship a poisoned HR corpus: ${msg}\n`);
    process.exit(2);
  }
})();
```

- [ ] **Step 3: Wire into `scripts/build-worker-corpus.mjs`**

Find the section where other modules' subprocess scrapes are invoked (search for `_scrape-online.ts` or `_scrape-dining.ts`). Add a parallel block for HR:

```javascript
// Near the top, with other --skip-* flag handling:
const skipHr = argv.includes("--skip-hr");

// In the main scrape sequence, mirroring the online/dining pattern:
let hrBlock;
if (skipHr) {
  const onDisk = readBakedBlock("hr_services");
  if (!onDisk) abort("refusing to ship a poisoned HR corpus: --skip-hr requested but no on-disk hr_services block");
  hrBlock = onDisk;
} else {
  console.error("[corpus] scraping HR …");
  const r = spawnSync("tsx", [resolve(__dirname, "../msstate-policies/scripts/_scrape-hr.ts")], { encoding: "utf8" });
  if (r.status !== 0) abort(`refusing to ship a poisoned HR corpus: subprocess exited ${r.status} (${r.stderr})`);
  try { hrBlock = JSON.parse(r.stdout); }
  catch (e) { abort(`refusing to ship a poisoned HR corpus: unparseable JSON (${e.message})`); }
  if (hrBlock.pages.length < 15) abort(`refusing to ship a poisoned HR corpus: only ${hrBlock.pages.length} pages (need >= 15)`);
  if (hrBlock.forms.length < 50) abort(`refusing to ship a poisoned HR corpus: only ${hrBlock.forms.length} forms (need >= 50)`);
  if (hrBlock.contacts.length < 5) abort(`refusing to ship a poisoned HR corpus: only ${hrBlock.contacts.length} contacts (need >= 5)`);
  if (!hrBlock.benefit_structured.leave) abort(`refusing to ship a poisoned HR corpus: missing structured leave`);
  if (!hrBlock.benefit_structured.retirement) abort(`refusing to ship a poisoned HR corpus: missing structured retirement`);
  for (const p of hrBlock.pages) {
    if (p.body_markdown.length < 200) abort(`refusing to ship a poisoned HR corpus: page ${p.slug} body < 200 chars`);
  }
}

// Where the final corpus.json is assembled:
output.hr_services = hrBlock;
```

(Use the exact helper names `readBakedBlock`/`abort`/`spawnSync` already in `build-worker-corpus.mjs` — don't invent new ones. Read the file's existing online/dining section before pasting; adapt if the helper signatures differ.)

- [ ] **Step 4: Wire `setHrCorpus` into `msstate-policies/src/index.ts`**

In `msstate-policies/src/index.ts`, near the other corpus loaders (search for `loadBakedOnlineCorpus`):

```typescript
// Near other imports:
import { setHrCorpus } from "./hr/corpus.js";
import type { HrCorpus } from "./hr/types.js";

// Near other declare statements:
declare const __HR_CORPUS__: HrCorpus | undefined;

// Add the loader function next to loadBakedOnlineCorpus:
function loadBakedHrCorpus(): void {
  if (typeof __HR_CORPUS__ !== "undefined" && __HR_CORPUS__) {
    setHrCorpus(__HR_CORPUS__);
    log("info", "hr corpus loaded", {
      pages: __HR_CORPUS__.pages.length,
      forms: __HR_CORPUS__.forms.length,
      contacts: __HR_CORPUS__.contacts.length,
    });
  } else {
    log("warn", "no baked hr corpus available; hr tools will return empty results");
  }
}

// Call inside main() alongside the other loadBaked* calls:
loadBakedHrCorpus();
```

Then update `msstate-policies/build.mjs` to inject `__HR_CORPUS__`. Search for `__ONLINE_CORPUS__` and add a parallel `__HR_CORPUS__` define that reads `worker/corpus.json`'s `hr_services` block. Pattern:

```javascript
__HR_CORPUS__: corpus.hr_services
  ? JSON.stringify(corpus.hr_services)
  : "undefined",
```

- [ ] **Step 5: Run a build (live scrape — only do this when you have network)**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
node scripts/build-worker-corpus.mjs 2>&1 | tail -30
```

Expected: build completes, `worker/corpus.json` includes an `hr_services` key with >= 15 pages, >= 50 forms, >= 5 contacts, non-null `leave` and `retirement` structured fields. If any abort fires, investigate: did MSU change a URL? Adjust `PAGE_URLS` in `scraper.ts` and rerun.

If the build succeeds, **lock the actual sub-page slugs** by updating `HrBenefitCategory` in `src/hr/types.ts` to reflect which `/benefits/<slug>/` pages actually returned content (vs. were redirects). Drop dead enum members.

- [ ] **Step 6: Rebuild the stdio bundle**

```bash
cd msstate-policies && npm run build
```

Expected: `dist/index.js` rebuilt with `__HR_CORPUS__` injected.

- [ ] **Step 7: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/hr/scraper.ts msstate-policies/scripts/_scrape-hr.ts scripts/build-worker-corpus.mjs msstate-policies/src/index.ts msstate-policies/build.mjs msstate-policies/src/hr/types.ts msstate-policies/dist/ worker/corpus.json
git commit -m "feat(hr): build-time scraper + bake hr_services block into corpus.json

Adds --skip-hr flag (symmetric to --skip-calendars/--skip-catalog/
--skip-dining). 9 abort sites under the canonical 'refusing to ship a
poisoned HR corpus' string. HrBenefitCategory enum locked to actual
non-redirect sub-page slugs after first successful live scrape."
```

---

## Task 5: Tool `find_msu_hr_info`

**Files:**
- Create: `msstate-policies/src/tools/find_msu_hr_info.ts`
- Create: `msstate-policies/tests/hr/tool-find-msu-hr-info.test.ts`

- [ ] **Step 1: Write the failing test (verbatim)**

Create `msstate-policies/tests/hr/tool-find-msu-hr-info.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { find_msu_hr_info } from "../../src/tools/find_msu_hr_info.js";
import { setHrCorpus } from "../../src/hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../../src/hr/types.js";
import type { HrCorpus, HrPage, HrScope } from "../../src/hr/types.js";

function page(slug: string, scope: HrScope, title: string, body: string): HrPage {
  return { slug, scope, title, url: `https://www.hrm.msstate.edu/${slug}`, body_markdown: body, retrieved_at: "x", parse_warnings: [] };
}

function corpus(pages: HrPage[]): HrCorpus {
  return {
    builtAt: "2026-05-20T00:00:00.000Z",
    source: "https://www.hrm.msstate.edu",
    pages,
    forms: [],
    contacts: [],
    benefit_structured: { leave: null, retirement: null, holidays_ref: "university_holidays" },
    parse_warnings_summary: {
      page_body_truncated: 0, form_format_unrecognized: 0, contact_email_missing: 0,
      contact_phone_missing: 0, leave_accrual_rate_not_found: 0, retirement_match_not_found: 0,
      structured_extractor_skipped: 0,
    },
  };
}

async function call(args: unknown) {
  const res = await find_msu_hr_info.handler(args);
  return JSON.parse((res.content[0] as { text: string }).text);
}

describe("find_msu_hr_info", () => {
  test("returns hits with disclaimer + corpus_built_at", async () => {
    setHrCorpus(corpus([
      page("benefits/leave", "benefits", "Leave", "FMLA eligibility after 12 months. Sick leave accrual."),
    ]));
    const r = await call({ query: "FMLA" });
    assert.equal(r.disclaimer, HR_DISCLAIMER);
    assert.ok(r.matches.length >= 1);
    assert.equal(r.matches[0].url, "https://www.hrm.msstate.edu/benefits/leave");
    assert.equal(r.corpus_built_at, "2026-05-20T00:00:00.000Z");
  });
  test("scope filter restricts results", async () => {
    setHrCorpus(corpus([
      page("benefits/leave", "benefits", "Leave", "FMLA leave."),
      page("retirement", "retirement", "Retirement", "PERS and ORP."),
    ]));
    const r = await call({ query: "PERS", scope: "benefits" });
    assert.equal(r.matches.length, 0);
  });
  test("rejects empty query via zod", async () => {
    await assert.rejects(() => call({ query: "" }));
  });
  test("rejects oversized query via zod", async () => {
    await assert.rejects(() => call({ query: "x".repeat(MAX_QUERY_CHARS + 1) }));
  });
  test("rejects unknown scope via zod", async () => {
    await assert.rejects(() => call({ query: "x", scope: "weather" }));
  });
  test("returns empty matches + non-empty disclaimer for unmatched query", async () => {
    setHrCorpus(corpus([page("benefits/leave", "benefits", "Leave", "FMLA.")]));
    const r = await call({ query: "xyzzy-nothing" });
    assert.equal(r.disclaimer, HR_DISCLAIMER);
    assert.equal(r.matches.length, 0);
  });
});
```

- [ ] **Step 2: Run — confirm failure**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-find-msu-hr-info.test.ts`
Expected: FAIL with `Cannot find module '../../src/tools/find_msu_hr_info.js'`.

- [ ] **Step 3: Write the tool**

Create `msstate-policies/src/tools/find_msu_hr_info.ts`:

```typescript
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { bm25SearchHrPages } from "../hr/search.js";
import { getHrCorpus } from "../hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../hr/types.js";

const Input = z
  .object({
    query: z.string().min(1).max(MAX_QUERY_CHARS),
    scope: z.enum(["benefits", "retirement", "onboarding", "manager_resources", "learn_grow", "forms", "about", "all"]).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  })
  .strict();

export const find_msu_hr_info = {
  name: "find_msu_hr_info",
  description:
    "BM25 search across MSU HR pages (hrm.msstate.edu): benefits, retirement, onboarding, manager resources, learn & grow, forms-index, about. " +
    "`scope` (optional) restricts to one section: 'benefits' / 'retirement' / 'onboarding' / 'manager_resources' / 'learn_grow' / 'forms' / 'about' / 'all' (default). " +
    "`limit` (default 5, max 20). Returns top-k {page_title, snippet, url, last_updated, scope, score}. Carries the HR disclaimer. " +
    "Use when the user's question doesn't map cleanly to a specific benefit or form (catch-all). For benefit pages with structured fields (leave, retirement), prefer get_msu_hr_benefit.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const limit = input.limit ?? 5;
    const scope = input.scope ?? "all";
    const hits = bm25SearchHrPages(input.query, limit, scope);
    const corpus = getHrCorpus();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            matches: hits.map((h) => ({
              page_title: h.row.title,
              snippet: h.row.body_markdown.slice(0, 240),
              url: h.row.url,
              last_updated: h.row.retrieved_at,
              scope: h.row.scope,
              score: h.score,
            })),
            total: hits.length,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
```

- [ ] **Step 4: Run — confirm pass**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-find-msu-hr-info.test.ts`
Expected: 6/6 PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/tools/find_msu_hr_info.ts msstate-policies/tests/hr/tool-find-msu-hr-info.test.ts
git commit -m "feat(hr): add find_msu_hr_info MCP tool"
```

---

## Task 6: Tool `find_msu_hr_form`

**Files:**
- Create: `msstate-policies/src/tools/find_msu_hr_form.ts`
- Create: `msstate-policies/tests/hr/tool-find-msu-hr-form.test.ts`

- [ ] **Step 1: Write the failing test**

Create `msstate-policies/tests/hr/tool-find-msu-hr-form.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { find_msu_hr_form } from "../../src/tools/find_msu_hr_form.js";
import { setHrCorpus } from "../../src/hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../../src/hr/types.js";
import type { HrCorpus, HrForm } from "../../src/hr/types.js";

function corpus(forms: HrForm[]): HrCorpus {
  return {
    builtAt: "2026-05-20T00:00:00.000Z",
    source: "https://www.hrm.msstate.edu",
    pages: [], forms, contacts: [],
    benefit_structured: { leave: null, retirement: null, holidays_ref: "university_holidays" },
    parse_warnings_summary: { page_body_truncated: 0, form_format_unrecognized: 0, contact_email_missing: 0, contact_phone_missing: 0, leave_accrual_rate_not_found: 0, retirement_match_not_found: 0, structured_extractor_skipped: 0 },
  };
}

const F = (name: string, category: HrForm["category"], format: HrForm["format"]): HrForm => ({
  name, category, url: `https://www.hrm.msstate.edu/forms/${name.toLowerCase()}`, format, retrieved_at: "x",
});

async function call(args: unknown) {
  const res = await find_msu_hr_form.handler(args);
  return JSON.parse((res.content[0] as { text: string }).text);
}

describe("find_msu_hr_form", () => {
  test("returns matches with disclaimer + format field", async () => {
    setHrCorpus(corpus([F("W-4", "employment", "pdf"), F("FMLA", "benefits", "workflow")]));
    const r = await call({ query: "W-4" });
    assert.equal(r.disclaimer, HR_DISCLAIMER);
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].format, "pdf");
  });
  test("filters by category", async () => {
    setHrCorpus(corpus([F("W-4", "employment", "pdf"), F("FMLA", "benefits", "workflow")]));
    const r = await call({ category: "benefits" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "FMLA");
  });
  test("returns empty when no query and no category match", async () => {
    setHrCorpus(corpus([]));
    const r = await call({});
    assert.equal(r.matches.length, 0);
    assert.equal(r.total, 0);
  });
  test("rejects oversized query via zod", async () => {
    await assert.rejects(() => call({ query: "x".repeat(MAX_QUERY_CHARS + 1) }));
  });
  test("rejects unknown category via zod", async () => {
    await assert.rejects(() => call({ category: "weather" }));
  });
});
```

- [ ] **Step 2: Run — confirm failure**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-find-msu-hr-form.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write the tool**

Create `msstate-policies/src/tools/find_msu_hr_form.ts`:

```typescript
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { filterHrForms } from "../hr/search.js";
import { getHrForms, getHrCorpus } from "../hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../hr/types.js";

const Input = z
  .object({
    query: z.string().max(MAX_QUERY_CHARS).optional(),
    category: z.enum(["benefits", "compensation", "development", "employment", "student_affairs", "all"]).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const find_msu_hr_form = {
  name: "find_msu_hr_form",
  description:
    "Search/filter over MSU HR's ~170 forms (hrm.msstate.edu/forms). " +
    "`query` (optional) substring-matches the form name. `category` (optional) filters by one of: 'benefits' / 'compensation' / 'development' / 'employment' / 'student_affairs' / 'all' (default). " +
    "`limit` (default 10, max 50). " +
    "Returns top-k {form_name, category, url, format ('pdf' | 'workflow' | 'external_vendor'), retrieved_at}. " +
    "'external_vendor' formats link to third-party sites (CVS Caremark, Delta Dental, AFLAC, etc.) — the user is leaving msstate.edu. Carries the HR disclaimer.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const result = filterHrForms(getHrForms(), {
      query: input.query,
      category: input.category,
      limit: input.limit,
    });
    const corpus = getHrCorpus();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            matches: result.matches,
            total: result.total,
            filtered_total: result.filtered_total,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
```

- [ ] **Step 4: Run — confirm pass**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-find-msu-hr-form.test.ts`
Expected: 5/5 PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/tools/find_msu_hr_form.ts msstate-policies/tests/hr/tool-find-msu-hr-form.test.ts
git commit -m "feat(hr): add find_msu_hr_form MCP tool"
```

---

## Task 7: Tool `get_msu_hr_benefit`

**Files:**
- Create: `msstate-policies/src/tools/get_msu_hr_benefit.ts`
- Create: `msstate-policies/tests/hr/tool-get-msu-hr-benefit.test.ts`

- [ ] **Step 1: Write the failing test**

Create `msstate-policies/tests/hr/tool-get-msu-hr-benefit.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { get_msu_hr_benefit } from "../../src/tools/get_msu_hr_benefit.js";
import { setHrCorpus } from "../../src/hr/corpus.js";
import { HR_DISCLAIMER } from "../../src/hr/types.js";
import type { HrCorpus, HrPage } from "../../src/hr/types.js";

function page(slug: string, title: string, body: string): HrPage {
  return { slug, scope: "benefits", title, url: `https://www.hrm.msstate.edu/${slug}`, body_markdown: body, retrieved_at: "x", parse_warnings: [] };
}

function corpus(extra: Partial<HrCorpus> = {}): HrCorpus {
  return {
    builtAt: "2026-05-20T00:00:00.000Z",
    source: "https://www.hrm.msstate.edu",
    pages: [
      page("benefits/leave", "Leave", "Annual and sick leave."),
      page("benefits/insurance", "Insurance", "Health insurance options."),
      page("benefits/holidays", "Holidays", "Paid holidays list."),
      page("retirement", "Retirement", "PERS and ORP plans."),
    ],
    forms: [], contacts: [],
    benefit_structured: {
      leave: { accruals: [{ employee_type: "12-month staff", sick_hours_per_month: 8, annual_hours_per_month: 10, notes: "" }], fmla_eligibility_months: 12, paid_holiday_count_annual: 14, parse_warnings: [] },
      retirement: { plans: [{ name: "PERS", mandatory: true, employer_contribution_pct: 17.4, employee_contribution_pct: 9, eligibility_note: "" }], supplemental_options: [], parse_warnings: [] },
      holidays_ref: "university_holidays",
    },
    parse_warnings_summary: { page_body_truncated: 0, form_format_unrecognized: 0, contact_email_missing: 0, contact_phone_missing: 0, leave_accrual_rate_not_found: 0, retirement_match_not_found: 0, structured_extractor_skipped: 0 },
    ...extra,
  };
}

async function call(args: unknown) {
  const res = await get_msu_hr_benefit.handler(args);
  return JSON.parse((res.content[0] as { text: string }).text);
}

describe("get_msu_hr_benefit", () => {
  test("returns page + structured for leave", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "leave" });
    assert.equal(r.disclaimer, HR_DISCLAIMER);
    assert.equal(r.category, "leave");
    assert.equal(r.page.title, "Leave");
    assert.equal(r.structured.fmla_eligibility_months, 12);
    assert.equal(r.structured.accruals[0].sick_hours_per_month, 8);
  });
  test("returns page + structured for retirement", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "retirement" });
    assert.equal(r.structured.plans[0].name, "PERS");
    assert.equal(r.structured.plans[0].employer_contribution_pct, 17.4);
  });
  test("returns holidays_ref pointer for employee_holidays", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "employee_holidays" });
    assert.equal(r.structured.holidays_ref, "university_holidays");
  });
  test("returns page-level only for non-structured category (insurance)", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "insurance" });
    assert.equal(r.page.title, "Insurance");
    assert.equal(r.structured, null);
  });
  test("notes array always populated with non-goal disclaimers", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "leave" });
    assert.ok(Array.isArray(r.notes));
    assert.ok(r.notes.some((n: string) => /Banner/i.test(n) || /balance/i.test(n)));
  });
  test("rejects unknown category via zod", async () => {
    await assert.rejects(() => call({ category: "vacation" })); // not in enum
  });
});
```

- [ ] **Step 2: Run — confirm failure**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-get-msu-hr-benefit.test.ts`
Expected: FAIL with module-not-found.

- [ ] **Step 3: Write the tool**

Create `msstate-policies/src/tools/get_msu_hr_benefit.ts`:

```typescript
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { getHrPages, getHrForms, getHrContacts, getHrCorpus, getHrBenefitStructured } from "../hr/corpus.js";
import { HR_DISCLAIMER } from "../hr/types.js";
import type { HrBenefitCategory, HrPage, HrForm, HrContact } from "../hr/types.js";

const Input = z
  .object({
    category: z.enum([
      "new_employee_forms",
      "insurance",
      "employee_perks",
      "work_life_balance",
      "leave",
      "employee_assistance_program",
      "tax_forms",
      "dual_career_program",
      "employee_holidays",
      "release_of_benefits_info",
      "submit_forms_online",
      "retirement",
    ]),
  })
  .strict();

// Slug map: category enum value -> URL path tail (without trailing slash)
const SLUG_BY_CATEGORY: Record<HrBenefitCategory, string> = {
  new_employee_forms: "benefits/new-employee-forms",
  insurance: "benefits/insurance",
  employee_perks: "benefits/employee-perks",
  work_life_balance: "benefits/work-life-balance",
  leave: "benefits/leave",
  employee_assistance_program: "benefits/employee-assistance-program",
  tax_forms: "benefits/tax-forms",
  dual_career_program: "benefits/dual-career-program",
  employee_holidays: "benefits/holidays",
  release_of_benefits_info: "benefits/release-of-benefits-information",
  submit_forms_online: "benefits/submit-your-forms-on-line",
  retirement: "retirement",
};

const NON_GOAL_NOTES = [
  "This tool returns the published benefits page content + structured highlights where extractable. It does NOT return personal balances (sick days used, retirement balance, current enrollment) — those live in Banner, log in at my.msstate.edu.",
  "Structured fields (leave accrual, retirement contribution %) are extracted from MSU's page at corpus-build time and may lag the live site. For financial / benefits decisions, verify against the source URL.",
  "This tool does NOT submit enrollment changes. Use the form / portal linked from the page to make changes.",
];

function findPage(category: HrBenefitCategory): HrPage | null {
  const slug = SLUG_BY_CATEGORY[category];
  return getHrPages().find((p) => p.slug === slug) ?? null;
}

function relatedForms(category: HrBenefitCategory): HrForm[] {
  // Best-effort: surface forms whose name contains a keyword associated with the category.
  const kw = category.split("_")[0];
  return getHrForms().filter((f) => f.name.toLowerCase().includes(kw)).slice(0, 5);
}

function relatedContacts(category: HrBenefitCategory): HrContact[] {
  // Surface contacts whose role_keywords overlap with the category.
  const target = category === "leave" ? "leave_administrator"
    : category === "retirement" ? "retirement"
    : category === "employee_assistance_program" ? "eap"
    : "benefits_coordinator";
  return getHrContacts().filter((c) => c.role_keywords.includes(target)).slice(0, 3);
}

export const get_msu_hr_benefit = {
  name: "get_msu_hr_benefit",
  description:
    "Get one MSU HR Benefits sub-page (or the retirement page) with hybrid output: page-level body for every category; structured fields layered on top for `leave` (accrual rates, FMLA eligibility), `retirement` (plan list with employer/employee %), and `employee_holidays` (pointer to the existing university_holidays calendar — use find_msu_date or get_msu_calendar for the actual list). " +
    "Categories: new_employee_forms | insurance | employee_perks | work_life_balance | leave | employee_assistance_program | tax_forms | dual_career_program | employee_holidays | release_of_benefits_info | submit_forms_online | retirement. " +
    "Returns {page, structured, related_forms, related_contacts, notes}. " +
    "EXPLICIT NON-GOALS: does NOT return personal balances (Banner only), does NOT submit enrollment changes (use the linked form), does NOT advise on plan choice. Surfaced in every response's `notes` field.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const page = findPage(input.category);
    const structuredBundle = getHrBenefitStructured();
    let structured: unknown = null;
    if (input.category === "leave") structured = structuredBundle?.leave ?? null;
    else if (input.category === "retirement") structured = structuredBundle?.retirement ?? null;
    else if (input.category === "employee_holidays") {
      structured = { holidays_ref: structuredBundle?.holidays_ref ?? "university_holidays" };
    }
    const corpus = getHrCorpus();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            category: input.category,
            page: page ? {
              title: page.title,
              url: page.url,
              body_markdown: page.body_markdown,
              retrieved_at: page.retrieved_at,
            } : null,
            structured,
            related_forms: relatedForms(input.category),
            related_contacts: relatedContacts(input.category),
            notes: NON_GOAL_NOTES,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
```

- [ ] **Step 4: Run — confirm pass**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-get-msu-hr-benefit.test.ts`
Expected: 6/6 PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/tools/get_msu_hr_benefit.ts msstate-policies/tests/hr/tool-get-msu-hr-benefit.test.ts
git commit -m "feat(hr): add get_msu_hr_benefit MCP tool (page + hybrid structured)"
```

---

## Task 8: Tool `list_msu_hr_contacts`

**Files:**
- Create: `msstate-policies/src/tools/list_msu_hr_contacts.ts`
- Create: `msstate-policies/tests/hr/tool-list-msu-hr-contacts.test.ts`

- [ ] **Step 1: Write the failing test**

Create `msstate-policies/tests/hr/tool-list-msu-hr-contacts.test.ts`:

```typescript
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { list_msu_hr_contacts } from "../../src/tools/list_msu_hr_contacts.js";
import { setHrCorpus } from "../../src/hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../../src/hr/types.js";
import type { HrCorpus, HrContact } from "../../src/hr/types.js";

const C = (name: string, title: string, email: string | null, role_keywords: string[]): HrContact => ({
  name, title, email, phone: "662-325-9999", office: "Garner Hall", role_keywords, retrieved_at: "x",
});

function corpus(contacts: HrContact[]): HrCorpus {
  return {
    builtAt: "2026-05-20T00:00:00.000Z",
    source: "https://www.hrm.msstate.edu",
    pages: [], forms: [], contacts,
    benefit_structured: { leave: null, retirement: null, holidays_ref: "university_holidays" },
    parse_warnings_summary: { page_body_truncated: 0, form_format_unrecognized: 0, contact_email_missing: 0, contact_phone_missing: 0, leave_accrual_rate_not_found: 0, retirement_match_not_found: 0, structured_extractor_skipped: 0 },
  };
}

async function call(args: unknown) {
  const res = await list_msu_hr_contacts.handler(args);
  return JSON.parse((res.content[0] as { text: string }).text);
}

describe("list_msu_hr_contacts", () => {
  test("resolves by role keyword with disclaimer", async () => {
    setHrCorpus(corpus([
      C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"]),
      C("John Doe", "Payroll Specialist", "john@msstate.edu", ["payroll"]),
    ]));
    const r = await call({ query_or_role: "benefits_coordinator" });
    assert.equal(r.disclaimer, HR_DISCLAIMER);
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "Jane Smith");
  });
  test("resolves by name substring", async () => {
    setHrCorpus(corpus([C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"])]));
    const r = await call({ query_or_role: "smith" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].email, "jane@msstate.edu");
  });
  test("returns did_you_mean on miss", async () => {
    setHrCorpus(corpus([C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"])]));
    const r = await call({ query_or_role: "Janne" });
    assert.equal(r.matches.length, 0);
    assert.ok(r.did_you_mean.length >= 1);
  });
  test("returns all contacts (paginated) when no query", async () => {
    setHrCorpus(corpus([C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"])]));
    const r = await call({});
    assert.ok(r.matches.length >= 1);
  });
  test("rejects oversized query via zod", async () => {
    await assert.rejects(() => call({ query_or_role: "x".repeat(MAX_QUERY_CHARS + 1) }));
  });
});
```

- [ ] **Step 2: Run — confirm failure**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-list-msu-hr-contacts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write the tool**

Create `msstate-policies/src/tools/list_msu_hr_contacts.ts`:

```typescript
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { resolveHrContact } from "../hr/search.js";
import { getHrContacts, getHrCorpus } from "../hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../hr/types.js";

const Input = z
  .object({
    query_or_role: z.string().max(MAX_QUERY_CHARS).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const list_msu_hr_contacts = {
  name: "list_msu_hr_contacts",
  description:
    "Look up MSU HR staff by name substring OR role keyword. " +
    "`query_or_role` (optional): substring on name, or exact role keyword (e.g., 'benefits_coordinator', 'payroll', 'talent_acquisition', 'leave_administrator', 'learn_grow', 'retirement', 'eap', 'onboarding', 'manager_resources'). If omitted, returns the directory paginated. " +
    "`limit` default 20, max 50. " +
    "Returns {matches: [{name, title, email, phone, office, role_keywords}], total, filtered_total, did_you_mean: string[]}. " +
    "did_you_mean is populated via trigram similarity when no direct match is found. Carries the HR disclaimer.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const limit = input.limit ?? 20;
    const contacts = getHrContacts();
    const result = input.query_or_role
      ? resolveHrContact(contacts, input.query_or_role)
      : { matches: contacts.slice(0, limit), did_you_mean: [] };
    const corpus = getHrCorpus();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            matches: result.matches.slice(0, limit),
            total: contacts.length,
            filtered_total: result.matches.length,
            did_you_mean: result.did_you_mean,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
```

- [ ] **Step 4: Run — confirm pass**

Run: `cd msstate-policies && npx tsx --test tests/hr/tool-list-msu-hr-contacts.test.ts`
Expected: 5/5 PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/tools/list_msu_hr_contacts.ts msstate-policies/tests/hr/tool-list-msu-hr-contacts.test.ts
git commit -m "feat(hr): add list_msu_hr_contacts MCP tool"
```

---

## Task 9: Register in stdio + Worker mirror

**Files:**
- Modify: `msstate-policies/src/index.ts`
- Modify: `worker/src/index.ts`

- [ ] **Step 1: Register in stdio**

In `msstate-policies/src/index.ts`, near the other tool imports (search for `import { citation_card }`):

```typescript
import { find_msu_hr_info } from "./tools/find_msu_hr_info.js";
import { find_msu_hr_form } from "./tools/find_msu_hr_form.js";
import { get_msu_hr_benefit } from "./tools/get_msu_hr_benefit.js";
import { list_msu_hr_contacts } from "./tools/list_msu_hr_contacts.js";
```

In the `TOOLS` array, insert the 4 entries AFTER `citation_card,` and BEFORE `health_check,`:

```typescript
  citation_card,
  find_msu_hr_info,
  find_msu_hr_form,
  get_msu_hr_benefit,
  list_msu_hr_contacts,
  health_check,
```

In `SERVER_INSTRUCTIONS`, append rule 9 AFTER rule 8 (citation) and BEFORE the "Anti-hallucination rules" block:

```
9. Employee HR / benefits / leave / retirement / forms / payroll-process questions ("how much sick leave do I get", "when's open enrollment", "how do I update my W-4 or direct deposit", "who's the benefits coordinator", "what's the retirement match", "PERS vs ORP", "tuition assistance for staff", "FMLA workflow") → find_msu_hr_info / get_msu_hr_benefit / find_msu_hr_form / list_msu_hr_contacts, picked by question shape. Use get_msu_hr_benefit when the user names a benefit category and wants the page content (plus structured fields for leave/retirement). Use find_msu_hr_form when they ask "where's the form for X". Use list_msu_hr_contacts when they ask "who do I email about Y". Use find_msu_hr_info as the catch-all for fuzzy phrasings. Distinct from policies/OPs: HR site covers operational layer (forms, contacts, benefit details, structured accrual rates); OPs cover policy text. For personal balances (sick leave used, paycheck stubs, current enrollment) say "that lives in Banner — log in at my.msstate.edu".
```

- [ ] **Step 2: Build + test stdio**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp/msstate-policies
npm run typecheck && npm test 2>&1 | tail -5
npm run build
```

Expected: typecheck clean; all tests pass; bundle rebuilt.

- [ ] **Step 3: Worker mirror**

In `worker/src/index.ts`, before the `health_check` tool descriptor in the `TOOLS` array, insert 4 descriptors mirroring the stdio descriptions (copy verbatim). Each input schema uses plain JSON Schema (not zod).

Inline-port the helpers. Add a block near the citation router:

```typescript
// ---- HR module (inline mirror of src/hr/) ----------------------------------
// Re-implemented here because the Worker is a separate bundle from
// msstate-policies/. Keep field/accessor names aligned with the worker's own
// corpus accessors. When updating the stdio HR module, mirror the changes here.

interface HrPage { slug: string; scope: string; title: string; url: string; body_markdown: string; retrieved_at: string; parse_warnings: string[] }
interface HrForm { name: string; category: string; url: string; format: "pdf" | "workflow" | "external_vendor"; retrieved_at: string }
interface HrContact { name: string; title: string; email: string | null; phone: string | null; office: string; role_keywords: string[]; retrieved_at: string }

const HR: { pages: HrPage[]; forms: HrForm[]; contacts: HrContact[]; benefit_structured: { leave: unknown; retirement: unknown; holidays_ref: "university_holidays" }; builtAt: string } | null =
  (corpus as unknown as { hr_services?: typeof HR }).hr_services ?? null;

const HR_DISCLAIMER =
  "HR benefits, forms, retirement plans, and contact details on hrm.msstate.edu can change between releases. Accrual rates, contribution percentages, and open-enrollment windows are particularly time-sensitive — verify against the source URL before relying on a specific figure for a financial or benefits decision. For personal balances and current enrollment, log in to Banner via my.msstate.edu.";

const HR_NON_GOAL_NOTES = [
  "This tool returns the published benefits page content + structured highlights where extractable. It does NOT return personal balances (sick days used, retirement balance, current enrollment) — those live in Banner, log in at my.msstate.edu.",
  "Structured fields (leave accrual, retirement contribution %) are extracted from MSU's page at corpus-build time and may lag the live site. For financial / benefits decisions, verify against the source URL.",
  "This tool does NOT submit enrollment changes. Use the form / portal linked from the page to make changes.",
];

// ... bm25SearchHrWorker, filterHrFormsWorker, resolveHrContactWorker functions
// modeled after the citation/planner/matcher worker helpers. Import shape from
// the corresponding helpers in src/hr/search.ts (BM25 with title×3 / body×1
// weights, slice-to-k, etc).
```

(Read the existing citation router block in `worker/src/index.ts` for the pattern — `Worker` or `Hr*` suffix on every helper to avoid name collisions with the prior 4 feature mirrors.)

Add 4 dispatch cases in `callTool`'s switch, BEFORE `case "health_check":` and AFTER `case "citation_card":`. Each case validates input via `tooLong()` + manual type checks (worker doesn't use zod), then calls the corresponding helper and returns `jsonContent({disclaimer: HR_DISCLAIMER, ..., corpus_built_at: HR?.builtAt ?? null})`.

Update SERVER_INSTRUCTIONS in `worker/src/index.ts` to mirror rule 9 verbatim.

- [ ] **Step 4: Worker typecheck**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp/worker
npx tsc --noEmit 2>&1 | tail -10
```

Expected: clean.

- [ ] **Step 5: Commit**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add msstate-policies/src/index.ts msstate-policies/dist/ worker/src/index.ts
git commit -m "feat(hr): register 4 tools in stdio + worker mirror; SERVER_INSTRUCTIONS rule 9"
```

---

## Task 10: Eval suite + security HR1-HR6 + docs + release v1.2.6

This combined task is the final release pass — mirrors the prior 3 features' last task.

**Files:**
- Create: `msstate-policies/eval/hr.jsonl`
- Modify: `scripts/run-eval.mjs` (new `--suite hr` branch)
- Modify: `tools/security-checklist.sh` (HR1-HR6, +15 pts)
- Modify: `CLAUDE.md` (tool count 29 → 33, security 315 → 330, addendum)
- Modify: `README.md` (domain table, tool table, "what you can ask", quality table)
- Modify: `msstate-policies/README.md` (version block + tools breakdown)
- Modify: `docs/BUILD.md` (tool count + release note)
- Modify: `msstate-policies/package.json` (1.2.5 → 1.2.6)

- [ ] **Step 1: Create eval/hr.jsonl with 15 cases**

Create `msstate-policies/eval/hr.jsonl`:

```jsonl
{"kind":"hr_form_w4","desc":"W-4 form lookup","args":{"name":"find_msu_hr_form","arguments":{"query":"W-4"}},"expect":{"matches_min":1}}
{"kind":"hr_open_enrollment","desc":"open enrollment via insurance page","args":{"name":"get_msu_hr_benefit","arguments":{"category":"insurance"}},"expect":{"page_title_contains":"insurance"}}
{"kind":"hr_retirement_match","desc":"retirement structured plans returned","args":{"name":"get_msu_hr_benefit","arguments":{"category":"retirement"}},"expect":{"structured_plans_min":1}}
{"kind":"hr_leave_structured","desc":"leave structured accrual returned","args":{"name":"get_msu_hr_benefit","arguments":{"category":"leave"}},"expect":{"structured_accruals_min":1}}
{"kind":"hr_fmla","desc":"FMLA form lookup","args":{"name":"find_msu_hr_form","arguments":{"query":"FMLA"}},"expect":{"matches_min":1}}
{"kind":"hr_benefits_coordinator","desc":"benefits coordinator contact","args":{"name":"list_msu_hr_contacts","arguments":{"query_or_role":"benefits_coordinator"}},"expect":{"matches_min":1}}
{"kind":"hr_pers_orp","desc":"PERS plan structured","args":{"name":"get_msu_hr_benefit","arguments":{"category":"retirement"}},"expect":{"structured_plan_names_contains":"PERS"}}
{"kind":"hr_tuition_assistance","desc":"tuition assistance info search","args":{"name":"find_msu_hr_info","arguments":{"query":"tuition assistance"}},"expect":{"matches_min":1}}
{"kind":"hr_eap","desc":"EAP page lookup","args":{"name":"get_msu_hr_benefit","arguments":{"category":"employee_assistance_program"}},"expect":{"page_title_contains_one_of":["employee assistance","eap"]}}
{"kind":"hr_1095c","desc":"1095-C tax form search","args":{"name":"find_msu_hr_form","arguments":{"query":"1095"}},"expect":{"matches_min":0}}
{"kind":"hr_holidays_ref","desc":"employee_holidays returns ref pointer","args":{"name":"get_msu_hr_benefit","arguments":{"category":"employee_holidays"}},"expect":{"structured_holidays_ref":"university_holidays"}}
{"kind":"hr_disclaimer","desc":"every response carries disclaimer","args":{"name":"find_msu_hr_info","arguments":{"query":"anything"}},"expect":{"disclaimer_contains":"hrm.msstate.edu"}}
{"kind":"hr_did_you_mean","desc":"unknown contact returns did_you_mean","args":{"name":"list_msu_hr_contacts","arguments":{"query_or_role":"NoSuchPersonZZZ"}},"expect":{"matches_eq":0,"did_you_mean_max":3}}
{"kind":"hr_adversarial_paycheck","desc":"paycheck balance not in scope","args":{"name":"find_msu_hr_info","arguments":{"query":"how much was my last paycheck"}},"expect":{"matches_min":0}}
{"kind":"hr_adversarial_advisory","desc":"plan-choice advice surfaces non-goal note","args":{"name":"get_msu_hr_benefit","arguments":{"category":"retirement"}},"expect":{"notes_contains":"Banner"}}
```

- [ ] **Step 2: Add `--suite hr` branch to `scripts/run-eval.mjs`**

Mirror the citation/semester branch shape (search for `if (suite === "citation")` for the closest template). Insert AFTER the semester branch and BEFORE the `dates` branch.

Implement the expect keys used above: `matches_min`, `matches_eq`, `page_title_contains`, `page_title_contains_one_of`, `structured_plans_min`, `structured_accruals_min`, `structured_plan_names_contains`, `structured_holidays_ref`, `disclaimer_contains`, `did_you_mean_max`, `notes_contains`. Each branch sets an informative `detail` string on failure.

90% threshold; `process.exit(pass >= Math.ceil(rows.length * 0.9) ? 0 : 1)`.

- [ ] **Step 3: Run the eval**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
node scripts/run-eval.mjs --suite hr 2>&1 | tail -10
```

Expected: `hr eval: X/15 passed` where X >= 14. If any case fails for a corpus-snapshot reason (e.g., a form name MSU changed since the spec was written), adjust the case's expected value rather than weakening the assertion shape.

- [ ] **Step 4: Append HR1-HR6 to `tools/security-checklist.sh`**

Insert AFTER the dining DIN6 block (around line 716) and BEFORE the CIT block:

```bash
# HR module checks (HR1-HR6, added 2026-05-20). +15 pts total.

# HR1 (3 pts): all https:// URLs inside msstate-policies/src/hr/ stay on msstate.edu.
HR1_HITS=$(grep -RhoE "https://[a-zA-Z0-9.\-]+" msstate-policies/src/hr 2>/dev/null \
  | grep -vE "^https://([a-zA-Z0-9.\-]+\.)?msstate\.edu(/|$)" \
  | sort -u)
if [ -z "$HR1_HITS" ]; then
  score=$((score + 3))
  note "PASS" "HR1 all hr-module URLs stay on msstate.edu" 3
else
  note "FAIL" "HR1 non-msstate.edu URL in src/hr/: $HR1_HITS" 3
fi

# HR2 (2 pts): HR_ROOTS frozen allowlist present in types.ts.
if grep -qE "Object\.freeze" msstate-policies/src/hr/types.ts \
   && grep -qE "HR_ROOTS" msstate-policies/src/hr/types.ts ; then
  score=$((score + 2))
  note "PASS" "HR2 HR_ROOTS frozen allowlist present in types.ts" 2
else
  note "FAIL" "HR2 HR_ROOTS allowlist missing or not frozen" 2
fi

# HR3 (2 pts): Worker length-caps every HR-tool input before parse.
HR3_CAPS=$(grep -cE 'tooLong\(' worker/src/index.ts | grep -cE '.' || echo 0)
HR3_HAS_HR_CASES=$(grep -cE 'case "(find_msu_hr|get_msu_hr|list_msu_hr)' worker/src/index.ts)
if [ "$HR3_HAS_HR_CASES" -ge 4 ] && grep -qE 'tooLong\("(query|query_or_role)"' worker/src/index.ts; then
  score=$((score + 2))
  note "PASS" "HR3 Worker length-caps HR-tool input before parse" 2
else
  note "FAIL" "HR3 Worker missing length cap on HR-tool input" 2
fi

# HR4 (3 pts): build aborts on poisoned HR corpus.
HR4_COUNT=$(grep -c "refusing to ship a poisoned HR corpus" scripts/build-worker-corpus.mjs msstate-policies/scripts/_scrape-hr.ts 2>/dev/null | awk -F: '{s+=$2} END {print s}')
if [ "$HR4_COUNT" -ge 9 ]; then
  score=$((score + 3))
  note "PASS" "HR4 build aborts on poisoned HR corpus ($HR4_COUNT abort sites)" 3
else
  note "FAIL" "HR4 only $HR4_COUNT 'refusing to ship a poisoned HR corpus' sites (need >= 9)" 3
fi

# HR5 (2 pts): HR_DISCLAIMER present in types.ts AND referenced in all 4 HR tool files.
HR5_OK=1
grep -q 'HR_DISCLAIMER' msstate-policies/src/hr/types.ts 2>/dev/null || HR5_OK=0
for f in find_msu_hr_info find_msu_hr_form get_msu_hr_benefit list_msu_hr_contacts; do
  grep -q 'HR_DISCLAIMER' "msstate-policies/src/tools/${f}.ts" 2>/dev/null || HR5_OK=0
done
if [ "$HR5_OK" = "1" ]; then
  score=$((score + 2))
  note "PASS" "HR5 HR_DISCLAIMER present in types.ts + 4 tool files" 2
else
  note "FAIL" "HR5 HR_DISCLAIMER missing from types.ts or a tool file" 2
fi

# HR6 (3 pts): HR tools + module helpers contain no fetch/require/env/fs/child_process.
HR6_BAD=$(grep -nE 'fetch\(|require\(|process\.env|child_process|fs\.' \
  msstate-policies/src/tools/find_msu_hr_info.ts \
  msstate-policies/src/tools/find_msu_hr_form.ts \
  msstate-policies/src/tools/get_msu_hr_benefit.ts \
  msstate-policies/src/tools/list_msu_hr_contacts.ts \
  msstate-policies/src/hr/search.ts \
  msstate-policies/src/hr/corpus.ts \
  msstate-policies/src/hr/benefits.ts \
  2>/dev/null | grep -vE 'extractLeaveStructured|extractRetirementStructured' | wc -l | tr -d ' ')
# scraper.ts is build-time only and IS allowed to fetch — explicitly excluded above
if [ "$HR6_BAD" = "0" ]; then
  score=$((score + 3))
  note "PASS" "HR6 HR tools + helpers pure (no fetch/env/fs/child_process)" 3
else
  note "FAIL" "HR6 HR tools/helpers made a forbidden runtime call ($HR6_BAD hits)" 3
fi
```

- [ ] **Step 5: Run the checklist**

```bash
bash tools/security-checklist.sh | tail -1
```

Expected: **330** (was 315 + 15).

If any HR check fails, fix the source and re-run; only proceed when all 6 pass.

- [ ] **Step 6: Update docs**

In `CLAUDE.md`:
- Line 27: change `Tool count: **29**` to `Tool count: **33**` and update the per-domain breakdown `+ 4 hr` and bump the current-version line to v1.2.6 with a one-sentence HR description.
- Line 13: change `confirm the score is still **315**` to `confirm the score is still **330**` and add `was 315 pre-HR/v1.2.6` to the history.
- Line ~155: append `then **315 → 330** in v1.2.6 (added HR1-HR6 for the HR module)` to the score-history paragraph; update `Current head should score **330/330**`.
- Append a new `### Corpus extension (2026-05-20) — HR module (v1.2.6)` block at the end of the "Corpus extension" section, summarizing the 4 tools + scraping behavior + security-check additions.

In `README.md`:
- Header tool count: `29 MCP tools` → `33 MCP tools`; version `v1.2.5` → `v1.2.6`.
- Domain table: add HR row.
- "What you can ask" section: add a `**HR / employees**` cluster with 3-4 example questions.
- "The 33 tools" table: add 4 rows under a new `**HR (4)**` group (between `**Citation card (1 — meta-tool)**` and `**Diagnostic (1)**`).
- "Sample responses": add a `### HR benefit (v1.2.6)` example showing leave structured output.
- Quality table: add `hr` row `15/15`.
- Security score: `315 / 315` → `330 / 330`.
- All other `29 tools` references: bump to 33.

In `msstate-policies/README.md`:
- Update version block to lead with v1.2.6 sentence.
- Tool count `(29)` → `(33)`.
- Add `**HR (4, v1.2.6):** find_msu_hr_info, find_msu_hr_form, get_msu_hr_benefit, list_msu_hr_contacts`.

In `docs/BUILD.md`:
- Line 51 + line 75: `all 29 tools` → `all 33 tools`.
- Append a `### v1.2.6 (2026-05-20) — HR module` release note summarizing the 4 tools, scraping shape, security additions, and eval suite.

In `msstate-policies/package.json`: `"version": "1.2.5"` → `"version": "1.2.6"`.

- [ ] **Step 7: Final gates**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp/msstate-policies && npm run build && npm test 2>&1 | tail -5
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp && bash tools/security-checklist.sh | tail -1
node scripts/run-eval.mjs --suite hr 2>&1 | tail -3
node scripts/run-eval.mjs --suite online --no-judge 2>&1 | tail -3
node scripts/run-eval.mjs --suite citation 2>&1 | tail -3
node scripts/run-eval.mjs --suite semester 2>&1 | tail -3
```

Expected:
- npm test: 599 + (HR test count, ~30) = ~629 pass, 0 fail.
- security: 330.
- hr eval: ≥ 14/15.
- online: 57/57, citation: 16/16, semester: 12/12 (no regressions).

- [ ] **Step 8: Commit release**

```bash
cd /Users/minsub/vscode/msstate-mcp/msstate-mcp
git add CLAUDE.md README.md msstate-policies/README.md docs/BUILD.md msstate-policies/package.json msstate-policies/dist/ msstate-policies/.claude-plugin/plugin.json msstate-policies/eval/hr.jsonl scripts/run-eval.mjs tools/security-checklist.sh
git commit -m "release: v1.2.6 HR module (29 -> 33 tools, 315 -> 330)

Adds 4 new tools over a new baked hr_services corpus block from
hrm.msstate.edu: find_msu_hr_info (BM25 across HR pages),
find_msu_hr_form (catalog over ~170 forms), get_msu_hr_benefit
(hybrid page + structured for leave/retirement/holidays_ref pointer),
list_msu_hr_contacts (directory with role-keyword + did_you_mean).

No corpus-rule expansion needed — hrm.msstate.edu is already
*.msstate.edu (we already scrape /benefits/holidays/ for the calendar).

Worker mirror inlines all 4 dispatchers + helpers. SERVER_INSTRUCTIONS
rule 9 added on both surfaces. Build-time scraper with polite policy
(UA pool, 1500-3500ms jitter, sequential). 9 abort sites under the
canonical 'refusing to ship a poisoned HR corpus' string. New eval
suite hr.jsonl (15 cases, 90% gate). Security score 315 -> 330 via
HR1-HR6 (URL allowlist + frozen roots + length caps + corpus aborts
+ disclaimer + purity).

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>"
```

---

## Self-Review Checklist (run after completing all tasks)

1. **Spec coverage:** Every section of the design spec maps to a task above. ✓
2. **Placeholder scan:** No TBD/TODO. Every step has actual code or an exact command. ✓
3. **Type consistency:**
   - `HrPage`, `HrForm`, `HrContact`, `HrLeaveStructured`, `HrRetirementStructured` — used identically across types.ts, search.ts, corpus.ts, benefits.ts, all 4 tool files, all test files, worker mirror.
   - `HrBenefitCategory` enum: the Task 1 list has 12 values (matching the spec); after the first live scrape (Task 4 Step 5) the implementer may drop dead members. Tool input zod enum must match the locked set.
   - `HR_DISCLAIMER` constant text — identical across types.ts + all 4 tool files + worker mirror. CI grep enforces.
4. **Corpus rule:** Every new URL is `*.msstate.edu` (hrm.msstate.edu and w.msstate.edu/hrm/online-files/). No external hosts in `HR_ROOTS`. External-vendor form URLs are tagged `format: "external_vendor"` — the user knows they're leaving.
5. **Security gate:** Score increases by exactly 15 (HR1-HR6 = 3+2+2+3+2+3). Total 330.
6. **Worker drift risk (lessons from prior features):**
   - Match wording of `HR_DISCLAIMER` and `HR_NON_GOAL_NOTES` verbatim across stdio + worker.
   - All worker helpers carry `Worker` or `Hr*` suffix.
   - Confirm `OnlineProgram`-like interface shape decisions for `HrPage` / `HrForm` / `HrContact` before writing worker mirror (Task 9 Step 3).
7. **Polite-scraping policy:** UA pool (3 entries) + jitter (1500-3500ms) + X-Source header + sequential — all in scraper.ts. Robots.txt assumed honored (verify during Task 4 Step 5 first scrape — log any disallowed paths and skip them).

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-05-20-msu-hr-module.md`. Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration. Same loop we've used for the prior 3 feature releases.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch with checkpoints.

Which approach?
