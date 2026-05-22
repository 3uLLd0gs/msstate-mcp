# CLAUDE.md — Working notes for any future Claude session on this repo

This file is loaded automatically by Claude Code when it operates in this repo. Read it before doing anything else.

## Reading order before non-trivial changes

For non-trivial work — and ALWAYS before touching anything security-shaped (Worker code, build chain, `dist/` regeneration, dependency bumps, CORS, error paths, logging, file modes, CI workflow, `tools/security-checklist.sh`) — read in this order:

1. **`CLAUDE.md`** (this file) — load-bearing rules: corpus rule, stderr-only logging, security-score contract. The `## Security notes (round-2 closure 2026-05-08)` section near the bottom lists specific patterns that must not regress.
2. **`SECURITY.md`** — what's in scope, what's NOT, and especially `## Out of scope: client-side circumvention`. That section defines the user-side abuse classes we explicitly *don't* defend against (local edits to the bundle, prompt-level circumvention, fork-the-corpus, LLM hallucination, indirect injection inside published PDFs). Treat anything matching those bullets as `wontfix` by design.
3. **`docs/BUILD.md`** — architecture, decision history, deferred items (M1/M2/M6), eval methodology, threat model. The **Round-2 audit closure (2026-05-08)** section captures the per-finding history (N1–N10 + DISC) that `tools/security-checklist.sh` now mechanically enforces.

After any change in scope, run `bash tools/security-checklist.sh | tail -1` and confirm the score is still **335** (was 330 pre-SYN7/v1.2.8, 315 pre-HR/v1.2.6, 310 pre-CAT5/v1.2.5, 300 pre-ONL6/v1.2.4, 292 pre-CIT/v1.2.3, 284 pre-TEL/v1.2.0, 269 pre-DIN, 257 pre-ONL, 245 pre-TUI, 235 pre-EMG, 230 pre-CAL6, 220 pre-v0.6.0, 192 pre-v0.5.0). CI hard-gates on `>= 100`; below 335 means a check regressed.

## What this repo is

`msstate-mcp` is a Model Context Protocol server that exposes seven MSU content domains to MCP-capable clients (Claude Code, Claude Desktop, Cursor, Windsurf, Zed, claude.ai connector, ChatGPT Plus/Pro connector):

1. **Operating Policies** — the `/current` index at <https://www.policies.msstate.edu/current>
2. **Six MSU academic-date sources** — registrar academic + exam calendars on `registrar.msstate.edu`, university holidays on `hrm.msstate.edu`, graduate-school PDFs on `grad.msstate.edu`, financial aid on `sfa.msstate.edu`, housing events on `housing.msstate.edu` (added in v0.4.0)
3. **MSU course catalog** — `catalog.msstate.edu` (added in v0.6.0)
4. **Emergency guidance** — `emergency.msstate.edu` (added in v0.7.0)
5. **Tuition & fees** — `controller.msstate.edu` + `vetmed.msstate.edu` (added in v0.8.0)
6. **Online programs** — `online.msstate.edu` (added in v1.0.0)
7. **Dining** — `dining.msstate.edu` → `msstatedining.mydininghub.com` (added in v1.1.0)

