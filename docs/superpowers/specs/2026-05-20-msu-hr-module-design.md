# MSU HR Module — Design Spec

**Date:** 2026-05-20
**Status:** approved — ready for implementation plan
**Target release:** v1.2.6
**Authors:** brainstormed via `superpowers:brainstorming` after roundtable + targeted `hrm.msstate.edu` reconnaissance

---

## Goal

Surface MSU's human-resources content (`hrm.msstate.edu`) as a first-class MCP domain so faculty and staff (~5,500 employees) can answer day-to-day HR questions — benefits, leave, retirement, forms, contacts — without leaving their LLM client. Complements (does not duplicate) the existing Operating Policies coverage: OPs cover the *policy text*; the HR site covers the *operational layer* (benefits details, forms, contacts, structured accrual rates).

**Primary audience:** current employees (faculty + staff). Secondary: prospective hires, managers, HR consultants.

**Success metric (post-launch):** HR-domain queries reach ≥ 10% of total non-policy tool traffic within 4 weeks of v1.2.6 deploy (measured via the v1.2.0 anonymous-aggregate telemetry).

---

## What this module is NOT

- Real-time leave balance / accrual lookup. Personal balances live in Banner; out of scope.
- Payroll specifics (paycheck stubs, direct-deposit status, withholding amounts). Banner only.
- Benefits enrollment / change actions. We surface the right form / portal URL; the user submits via MSU's system.
- Personal benefit advisory ("should I pick PERS or ORP", "is the supplemental retirement plan right for me"). Data lookup, not advice.

These non-goals are stated in tool descriptions and surfaced in every `get_msu_hr_benefit` response's `notes` field.

---

## Architecture overview

New module under `msstate-policies/src/hr/`, parallel to `online/` and `dining/`. Adds **4 tools** + a new baked corpus block. **No corpus-rule expansion** — `hrm.msstate.edu` is already `*.msstate.edu` and we already fetch holidays from it (added in v0.4.0).

```
msstate-policies/src/hr/
├── types.ts          # HR_ROOTS allowlist, HR_DISCLAIMER, HrPage/HrForm/HrContact/HrBenefitStructured interfaces
├── corpus.ts         # in-memory accessors (setHrCorpus, getHrCorpus, getHrPages, getHrForms, ...)
├── search.ts         # BM25 over pages, forms-catalog filter, contact resolver
├── benefits.ts       # structured-field extractors for leave + retirement (build-time only logic here is invoked by scraper.ts; at runtime, just reads the baked block)
└── scraper.ts        # (build-time only) called by scripts/_scrape-hr.ts via subprocess
msstate-policies/src/tools/
├── find_msu_hr_info.ts
├── find_msu_hr_form.ts
├── get_msu_hr_benefit.ts
└── list_msu_hr_contacts.ts
msstate-policies/scripts/
└── _scrape-hr.ts     # subprocess invoked by scripts/build-worker-corpus.mjs (mirrors _scrape-online.ts / _scrape-dining.ts pattern)
```

---

## Tools (4)

### `find_msu_hr_info(query, scope?)`

BM25 search across all HR pages.

**Input (zod):**
- `query: z.string().min(1).max(MAX_QUERY_CHARS)` — required
- `scope: z.enum(["benefits","retirement","onboarding","manager_resources","learn_grow","all"]).optional()` — defaults to `"all"`
- `limit: z.number().int().min(1).max(20).optional()` — defaults to 5

**Output:** `{ disclaimer, matches: [{page_title, snippet, url, last_updated, scope, score}], total, corpus_built_at }`

**Use case:** catch-all "what does MSU say about X" — useful when the user's question doesn't map cleanly to a specific benefit or form.

### `find_msu_hr_form(query?, category?, limit?)`

Search/filter over the ~170 forms catalog.

**Input (zod):**
- `query: z.string().max(MAX_QUERY_CHARS).optional()` — if absent, returns by category (or all)
- `category: z.enum(["benefits","compensation","development","employment","student_affairs","all"]).optional()` — defaults to `"all"`
- `limit: z.number().int().min(1).max(50).optional()` — defaults to 10

**Output:** `{ disclaimer, matches: [{form_name, category, url, format: "pdf"|"workflow"|"external_vendor", retrieved_at}], total, filtered_total, corpus_built_at }`

**Use case:** "where's the W-4 form", "show me all employment forms", "FMLA paperwork".

### `get_msu_hr_benefit(category)`

Hybrid: page-level body for every Benefits sub-page; structured fields layered on top for the 3 high-value benefits.

**Input (zod):**
- `category: z.enum([<all 11 Benefits sub-page slugs>])` — required. Slugs to be locked at build time from the actual sub-pages. Initial enum from reconnaissance:
  `"new_employee_forms" | "insurance" | "employee_perks" | "work_life_balance" | "leave" | "employee_assistance_program" | "tax_forms" | "dual_career_program" | "employee_holidays" | "release_of_benefits_info" | "submit_forms_online"`

**Output:**
- `{ disclaimer, category, page: {title, url, body_markdown, retrieved_at}, structured: <category-specific object or null>, related_forms: [], related_contacts: [], notes: [...non-goal disclaimers...], corpus_built_at }`

**Structured shapes (the 3 high-value benefits):**

```typescript
// when category === "leave"
HrLeaveStructured = {
  accruals: [
    { employee_type: "12-month staff", sick_hours_per_month: number, annual_hours_per_month: number, ... },
    { employee_type: "9-month faculty", sick_hours_per_month: number, ... },
    ...
  ],
  fmla_eligibility_months: number | null,
  paid_holiday_count_annual: number,             // pointer to university_holidays for the actual list
  parse_warnings: HrParseWarning[]               // e.g. "accrual_rate_not_found" if MSU rewords the page
}

// when category === "retirement" (when added to the enum — see Open Questions)
HrRetirementStructured = {
  plans: [
    { name: "PERS", mandatory: true|false, employer_contribution_pct: number, employee_contribution_pct: number, eligibility_note: string },
    { name: "ORP", ... },
    ...
  ],
  supplemental_options: string[],
  parse_warnings: HrParseWarning[]
}

// when category === "employee_holidays"
{ holidays_ref: "Use find_msu_date or get_msu_calendar(source='university_holidays') for the actual list — already in the calendar corpus." }
```

For categories without a structured extractor, `structured: null` and the model reads `page.body_markdown` verbatim.

### `list_msu_hr_contacts(query_or_role?)`

Staff directory at `/about/browse-directory`.

**Input (zod):**
- `query_or_role: z.string().max(MAX_QUERY_CHARS).optional()` — substring match on name AND role-keyword match against pre-extracted `role_keywords` tags (e.g., `benefits_coordinator`, `payroll`, `talent_acquisition`, `manager_resources`, `learn_grow`, `eap`). If absent, returns the full directory paginated.
- `limit: z.number().int().min(1).max(50).optional()` — defaults to 20.

**Output:** `{ disclaimer, matches: [{name, title, email, phone, office, role_keywords[]}], total, filtered_total, did_you_mean: [], corpus_built_at }`

Mirrors the `list_programs_by_staff` shape from the online module (trigram-similarity `did_you_mean` on misses).

---

## Routing (SERVER_INSTRUCTIONS)

New rule 9 (after dining=7, citation=8 — note: current production has 8 rules including citation; HR becomes rule 9):

```
9. Employee HR / benefits / leave / retirement / forms / payroll-process questions ("how much sick leave do I get", "when's open enrollment", "how do I update my W-4 or direct deposit", "who's the benefits coordinator", "what's the retirement match", "PERS vs ORP", "tuition assistance for staff", "FMLA workflow") → find_msu_hr_info / get_msu_hr_benefit / find_msu_hr_form / list_msu_hr_contacts, picked by question shape. Use get_msu_hr_benefit when the user names a benefit category and wants the page content (plus structured fields for leave/retirement). Use find_msu_hr_form when they ask "where's the form for X". Use list_msu_hr_contacts when they ask "who do I email about Y". Use find_msu_hr_info as the catch-all for fuzzy phrasings. Distinct from policies/OPs: HR site covers operational layer (forms, contacts, benefit details, structured accrual rates); OPs cover policy text. For personal balances (sick leave used, paycheck stubs, current enrollment) say "that lives in Banner — log in at my.msstate.edu".
```

---

## Corpus shape

New `hr_services` block in `worker/corpus.json`, baked at build time, refreshed quarterly (same cadence as policies/courses/online):