Tool count: **33** (4 policy + 2 calendar + 4 course + 4 emergency + 4 tuition + 7 online + 2 dining + 4 hr + 1 citation + 1 health). Current version: **v1.2.8** (2026-05-22) is a second trust-surface follow-up: closes 5 live-investigation defects (synonyms wire leak, citation_card high-confidence wrong matches, plan_semester Worker CPU crash, online deadline parser garbage, HR leave empty-accruals dead-end) + a side-finding (HR tests absent from `npm test`). No new tools; security score 330 → 335 via SYN7. v1.2.7 (2026-05-21) is the prior patch — a trust-surface follow-up to v1.2.6: extends `citation_card` to know about the HR domain (was returning `confidence: "none"` for every HR claim despite the corpus being loaded), fixes a stale-slug drift in the Worker's `HR_BENEFIT_SLUG_BY_CATEGORY_W` (5 of 10 HR categories returned `page: null` on the hosted Worker after MSU reorganized its URLs), and tightens the `relatedForms` keyword extractor for `get_msu_hr_benefit`. No new tools; no security-score change (still 330/330); 6 new HR router unit tests + 3 new citation eval cases (16 → 19). Process safeguard added to "Build / run notes" below: adding any new content domain must include a citation_card extension step. v1.2.6 (2026-05-20) added 4 new HR tools over a new baked `hr_services` corpus block scraped from hrm.msstate.edu: `find_msu_hr_info` (BM25 across HR pages), `find_msu_hr_form` (catalog over ~138 forms), `get_msu_hr_benefit` (hybrid page + structured for leave/retirement/holidays_ref pointer), `list_msu_hr_contacts` (directory with role-keyword + did_you_mean). Security score 315 → 330 via HR1-HR6. v1.2.5 (2026-05-19) adds the catalog-only `plan_semester` tool: given a department (CSE / MA / ENGL) + the student's completed courses, returns up to 3 candidate course bundles within a configurable credit-hour window. Prereq-validates each course (conservative AND on mixed/null logic; non_course gates like "instructor permission" exclude the course). Explicitly non-goal: no live section / seat availability, no degree-requirement check, no admission-probability prediction — every response surfaces these limits in the notes field. v1.2.4 (2026-05-19) adds two derived tools over the existing online corpus: `match_online_program` (profile → ranked program shortlist, scoring on career-goal keyword overlap, budget, time, state authorization) and `estimate_program_cost` (slug + credits → per-credit × credits + instructional fee + optional application fee, with degree-level credit defaults when credits aren't supplied). v1.2.3 (2026-05-19) — adds the `citation_card` meta-tool — splits an answer into sentence-level claims and returns one citation card per claim across all 7 corpora (policies, calendar, courses, emergency, tuition, online, dining); each card carries source_url + last_updated + confidence, with explicit confidence='none' for un-citable claims so the model surfaces them as unverified rather than fabricating a URL. v1.2.0 (2026-05-18) adds anonymous-aggregate Worker telemetry (Cloudflare Analytics Engine, k-anonymity enforced at query time) and the v1.2.1 development branch adds the `dates` + `adversarial` eval suites with deterministic suites CI-gated. v1.1.1 (2026-05-16) fixed the broken fuzzy program resolver (PROGRAM_STOP_WORDS + substring pre-stage), stripped analytics-injected HTML chrome from `tuition.raw_prose`, and added the `list_programs_by_staff` reverse-lookup tool. v1.1.0 (2026-05-14) added the dining module (2 tools, daily-refreshed corpus, Playwright modal-click for SPA-rendered hours, status_now computation in America/Chicago). v1.0.2 (2026-05-14) fixed the calendars stdio-bundle path + Worker fail-closed Content-Length. v1.0.1 (2026-05-13) fixed online parser admissions heading match + short_description sourcing. v1.0.0 (2026-05-13) shipped the online module (4 tools). v0.9.0 tightened the prereq parser (3 accuracy gaps closed, 2 new diagnostic fields, 3 new build-time ceilings). All sources serve a pre-baked corpus snapshot — zero runtime fetches to MSU at request time on the Worker; local stdio path live-scrapes policies. For project overview, architecture, decision history, eval methodology, and open issues, see [`docs/BUILD.md`](./docs/BUILD.md). Read it once before non-trivial work.

The server ships in two surfaces from one bundle:
- **Claude Code plugin** (`/plugin install msstate-policies@msstate-mcp`)
- **plain MCP via `npx`** (`npx -y msstate-policies-mcp`)

Both run the same `msstate-policies/dist/index.js`, which is **committed** to the repo so the plugin path resolves with no `npm install` step.

A third surface — the **Cloudflare Worker** at `https://msstate-policies-mcp.mminsub90.workers.dev/mcp` — serves both policies and calendars to claude.ai + ChatGPT connectors via JSON-RPC. The Worker reads a baked snapshot (`worker/corpus.json` containing policies + an `academic_calendar` block) regenerated by `scripts/build-worker-corpus.mjs`.

## CORPUS RULE — No trained knowledge, no web searches

**The policy corpus, the eval set, and every fact this server returns must come exclusively from <https://www.policies.msstate.edu/current> and the PDFs it links to. Nothing else.**

This is non-negotiable and applies to every Claude session that touches this repo:

- Do not populate any policy text, OP number, citation, effective date, responsible office, or any other field from training data, intuition, or general knowledge of "what universities usually have."
- Do not use `WebSearch`, `WebFetch` against non-MSU domains, or any third-party documentation, news, archive, mirror, cache, or AI-generated summary as a source for policy content. The Wayback Machine, ChatGPT logs, secondary write-ups, accreditor docs — none of them.
- Do not author eval questions of the form `{ q: "what's the rule on X?", expected_op_numbers: ["91.100"] }` from memory or a guess. Either pull the OP number by scraping/searching the live index for the relevant title, or leave it blank with a `TODO` and let a human confirm.
- Do not include "examples" in tool descriptions, README copy, or comments that quote or paraphrase policy text unless that text was just retrieved from the live site in this same session.
- Do fetch `https://www.policies.msstate.edu/current`, parse it, and follow the `<a class="btn-download">` links to extract policy text from MSU's own PDFs.
- Do use `WebFetch` and `curl` for `policies.msstate.edu` and its `*.msstate.edu` subdomains only when needed to verify selectors, audit PDFs, or seed fixtures.
- Do label any string in the codebase that didn't come from the live site as "placeholder" or "example only" so a future maintainer doesn't mistake it for ground truth.
- **MSU-authoritative includes any domain that an `*.msstate.edu` URL 200-redirects to.** The only domain admitted under this expansion today is `msstatedining.mydininghub.com` (Compass Group Touchpoint platform), pinned in the frozen `DINING_ROOTS` allowlist in `msstate-policies/src/dining/types.ts`. Adding a future redirect target requires a new spec entry and a new addendum in this file.

The whole grounding story of this MCP collapses if its inputs are contaminated by anything other than what MSU publishes. A wrong answer to "what's the policy on amnesty?" is the worst-case failure mode (the design targets 99.99% answer correctness as the north star). The simplest defense is the corpus rule above.

### Corpus extension (2026-05-11) — academic dates

The corpus also includes six named pages on msstate.edu subdomains:

1. `https://www.registrar.msstate.edu/calendars/academic-calendar` (index) + `/calendars/academic-calendar/<year>/<term>` sub-pages
2. `https://www.registrar.msstate.edu/students/schedules/exam-schedule` (index) + `/students/schedules/exam-schedule/<year>/<term>` sub-pages
3. `https://www.hrm.msstate.edu/benefits/holidays/`
4. `https://www.grad.msstate.edu/students/graduate-school-calendar` (index) + per-term PDF files under `/sites/www.grad.msstate.edu/files/<YYYY-MM>/`
5. `https://www.sfa.msstate.edu/calendars/` (index) + `/calendars/academic-calendar/<year>/<term>` sub-pages
6. `https://www.housing.msstate.edu/events/` and its event-detail sub-pages

For sources with index + sub-pages, the per-sub-page URLs are extracted from the index at runtime (the index itself is in the allowlist) — they are never constructed from a template against external input.

All other corpus-rule prohibitions apply unchanged: no training-data fallback, no third-party mirrors, no fetches against non-msstate.edu hosts, no `WebSearch` on these topics. Adding a seventh URL requires a new spec and a new addendum entry — this list is exhaustive.

### Corpus extension (2026-05-12) — course catalog

The corpus also includes the MSU course catalog on `catalog.msstate.edu`. Roots are pinned by the frozen `CATALOG_ROOTS` allowlist in `msstate-policies/src/courses/types.ts`:

1. `https://catalog.msstate.edu/azindex/` (index of all dept pages)
2. `https://catalog.msstate.edu/undergraduate/` (per-dept undergrad pages)
3. `https://catalog.msstate.edu/graduate/` (per-dept grad pages)
4. `https://catalog.msstate.edu/search/?P=<DEPT>%20<NUM>` (per-course detail)

Per-dept and per-course URLs are extracted from the live A-Z index and per-dept pages at scrape time. They are never constructed from external input — the search-style URL is built from a validated course code (`^[A-Z]{2,4}\s\d{4}$`) using `encodeURIComponent` on the department prefix.

All corpus-rule prohibitions apply: no training-data fallback, no third-party mirrors, no fetches against non-msstate.edu hosts, no `WebSearch` on this topic.

### Corpus extension (2026-05-13) — emergency guidelines

The corpus also includes emergency guidance from `www.emergency.msstate.edu`. Roots are pinned by the frozen `EMERGENCY_ROOTS` allowlist in `msstate-policies/src/emergency/types.ts`:

1. `https://www.emergency.msstate.edu/guidelines/` — 12 guideline pages (frozen slug list in `EXPECTED_GUIDELINE_SLUGS`)
2. `https://www.emergency.msstate.edu/refuge` — refuge-area table + "Important Contacts" block

Per-guideline URLs are constructed from the frozen slug list, not extracted from external input. The /refuge fetch is a single canonical URL.

All corpus-rule prohibitions apply: no training-data fallback, no third-party mirrors, no fetches against non-msstate.edu hosts, no `WebSearch` on this topic.

Every emergency tool response carries the `MANDATORY_DISCLAIMER` constant from `types.ts` ("If this is a life-threatening emergency, call 911 now (or MSU PD at 662-325-2121).") on every code path including matched=null and error-shape responses.

### Corpus extension (2026-05-13b) — tuition

The corpus also includes MSU's published tuition rates, enrollment fees, and FAQ. Roots pinned by the frozen `TUITION_ROOTS` allowlist in `msstate-policies/src/tuition/types.ts` (9 URLs):

1. `https://www.controller.msstate.edu/accountservices/tuition` (landing)
2. `https://www.controller.msstate.edu/accountservices/tuition/frequently-asked-questions` (14 Q&A pairs)
3. `https://www.controller.msstate.edu/accountservices/tuition/other-enrollment-costs` (College / Program / Course-Distance fees)
4. `https://www.controller.msstate.edu/accountservices/tuition/select-your-campus` (campus index)
5–8. `/{starkville,meridian,mgccc,online}-campus[-rates]` (4 controller campus rate pages, per-credit-hour)
9. `https://www.vetmed.msstate.edu/tuition` (DVM flat per-semester + annual)

All `https://` URLs inside `msstate-policies/src/tuition/` must stay on `*.msstate.edu`. Both `www.controller.msstate.edu` and `www.vetmed.msstate.edu` are allowed.

Every tuition-tool response carries the `TUITION_DISCLAIMER` constant from `types.ts` — including not-found and error-shape responses.

Build aborts with canonical string `"refusing to ship a poisoned tuition corpus"` (11 abort sites) on: per-source error, < 40 rate rows, missing vetmed or any controller campus, < 10 FAQ rows, 0 college fees, 0 program fees, or any rate row with `amount_usd <= 0 || > 100_000`.

### Corpus extension (2026-05-13c) — prereq tightening (v0.9.0)

Closes three measured accuracy gaps in the courses prereq parser. No new tools (still 18). The `Prereq` block gains `parse_warnings: PrereqWarning[]` and the `Course` record gains `prereq_summary: string | null`. `health_check` exposes `courses_parse_quality` aggregate counts.

**Parser improvements:**

- `extractNonCourse` broadened from 5 categories to 9 — now catches admission-status, hours-of-X, completion-of, proficiency, and broader permission phrasing. (130 → ~31 zero-prereq-extracted courses, 76% reduction.)
- `inferMinGrade` replaced single regex with a prioritized 6-pattern list. (28 → ~12 missed-grade courses, 57% reduction.)
- New `computeWarnings` helper emits 4 diagnostic categories: `non_course_unparsed`, `grade_signal_present_but_unparsed`, `grade_signal_ambiguous` (reserved), `logic_ambiguous`.

**Build aborts (3 new sites, all use the canonical "refusing to ship a poisoned course corpus" string):**

- `non_course_unparsed > 35`
- `grade_signal_present_but_unparsed > 20`
- `logic_ambiguous > 200`

Ceilings are ~10-15% above current measured baseline (31/12/169). Treat these as load-bearing. If a future parser change drops the score, fix the parser before merging — do not raise the ceiling.

**New `--skip-calendars` flag** in `scripts/build-worker-corpus.mjs`: symmetric to existing `--skip-catalog`. Reuses on-disk calendar block when MSU's registrar/sfa term pages return intermittent 403s. Fails loudly via the canonical poisoned-calendar string if no usable block on disk. Use sparingly — calendar freshness should be reasserted on a healthy MSU day before any release.

**Field stability:** `parse_warnings` is appended to `Prereq`; `prereq_summary` is appended to `Course`. Both are non-breaking additions to the JSON-RPC response shape. Worker mirrors the new fields inline.

**Source-data quirks (handled, do not regress):**

- Meridian non-resident 12-16 Total cell publishes `$14.968.00` (period instead of comma — typo). The parser reconciles Total against the line-items sum and uses the sum when drift > 5%.
- Controller per-credit-hour tables (1-11 / 1-8 buckets) have ONE Total row labeled "Total Fee (Per Credit Hour)" — that IS the headline. Per-semester tables (12-16 / 9+) have TWO Total rows: "Total Fee" (per-semester, headline) and a derived "Total Fee (Per Credit Hour)" breakdown. The parser uses a two-pass scan: collect candidates first, prefer rows WITHOUT the per-credit qualifier when multiple exist.
- Vetmed page is "Effective Fall 2025 through Summer 2026" — one academic year behind controller pages. Surfaced verbatim in `effective_term` so models can flag staleness.
- MGCCC is undergrad-only by design (Engineering on the Coast partnership). `get_msu_tuition_rate` with `campus=mgccc, level=grad` returns an explicit `not_found_reason`.

## Network access notes

- Codespace / dev sandbox: **has** network access to `policies.msstate.edu`.
- Some prior sessions ran in sandboxes that didn't — `docs/BUILD.md` still contains a few "user will run this" notes from that era. Where you have network, you can run them yourself; where you don't, defer.

## Build / run notes

- TypeScript source under `msstate-policies/src/`, bundled by `msstate-policies/build.mjs` (esbuild → CJS, single file). Bundle is committed to `msstate-policies/dist/` and self-identifies via a banner: `// msstate-policies-mcp <ver> <sha> built <iso>`.
- `pdf-parse` is **pinned** (no caret) — internal layout drifts between minor versions and we use the inner-module import (`pdf-parse/lib/pdf-parse.js`). Used for both policy PDFs and grad-school calendar PDFs. **Important**: pdf-parse uses `console.log` for warnings, which corrupts stdout when running inside the build's calendar-scrape subprocess. `scripts/_scrape-calendars.ts` patches `console.log → stderr` before any imports run; do NOT regress that or the JSON pipe to `build-worker-corpus.mjs` will break.
- All runtime logging goes to **stderr only**. `stdout` is reserved for MCP JSON-RPC framing. One stray `console.log` corrupts the protocol. Use `src/log.ts`.
- Drupal taxonomy IDs are **never** hardcoded — parse them at runtime from the dropdown options.
- **When adding a new content domain** (a new `*.msstate.edu` source with its own module under `msstate-policies/src/<module>/`), the implementation plan MUST include cross-cutting updates to `citation_card`:
  - Add the new domain to `CitationDomain` union + `ALL_DOMAINS` array in `src/citation/types.ts`.
  - Add a keyword set + route step in `src/citation/router.ts` `routeClaim`, a per-domain `search<Domain>Domain` helper, and a `case` in `searchInDomain`.
  - Add the domain to the zod `domain_hints` enum + the `by_domain_counts` initial object in `src/tools/citation_card.ts`.
  - Mirror all of the above in `worker/src/index.ts` (citation router section + `citation_card` dispatch case + tool descriptor's inputSchema enum).
  - Add ≥ 1 routing test to `tests/citation/router.test.ts` and ≥ 1 eval case to `eval/citation.jsonl`.
  Why: citation_card is a meta-tool whose value collapses for any content domain it doesn't know about (every claim from that domain returns `confidence: "none"` with null URL). The HR module shipped in v1.2.6 hit this exact bug — citation_card silently failed for HR claims until a follow-up patch added the routing.

## Security notes (round-2 closure 2026-05-08 + v0.5.0 SYN checks 2026-05-12)

The mechanical security checklist (`tools/security-checklist.sh`) was extended from 100 → 192 pts during the round-2 audit, then **192 → 220** in v0.5.0 (added SYN1-SYN6 + CAL5 regression-guard), then **220 → 230** in v0.6.0 (CAT1-CAT4), then **230 → 235** with CAL6, then **235 → 245** in v0.7.0 (added EMG1-EMG4 for the emergency module), then **245 → 257** in v0.8.0 (added TUI1-TUI5 for the tuition module), then **257 → 269** in v1.0.0 (added ONL1-ONL5 for the online module), then **269 → 284** in v1.1.0 (added DIN1-DIN6 for the dining module), then **284 → 292** in v1.2.0 (added TEL1-TEL4 for the telemetry module), then **292 → 300** in v1.2.3 (added CIT1-CIT3 for the citation_card module), then **300 → 310** in v1.2.4 (added ONL6 + bumped ONL5 file count for the matcher/estimator), then **310 → 315** in v1.2.5 (added CAT5 for plan_semester purity + input caps), then **315 → 330** in v1.2.6 (added HR1-HR6 for the HR module), then **330 → 335** in v1.2.8 (added SYN7 for synonyms-strip positive assertion). CI hard-gates pushes/PRs on `score >= 100`. Current head should score **335/335**; if you regress it, fix the failing check before merging. The round-2 closure note in [`docs/BUILD.md`](./docs/BUILD.md) covers the per-finding history (N1-N10 + CAL1-CAL4 + SYN1-SYN6). `git log --grep "N\\(1\\|2\\|3\\|4\\|5\\|6\\|7\\|8\\|9\\|10\\)"` finds round-2 commits; `git log --grep "SYN"` finds v0.5.0 commits.

A few patterns to keep in mind so the score doesn't drift:
- **Worker error paths**: never echo `(err as Error).message` to clients; always log structured fields server-side, return generic messages with the JSON-RPC `id` for correlation.
- **Worker request bodies**: keep the `Content-Length > 64_000 → 413` cap before `request.json()`. Tool-arg length cap (`MAX_QUERY_CHARS = 4096`) lives downstream.
- **Worker CORS**: do NOT add `Authorization` back to `Access-Control-Allow-Headers` unless real auth lands. The check is grep-based and will fail loudly if you do.
- **Build chain**: `scripts/build-worker-corpus.mjs` aborts on a WAF challenge for policies AND on any per-source error / zero-row result during the calendar scrape AND on >10% Anthropic Haiku paraphrase failure during v0.5.0's synonym step. Canonical abort string: `"refusing to ship a poisoned calendar corpus"`. Three SYN checks (SYN2, SYN3, SYN5) grep for this string + the missing-key assertion + paraphrase validation regex; do not soften.
- **Disk cache**: `mkdirSync({ mode: 0o700 })` + `writeFileSync({ mode: 0o600 })` are load-bearing on multi-user hosts.
- **Calendar checks (CAL1-CAL4, added 2026-05-11)**: calendar URLs hardcoded in `msstate-policies/src/calendars/types.ts`; all `https://` URLs inside `msstate-policies/src/calendars/` must stay on msstate.edu subdomains; Worker handler for `find_msu_date` caps `q.length > MAX_QUERY_CHARS` before tokenize; build aborts on calendar scrape failure.
- **Course checks (CAT1-CAT4, added 2026-05-12)**: catalog URLs anchored by the frozen `CATALOG_ROOTS` allowlist in `msstate-policies/src/courses/types.ts`; all `https://` URLs inside `msstate-policies/src/courses/` must stay on msstate.edu subdomains; Worker handlers for `search_msu_courses`, `get_msu_course`, `get_msu_course_graph` cap input length before parse; build aborts with the canonical string `"refusing to ship a poisoned course corpus"` on any of: subprocess failure, parse error, < 500 records, empty `reverse_dag` with non-empty `forward_dag`, prereq parse-exception rate > 5%.
- **Emergency checks (EMG1-EMG4, added 2026-05-13)**: emergency URLs anchored by `EMERGENCY_ROOTS` (frozen) in `msstate-policies/src/emergency/types.ts`; all `https://` URLs inside `msstate-policies/src/emergency/` must stay on msstate.edu; Worker handlers for the 3 input-taking emergency tools cap input length before parse (`list_msu_emergency_types` is exempt — takes no input); build aborts with the canonical string `"refusing to ship a poisoned emergency corpus"` on: subprocess failure, guideline count ≠ 12, any body < 200 chars, refuge count < 5, contact count < 3, or missing 911 entry.
- **Tuition checks (TUI1-TUI5, added 2026-05-13b)**: tuition URLs anchored by `TUITION_ROOTS` (frozen) in `msstate-policies/src/tuition/types.ts`; all `https://` URLs inside `msstate-policies/src/tuition/` must stay on msstate.edu; Worker handlers for `get_msu_enrollment_fees` and `find_msu_tuition_faq` cap input length before parse; build aborts with the canonical string `"refusing to ship a poisoned tuition corpus"` on subprocess failure, missing campuses, < 40 rate rows, < 10 FAQ rows, 0 college or program fees, or implausible `amount_usd`. **TUITION_DISCLAIMER** present in `types.ts` AND referenced in all 4 tuition tool files (TUI5).
- **v0.5.0 synonym checks (SYN1-SYN6 + CAL5, added 2026-05-12)** — load-bearing:
  - **SYN4 (10 pts, load-bearing): zero runtime egress to Anthropic.** `grep -rn "api\.anthropic\.com" msstate-policies/src worker/src` must equal **0**. The only allowed reference is in `scripts/build-worker-corpus.mjs`. If you ever need synonyms refreshed at runtime, that's a v0.6.0+ conversation — DO NOT add a runtime fetch to `api.anthropic.com` to `src/` in any patch release.
  - **SYN6 (refined to property-access regex)**: `row.synonyms` property access / JSON-key / destructuring under `msstate-policies/src/tools/` must equal 0. The bare word "synonyms" in user-facing strings (e.g. the mode-note `"BM25 with synonyms"`) is allowed and tested for.
  - **SYN1/SYN2/SYN3/SYN5**: no leaked Anthropic key in tree; build aborts with canonical string on >10% paraphrase failure or missing `ANTHROPIC_API_KEY`; paraphrase validation (length/digit checks) visible in source.
  - **CAL5 (regression-guard)**: `Authorization` stays out of Worker CORS allowlist.
- `SECURITY.md` `## Out of scope: client-side circumvention` captures the user-side abuse classes we explicitly disclaim. Treat that section as authoritative when triaging issue reports — anything matching those bullets is `wontfix` by design.
- `SECURITY.md` `## Build-time egress (v0.5.0)` documents that `ANTHROPIC_API_KEY` is build-time only; runtime deploys (Worker, npm) make no third-party calls.
- **Telemetry (v1.2.0+, added 2026-05-18)**: the Cloudflare Worker writes anonymous aggregate events to Cloudflare Analytics Engine — `(date, tool_name, country_bucket, ok)` only, one event per tool call. NO IPs, NO payloads, NO user identifiers, NO sub-day timestamps. Country is bucketed (`US / NA-other / EU / Other / ??`) before write, never raw country code. Query helper `scripts/telemetry-summary.mjs` enforces `HAVING calls >= 5` k-anonymity. Tool name is allowlisted against the static `TOOLS` array; unknown names are clamped to `[unknown]` to prevent indirect payload smuggling via `params.name`. Opt-out at the maintainer level via `TELEMETRY_DISABLED=1` env var; users who object switch to the npm install (records nothing). Full policy in [PRIVACY.md](PRIVACY.md). Security checks TEL1-TEL4 are mechanically enforced.

### Corpus extension (2026-05-13d) — online programs (v1.0.0)

Adds 4 MCP tools (`list_online_programs`, `get_online_program`, `get_online_admissions_process`, `find_online_info`) over a baked snapshot of online.msstate.edu — ~126 program pages + admissions process + central staff directory + 5 support pages (state-authorization, military-assistance, orientation, faq, financial-matters). Tool count 18 -> 22.

**Allowlists (frozen in `msstate-policies/src/online/types.ts`):**
- `ONLINE_ROOTS` — 4 base URLs (academic-programs index, admissions-process, staff, base for slugs)
- `SUPPORT_PAGE_SLUGS` — 5 support-page slugs pinned to whitelist

Per-program URLs are extracted from the live `/academic-programs` index, never constructed from external input. Support-page URLs are formed by joining the base + a SUPPORT_PAGE_SLUGS entry. The scraper's per-scrape program-slug allowlist is built from the index parse and pinned for the pass-2 fan-out (`isAllowedOnlineUrl` requires it).

**Mandatory disclaimer (`ONLINE_DISCLAIMER`):** "Contact info, application deadlines, tuition, and program details on online.msstate.edu can change between releases. Verify against the source URL before applying." Carried on every response. ONL5 enforces presence in all 4 tool files.

**Build aborts (13 canonical-string sites, all use "refusing to ship a poisoned online corpus"):** subprocess failure, unparseable JSON, malformed payload, any per-source error, < 100 programs, < 5 admissions sections, central_contact.email not on msstate.edu, < 1 staff, < 5 info pages, any info page body < 200 chars, no_contacts_extracted > 5, tuition_unparsed > 5, admissions_section_missing > 3.

**Per-program `parse_warnings: OnlineParseWarning[]`** (v0.9.0 pattern): `no_contacts_extracted`, `no_deadlines_extracted`, `tuition_unparsed`, `admissions_section_missing`, `format_field_missing`. Empty array means fully parsed. Build-time ceilings are category-specific — `no_deadlines_extracted` is intentionally NOT bounded because many MSU online programs legitimately don't publish a deadline on their page (~38% as of 2026-05-13).

**Parser markup patterns (handle, do not regress):**
- **Pattern A** (`tuitioncowbell` + `card-directory`): MBA-style. Tuition `<table>` inside `<div class="tuitioncowbell">`; contacts in `<div class="card-directory">`; deadlines in "Start Term / Deadline" table.
- **Pattern B** (`quickInner` blocks): BAS-style. Tuition uses `<strong id="credit_hours">` + `<strong id="isFee">`; deadline uses `<strong id="deadline">`; contacts use `advisingBlock`.
- **Pattern C** (`advisingBlock` contacts + cowbell tuition): PhD-style. Same advisingBlock contact card; tuition still cowbell.
The parser tries Pattern A first, then falls back to Pattern B / C extractors before emitting warnings.

**Server-side routing:** `InitializeResult.instructions` gains a 6th rule routing online-program / admissions / student-services questions to the 4 new tools. Distinct from policies/courses/tuition (which cover the broader MSU corpus).

**Security checks ONL1-ONL5 (+12 pts; 245 -> 257 macOS, 269 Linux CI):** allowlist URLs stay on msstate.edu; `Object.freeze` on `ONLINE_ROOTS` + `SUPPORT_PAGE_SLUGS`; Worker length-caps `q`/`subject_keyword`/`name_query` before parse; build aborts on poisoned corpus; `ONLINE_DISCLAIMER` referenced in types.ts + all 4 tool files.

### Corpus extension (2026-05-14) - dining (v1.1.0)

Adds 2 MCP tools (`list_msu_dining_locations`, `get_msu_dining_hours`) over a
hybrid-source corpus of MSU's published dining venues (~24 locations). Tool
count 22 -> 24.

**First module to exercise the expanded corpus rule.** MSU-authoritative includes
domains that an *.msstate.edu URL 200-redirects to. The only domain admitted
under this expansion today is `msstatedining.mydininghub.com` (Compass Group
Touchpoint platform), pinned in the frozen `DINING_ROOTS` allowlist in
`msstate-policies/src/dining/types.ts`. Adding a future redirect target
requires a new spec entry.

**Two-tier freshness model:**
- Worker refreshed daily via `.github/workflows/dining-refresh.yml` (09:00 UTC
  cron). No npm version bump.
- npm bundle refreshed quarterly via `.github/workflows/corpus-release.yml`
  (1st of Feb/May/Aug/Nov). Auto-bumps patch version.

`DINING_DISCLAIMER` on every response; stdio/plugin users explicitly told to
verify against the source URL.

**Extraction hybrid:** location list via static HTML scrape of /en/sitemap
(cheerio); per-location hours via Playwright (build-time devDep) clicking the
"This Week's Hours" modal trigger. Playwright chromium installed in CI only -
never shipped to runtime.

**Polite-scraping policy (DIN6):** realistic Chrome UA pool (3 versions),
sequential (concurrency=1), jitter 1500-4500ms between fetches, random scroll
2-4 increments before reading DOM, X-Source header on plain HTTP only (not on
Playwright browser context - Touchpoint's WAF redirected location pages to
/en/locations when it was present). Robots.txt honored. If Touchpoint requests
we stop, we comply and deprecate the module within one release cycle.

**Build aborts (>=6 canonical "refusing to ship a poisoned dining corpus"
sites; 10 implemented):** subprocess failure, unparseable JSON, malformed
payload, per-source error, locations.length < 15, no_hours_extracted > 5,
off-allowlist URL (per-location loop), malformed URL, --skip-dining missing
on-disk block, --skip-dining read failure.

**Per-location `parse_warnings: DiningParseWarning[]`:**
`no_hours_extracted`, `hours_format_unrecognized`, `page_timeout`. Live
baseline shows 3 venues with `hours_format_unrecognized` (Maroon Market "24
Hours" format - legitimate, not a parser bug).

**Server-side routing:** SERVER_INSTRUCTIONS gains a 7th rule routing dining
questions to the 2 new tools.

**DIN1-DIN6 security checks (+15 pts; 269 -> 284 Linux CI):** allowlist URL
discipline, frozen DINING_ROOTS, Worker input-length caps, build-time
poisoned-corpus aborts, DINING_DISCLAIMER presence, polite-scraping policy
visible in scraper.ts source.

### Corpus extension (2026-05-19) — citation card (v1.2.3)

Adds 1 meta-tool (`citation_card`) over all seven existing corpora.
No new corpus sources. Tool count 25 -> 26.

**`citation_card(text, domain_hints?)`** — splits text into sentence-level
claims, routes each to a domain via keyword heuristics (overridable via
domain_hints — hints take priority over the router, not just for ambiguous
claims), delegates to the per-corpus search helper, returns one
{claim, source_url, source_title, last_updated, snippet, confidence, reason}
card per claim. NEVER fabricates a URL — confidence='none' cards have null
fields and explanatory `reason`. Caps: 8000 input chars, 40 claims processed.

**Security checks (+8 pts, 292 -> 300):**
- CIT1 (3 pts): router + tool files contain no fetch/require/env/fs/child_process.
- CIT2 (3 pts): CITATION_DISCLAIMER referenced in tool + types.
- CIT3 (2 pts): input length cap enforced via zod max(MAX_INPUT_CHARS).

### Corpus extension (2026-05-19) — program matcher (v1.2.4)

Adds 2 derived tools (`match_online_program`, `estimate_program_cost`) over
the existing online corpus. No new corpus sources. Tool count 26 -> 28.

**`match_online_program(profile)`** — ranks up to 5 programs by deterministic
keyword + budget + time + state scoring. Reads OnlineProgram[] + state-authorization
info page only. Does NOT predict admission probability. Carries ONLINE_DISCLAIMER.

**`estimate_program_cost(slug, credits?, include_application_fee?)`** —
per_credit × credits + per-credit instructional fee. Required credits not
published by every program; defaults applied per degree level (master/cert/
specialist 30, bachelor 120, doctoral 60). Notes string surfaces every
default applied.

**Security checks updated:** ONL5 references 7 tool files (was 5). New ONL6
(10 pts): matcher + estimator + helper never call fetch/require/env/fs/
child_process. Score 300 -> 310.

### Corpus extension (2026-05-19) — semester planner (v1.2.5)

Adds 1 derived tool (`plan_semester`) over the existing CourseCorpus.
No new corpus sources. Tool count 28 -> 29.

**`plan_semester(department, completed_courses, target_credits_min?,
target_credits_max?, focus_keyword?, level?)`** — returns up to 3 candidate
course bundles within the credit-hour window. Prereq satisfaction uses
conservative AND on mixed/null logic; non_course gates (e.g., "instructor
permission") exclude the course. Bounded enumeration: candidate pool capped
at 80, bundles 1-5 courses, top 3 distinct by score (distance-to-midpoint +
dept diversity − string-hours count).

**Explicit non-goals (surfaced in every response.notes):** no live section
availability, no degree-audit, no admission-probability prediction.

**Security check (+5 pts, 310 -> 315):**
- CAT5 (5 pts): plan_semester + planner.ts contain no fetch/require/env/fs/
  child_process + zod input caps enforced (max(MAX_QUERY_CHARS) appears
  >= 2 times in plan_semester.ts).

### Corpus extension (2026-05-20) — HR module (v1.2.6)

Adds 4 derived tools over a new baked `hr_services` corpus block scraped
from hrm.msstate.edu: `find_msu_hr_info` (BM25 across HR pages),
`find_msu_hr_form` (catalog over ~138 forms), `get_msu_hr_benefit` (hybrid
page + structured for leave/retirement/holidays_ref pointer),
`list_msu_hr_contacts` (directory with role-keyword + did_you_mean).

No corpus-rule expansion needed — `hrm.msstate.edu` is already
`*.msstate.edu` (we've fetched `/benefits/holidays/` since v0.4.0). Adds
`w.msstate.edu/hrm/online-files/` to HR_ROOTS for hosted form PDFs.

**Build-time scraping** (~30s, sequential, polite UA/jitter + retry with
backoff): ~16 pages, ~138 forms, ~28 contacts. Quarterly cadence symmetric
with policies/courses/online. `--skip-hr` flag for reuse-on-disk fallback.
9 abort sites under canonical `"refusing to ship a poisoned HR corpus"`.

**Security checks (+15 pts, 315 → 330):** HR1 URL allowlist, HR2 frozen
HR_ROOTS, HR3 Worker length caps, HR4 build aborts, HR5 HR_DISCLAIMER
consistency, HR6 runtime purity (tools + helpers contain no
fetch/require/env/fs/child_process; scraper.ts excluded — build-time only).

**Worker mirror** inlines BM25 indexer + forms filter + contact resolver
with `Hr*Worker` suffix to avoid name collisions. SERVER_INSTRUCTIONS
rule 9 added on both surfaces.

Tool count 29 → 33.

### Patch release (2026-05-22) — v1.2.8 trust-surface follow-up #2

Five defects caught in a live-MCP investigation on 2026-05-21 (post-v1.2.7).
No new tools, no new corpus sources. Security score 330 → 335 via SYN7.

**1. `find_msu_date` shipped per-row `synonyms` (HIGH).** The CalendarRow
contract documented that synonyms are stripped from JSON-RPC responses,
but the handler only stripped `contentHash`. Live calls returned ~500-700
tokens of BM25 index-time noise per response, which downstream models
quote as if it were MSU wording. Fix: also destructure `synonyms` and
`score` out of the wire response in `src/tools/find_msu_date.ts`,
`src/tools/get_msu_calendar.ts`, and `worker/src/index.ts`. Test:
`tests/tool-find-msu-date.test.ts` asserts no `synonyms`/`score` keys in
the response.

**2. `citation_card` returned `confidence: "high"` for any BM25 hit (HIGH).**
`searchCalendarDomain`, `searchCoursesDomain`, `searchEmergencyDomain`,
and `searchDiningDomain` hard-coded `"high"` regardless of token overlap.
Live repro: claim "MSU spring break runs March 9-13, 2026" cited
"MSU-Meridian Commencement" with confidence "high". Fix: new
`overlapRatio()` helper in `src/citation/router.ts` gates confidence on
claim-vs-row content-token overlap (`≥0.5` → high, `≥0.25` → medium,
else low). Mirror in worker. 2 new eval cases (`eval/citation.jsonl`).

**3. `plan_semester` crashed the Worker (HIGH).** `plan_semester(CSE,
[4 completed courses])` returned Cloudflare error 1102. `MAX_CANDIDATE_POOL
= 80` × 5-deep enumeration ≈ 24M tuples — over the CF CPU budget. Fix:
lowered to 30 with a deterministic pre-sort so truncation is
reproducible. Regression test asserts the realistic CSE input completes
in < 1 s on Node (proxy for CF budget).

**4. `match_online_program` returned junk in `application_deadline_next`
(MEDIUM).** The Pattern-B `<strong id="deadline">` fallback at
`src/online/parser.ts:540` accepted any text as `date_text`. Live:
Conservation Education returned `date_text: "WFA 87"`. Fix: new
`isPlausibleDeadlineText()` requires a month name / rolling phrase / ISO
date / M/D[/Y] — otherwise emits the new `deadline_implausible` parse
warning. Build aborts if `deadline_implausible > 5` across the corpus.

**5. `get_msu_hr_benefit("leave")` left the model with no path forward
(MEDIUM).** The `/benefits/leave/` landing page is procedural — accrual
rates live in the linked Operating Policy. Extractor behavior was
correct (`leave_accrual_rate_not_found`); the runtime tool just shipped
a 9,000-char prose brick. Fix: new
`HrLeaveStructured.accruals_canonical_source_url` populated at build
time from the page's `policies.msstate.edu` anchor whose label contains
both "policy" and "leave". The tool prepends a note pointing
`get_policy` at that URL when accruals empty.

**Side finding (LOW):** `msstate-policies/package.json` `test` script
omitted `tests/hr/*.test.ts`. HR module shipped in v1.2.6 with 10 test
files (~50 tests) but they never ran via `npm test`. Fixed in this
release. New meta-test `tests/npm-test-script.test.ts` asserts the
script enumerates `tests/hr/`.

**Security check (+5 pts, 330 → 335):**
- SYN7 (5 pts): `find_msu_date`, `get_msu_calendar`, and both worker
  cases must explicitly destructure `synonyms` into a discard binding.
  Complements SYN6 (which prohibits `row.synonyms` ACCESS in `tools/`)
  by catching the spread-and-omit leak pattern as a positive assertion.

**Tests:** 611 → 662 (HR's 50 previously-uncounted tests + 1 meta-test
joined the suite; Tasks 1-5 added 9 new tests).

### Patch release (2026-05-21) — v1.2.7 trust-surface follow-up

No new tools, no corpus sources, no security-score change. Three fixes
caught in a systematic-debugging review pass after v1.2.6 shipped:

**1. citation_card had zero HR coverage (HIGH).** citation_card was authored
in v1.2.3 over 7 domains; the v1.2.6 HR module added an 8th content domain
but the HR plan never extended citation_card. Every HR claim returned
`confidence: "none"` with null URL — silently breaking the trust surface
for HR. Fix: add `"hr"` to `CitationDomain` union + `ALL_DOMAINS`, add
`HR_TERMS` keyword set + route step, add `searchHrDomain` helper delegating
to `bm25SearchHrPages`, add `"hr"` case to `searchInDomain` switch, extend
zod `domain_hints` enum + `by_domain_counts` initial object. Worker mirror
gets the same. 6 new HR router unit tests; citation eval 16/16 → 19/19.

**2. Worker HR slug-map drift (MEDIUM).** The Task 4 follow-up (commit
`4512f33`) updated stdio's `SLUG_BY_CATEGORY` in
`src/tools/get_msu_hr_benefit.ts` after MSU reorganized hrm.msstate.edu
(5 URLs returned 404). The Worker mirror's `HR_BENEFIT_SLUG_BY_CATEGORY_W`
was missed → 5 of 10 HR categories returned `page: null` on the hosted
Worker (claude.ai + ChatGPT custom connectors) while the same calls worked
on the local stdio install. Fix: align the worker map; add a "KEEP IN SYNC"
marker.

**3. `relatedForms` keyword over-matching (LOW, cosmetic).** Used
`category.split("_")[0]`, collapsing 4 of 10 category names to noisy
single keywords like "employee" or "work". Replaced with a per-category
`RELATED_FORM_KEYWORDS` map.

**Process safeguard:** the build/run notes section above now mandates that
any new content domain (a new `*.msstate.edu` source with its own module)
must include a citation_card extension step in its implementation plan.

### Corpus extension (2026-05-15) — online module fixes (v1.1.1)

Patches three bugs and adds one tool over the existing online module. No
new corpus sources; same `ONLINE_ROOTS` allowlist.

**Bugs fixed:**
- `get_online_program(name_query="online MBA")` now resolves deterministically
  to the MBA program. New `PROGRAM_STOP_WORDS = {online, program, degree,
  msu, msstate}` filter on query tokens + substring pre-stage on slug + name
  before BM25 fallback.
- `parseTuition` strips `script, style, noscript, iframe, nav, header,
  footer` before `.text()` extraction. Fixes GTM noscript-iframe leakage
  into `tuition.raw_prose`.
- Worker dispatch mirrors the stdio fix so claude.ai + ChatGPT connectors
  get the corrected behavior on deploy.

**New tool:** `list_programs_by_staff(query)` — email-primary, name-fallback
reverse lookup over a staff→programs inverted index baked into
`corpus.json.online.staff_to_programs` at scrape time. Trigram-similarity
`did_you_mean` for no-match queries (no new dep). Tool count 24 → 25.

**Build aborts** (2 new sites, total 15 with canonical "refusing to ship
a poisoned online corpus" string): empty `staff_to_programs` index;
zero program refs across all staff entries.

**Security checks updated:** ONL4 target ≥10 (was 8). ONL5 references in 5
tool files (was 4 — new `list_programs_by_staff.ts`). Score stays at **284**.