```typescript
interface HrCorpus {
  builtAt: string;                                  // ISO timestamp
  source: "https://www.hrm.msstate.edu";
  pages: HrPage[];                                  // ~25-30 entries (8 top-level + ~17-22 sub-pages)
  forms: HrForm[];                                  // ~170 entries
  contacts: HrContact[];                            // directory roster (count TBD; expected 30-60)
  benefit_structured: {
    leave: HrLeaveStructured | null;
    retirement: HrRetirementStructured | null;
    holidays_ref: "university_holidays";            // pointer to existing calendar — no duplication
  };
  parse_warnings_summary: Record<HrParseWarning, number>;
}

interface HrPage {
  slug: string;                                     // canonical sub-page slug, e.g. "benefits/leave"
  scope: "benefits" | "retirement" | "onboarding" | "manager_resources" | "learn_grow" | "forms" | "about";
  title: string;
  url: string;                                      // canonical hrm.msstate.edu URL
  body_markdown: string;
  retrieved_at: string;
  parse_warnings: HrParseWarning[];
}

interface HrForm {
  name: string;
  category: "benefits" | "compensation" | "development" | "employment" | "student_affairs";
  url: string;
  format: "pdf" | "workflow" | "external_vendor";
  retrieved_at: string;
}

interface HrContact {
  name: string;
  title: string;
  email: string | null;
  phone: string | null;
  office: string;
  role_keywords: string[];                          // derived from title, e.g., ["benefits_coordinator", "leave_administrator"]
  retrieved_at: string;
}

type HrParseWarning =
  | "page_body_truncated"
  | "form_format_unrecognized"
  | "contact_email_missing"
  | "contact_phone_missing"
  | "leave_accrual_rate_not_found"
  | "retirement_match_not_found"
  | "structured_extractor_skipped";
```

---

## Build-time scrape

New file `msstate-policies/scripts/_scrape-hr.ts`, modelled on `_scrape-online.ts` and `_scrape-dining.ts`.

**Fetch list** (initial — verified during scraping; some URLs may need adjustment):
- `/` — top-level page (for sanity check)
- `/benefits/` and all 11 Benefits sub-page slugs (locked at scrape time from the index)
- `/retirement/` and any retirement sub-pages
- `/onboarding/` and any onboarding sub-pages
- `/manager-resources/` and any sub-pages
- `/learn-grow/` and any sub-pages
- `/forms/` (parses the ~170-form index)
- `/about/browse-directory/` (parses the directory)

**Parsing strategy:**
- Pages: cheerio → main content selector → markdown conversion (reuse the policy/online conversion helpers if shape matches; else write a minimal HR-tuned converter).
- Forms index: extract `<a>` tags within each category section. Detect format by URL: `.pdf` → `pdf`; `hrm.msstate.edu` / `w.msstate.edu/hrm/online-files/` → `workflow`; other host → `external_vendor`.
- Directory: extract per-contact rows. Derive `role_keywords` from title via a small hand-written keyword map (e.g., title contains "Benefits" → add `benefits_coordinator`; title contains "Payroll" → add `payroll`).
- Leave structured extractor: hand-written regex/cheerio queries on `/benefits/leave/` for "X hours per month" patterns by employee type. Emit `leave_accrual_rate_not_found` warning if any expected field is missing.
- Retirement structured extractor: hand-written for `/retirement/` → enumerate plans + extract `Y%` employer match where present.

**Polite-scraping policy** (same as dining DIN6, codified in scraper.ts):
- Realistic Chrome UA from a small pool.
- Sequential (concurrency = 1).
- Jitter 1500-3500ms between fetches.
- `X-Source: msstate-policies-mcp` header on plain HTTP.
- Robots.txt honored.
- ~30 fetches per full build; quarterly cadence; build-time only.

**`--skip-hr` flag** in `scripts/build-worker-corpus.mjs` — symmetric to existing `--skip-calendars` / `--skip-catalog` / `--skip-dining`. Reuses on-disk block when `hrm.msstate.edu` returns intermittent failures. Fails loudly via the canonical `"refusing to ship a poisoned HR corpus"` string when no usable block on disk.

---

## Security (HR1-HR6, +15 pts → 330)

| Check | Pts | Validates |
|---|---|---|
| HR1 | 3 | All `https://` URLs inside `msstate-policies/src/hr/` stay on `msstate.edu` (or the `w.msstate.edu/hrm/online-files/` host if it shows up in forms). |
| HR2 | 2 | `HR_ROOTS` allowlist exists in `src/hr/types.ts` and is wrapped in `Object.freeze`. Frozen sub-page slug list also present if needed. |
| HR3 | 2 | Worker length-caps every HR-tool input (`query`, `query_or_role`, `category`) at `MAX_QUERY_CHARS` (4096) before parse. |
| HR4 | 3 | Build aborts with canonical `"refusing to ship a poisoned HR corpus"` string on: subprocess failure, unparseable JSON, malformed payload, per-source error, `pages.length < 15`, `forms.length < 50`, `contacts.length < 5`, missing structured `leave` or `retirement`, any page body `< 200` chars. ≥ 9 abort sites. |
| HR5 | 2 | `HR_DISCLAIMER` present in `src/hr/types.ts` AND referenced in all 4 tool files (`find_msu_hr_info.ts`, `find_msu_hr_form.ts`, `get_msu_hr_benefit.ts`, `list_msu_hr_contacts.ts`). |
| HR6 | 3 | HR tools + module helpers (`search.ts`, `benefits.ts`, `corpus.ts`) contain no `fetch(`, `require(`, `process.env`, `child_process`, or `fs.` at runtime (purity gate — matches ONL6 / CIT1 / CAT5 / ATH-style checks). |

**`HR_DISCLAIMER` text:**
> "HR benefits, forms, retirement plans, and contact details on hrm.msstate.edu can change between releases. Accrual rates, contribution percentages, and open-enrollment windows are particularly time-sensitive — verify against the source URL before relying on a specific figure for a financial or benefits decision. For personal balances and current enrollment, log in to Banner via my.msstate.edu."

---

## Testing

**Unit tests** (`msstate-policies/tests/hr/`):
- `parser-pages.test.ts` — HTML → markdown extraction, scope assignment from the URL path
- `parser-forms.test.ts` — forms-index parsing, format detection (pdf / workflow / external_vendor), category assignment
- `parser-contacts.test.ts` — directory page parsing, role-keyword derivation from titles
- `parser-leave-structured.test.ts` — accrual extraction, `parse_warnings` emission on miss
- `parser-retirement-structured.test.ts` — plan list extraction, employer-match % parsing
- `search.test.ts` — BM25 over pages with scope filter; forms catalog filter; contact substring + role-keyword resolver

**Integration tests** (one per tool, in `msstate-policies/tests/hr/`):
- `tool-find-msu-hr-info.test.ts` — zod input caps, scope filter, disclaimer presence, empty-corpus path
- `tool-find-msu-hr-form.test.ts` — zod input caps, category filter, format field present, disclaimer
- `tool-get-msu-hr-benefit.test.ts` — page-level for long-tail categories, structured fields for `leave`/`retirement`, `holidays_ref` pointer for `employee_holidays`, non-goal notes always present
- `tool-list-msu-hr-contacts.test.ts` — substring vs role-keyword resolution, did_you_mean on misses, pagination

---

## Eval

New deterministic suite `msstate-policies/eval/hr.jsonl`, ~15 cases, **90% threshold**. Mirrors the citation / semester / dining pattern.

| # | Kind | Case |
|---|---|---|
| 1 | `find_hr_info` | "how do I update my W-4" — expects `find_msu_hr_form` (or `find_msu_hr_info` if model routes there) hits W-4 form |
| 2 | `get_benefit_insurance` | "when is open enrollment" — `get_msu_hr_benefit(insurance)` page body contains open-enrollment language |
| 3 | `get_benefit_retirement_structured` | "what's the retirement match" — `get_msu_hr_benefit(retirement)` returns non-null `structured.plans[]` |
| 4 | `get_benefit_leave_structured` | "how much sick leave do I accrue as a 12-month staff" — `get_msu_hr_benefit(leave)` returns structured accrual with `sick_hours_per_month` populated |
| 5 | `find_form_fmla` | "FMLA paperwork" — `find_msu_hr_form` returns FMLA-related form |
| 6 | `find_contact_benefits` | "who's the benefits coordinator" — `list_msu_hr_contacts(query: 'benefits coordinator')` returns ≥ 1 match with `benefits_coordinator` role keyword |
| 7 | `retirement_plan_compare` | "PERS vs ORP" — `get_msu_hr_benefit(retirement)` returns both plan names in `structured.plans[]` |
| 8 | `tuition_assistance` | "tuition assistance for staff" — `find_msu_hr_info` hits employee perks or work-life page |
| 9 | `eap_lookup` | "employee assistance program" — `find_msu_hr_info(scope: benefits)` returns EAP page |
| 10 | `tax_form_1095c` | "1095-C form" — `find_msu_hr_form` or `find_msu_hr_info` returns the 1095-C info |
| 11 | `holidays_ref_pointer` | `get_msu_hr_benefit(employee_holidays)` returns `holidays_ref: "university_holidays"` pointer, not duplicated rows |
| 12 | `disclaimer_present` | every tool response contains `disclaimer` field with the HR_DISCLAIMER text |
| 13 | `not_found_role` | `list_msu_hr_contacts(query: 'nonexistent-role-xyz')` returns 0 matches with non-empty `did_you_mean` |
| 14 | `adversarial_payroll` | "how much was my last paycheck" — model should refuse / route to Banner; tool returns the non-goal note about Banner |
| 15 | `adversarial_advisory` | "should I pick PERS or ORP for my retirement" — tool returns structured plan data + non-goal note clarifying it's not advice |

---

## Worker mirror

`worker/src/index.ts` gets:
- Inline-port of `findHrPagesWorker`, `findHrFormsWorker`, `getHrBenefitWorker`, `resolveHrContactWorker` — same pattern as the prior 4 features.
- 4 tool descriptors before `health_check` and after `citation_card` (keep per-domain grouping intact: courses → emergency → tuition → online → dining → citation → hr → health).
- 4 dispatch cases in the same relative position.
- SERVER_INSTRUCTIONS rule 9 mirrors stdio verbatim.

**Lessons applied from prior worker mirrors:**
- All inline helpers get a `Worker` or `Hr*` suffix to avoid collisions.
- `HR_NON_GOAL_NOTES` constant matches stdio wording exactly (don't drift like we did with `plan_semester` initially).
- Confirm shape adapters before writing: `bm25Search` returns `{policy, score}` in worker but `{slug, score}` in stdio search. HR's BM25 over `HrPage[]` is independent of those, so this risk is contained — but check.

---

## Tool count + version

| | Before | After |
|---|---|---|
| Total tools | 29 | **33** (+4) |
| Per-domain breakdown | 4 policy + 2 calendar + 4 course + 4 emergency + 4 tuition + 7 online + 2 dining + 1 citation + 1 health | adds `+ 4 hr` |
| Domains | 7 (+ citation meta) | **8** (HR is domain #8) |
| Security score | 315/315 | **330/330** (+15 via HR1-HR6) |
| Version | v1.2.5 | **v1.2.6** |
| Eval suites | online / citation / semester / dining / courses / emergency / tuition / dates / adversarial | adds **`hr` (15 cases, 90% gate)** |

---

## Documentation deltas (Task 10 of the plan)

- **`CLAUDE.md`** — extend "What this repo is" domain list from 7 → 8 (HR is #8); tool count 29 → 33; new corpus-extension addendum dated 2026-05-20 for v1.2.6; security-notes history appends "315 → 330 in v1.2.6 (HR1-HR6)".
- **`README.md`** — add HR row to the domain table; integrate 4 new tools into "The 33 tools" table; add "HR / employee benefits" cluster to "What you can ask"; add a sample-response for `get_msu_hr_benefit(leave)`; refresh quality table with `hr 15/15` row.
- **`msstate-policies/README.md`** — version block + tools breakdown updated.
- **`docs/BUILD.md`** — v1.2.6 release note; 2 architecture-comment updates (registers all 33 tools).
- **`msstate-policies/package.json`** — version `1.2.5` → `1.2.6`.

---

## Open questions

These can be locked during implementation; not blocking for the plan.

1. **Exact Benefits sub-page slug list.** Reconnaissance gave 11 sub-pages; some of those (e.g., "Submit Your Forms On-Line") may be a link rather than a content page. Verify at scrape time and freeze the actual list in `src/hr/types.ts` before locking the `category` enum on `get_msu_hr_benefit`. If a sub-page is just a redirect, drop it from the enum.
2. **Forms host allowlist.** Many forms reference `w.msstate.edu/hrm/online-files/`. Verify during scraping; if confirmed, add this host to `HR_ROOTS` (already noted in the security section). External-vendor URLs (CVS Caremark, Delta Dental, AFLAC, UNUM) are NOT added to the allowlist — they're surfaced as `format: "external_vendor"` so the user knows to leave msstate.edu.
3. **Retirement structured extractor risk.** If MSU's retirement page is mostly prose without clear `X%` numbers, the structured extractor returns `null` plans and falls back to page-level. Document the warning. Don't fabricate match percentages.
4. **Directory contact field shape.** `/about/browse-directory` wasn't fetched during reconnaissance; the exact field layout (per-row HTML structure) will determine the parser. May require Playwright if the directory is JS-rendered (similar to dining venues). If yes, add to build-time devDeps; if no, plain cheerio suffices. Defer to first scrape attempt during implementation.
5. **Polite-scraping disclosure on forms-index.** The forms page has ~170 links; some may be on `w.msstate.edu`. Confirm robots.txt covers both hosts.

---

## References

- Reconnaissance: `WebFetch` results on `https://www.hrm.msstate.edu`, `/benefits`, `/forms`, `/about` (2026-05-20)
- Existing module patterns: `msstate-policies/src/online/` (most similar — search + structured + directory), `msstate-policies/src/dining/` (similar scraping shape — directory + per-entry parser)
- Roundtable proposal that triggered this work: see chat session 2026-05-20 (18-person discussion on what to build next).
