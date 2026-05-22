# msstate-mcp

**Ask any LLM about Mississippi State University. Every claim traceable to a `msstate.edu` URL.**

> ⚠️ **Unofficial.** Not affiliated with, endorsed by, or sponsored by Mississippi State University. Always verify against the official MSU source before acting — see [Always double-check](#always-double-check).

**33 MCP tools across 8 MSU content domains, plus a trust-surface meta-tool.** Current version: **v1.2.8** (2026-05-22) — trust-surface follow-up #2: closes 5 live-investigation defects (synonyms wire leak, `citation_card` high-confidence wrong matches, `plan_semester` Worker CPU crash, online deadline parser garbage, HR leave empty-accruals dead-end) + a side-finding (HR tests absent from `npm test`); no new tools; security score 330 → 335 via SYN7. Prior release: v1.2.7 (2026-05-21) — trust-surface follow-up to v1.2.6: extends `citation_card` to know about the HR domain, fixes stale HR slug-map drift in the Worker, tightens `relatedForms` keyword extractor; no new tools; no security-score change. Works with Claude (web/mobile/Code/Desktop), ChatGPT (Plus/Pro/API), Cursor, Windsurf, Zed, and any MCP-compatible client. The hosted Cloudflare Worker ships routing instructions over MCP — the model picks the right tool without per-session prompting.

```
                                                                  MSU's site
                                                                       ↑
   ┌──────────────┐    tool call    ┌─────────────────┐    HTTP    │
   │ Claude /     │ ──────────────► │   msstate-mcp   │ ───────────┘
   │ ChatGPT /    │                 │ Worker or npm   │
   │ Cursor / …   │ ◄────────────── │                 │
   └──────────────┘   {data + URL}  └─────────────────┘
                                       pre-baked corpus
                                       OR live policy scrape
```

---

## What's covered

| Domain | Tools | Scope | Source |
|---|---|---|---|
| **Operating Policies** | 4 | 217 current OPs (PDF + landing) | `policies.msstate.edu/current` |
| **Academic dates** | 2 | 914 rows × 6 calendars (registrar / exams / HR holidays / grad / financial aid / housing) | 6 `*.msstate.edu` sources |
| **Course catalog + semester planner** | 4 | 3,737 courses, prereq DAG, candidate-schedule generator | `catalog.msstate.edu` |
| **Emergency guidance** | 4 | 12 guidelines + 6 refuge-area sets + 12 contacts | `emergency.msstate.edu` |
| **Tuition & fees** | 4 | 74 rate rows × 5 campuses + 23 fees + 14 FAQs | `controller.msstate.edu` + `vetmed.msstate.edu` |
| **Online programs + matcher + cost** | 7 | 114 programs + admissions + 23 staff + 5 support pages + profile-fit + cost rollup | `online.msstate.edu` |
| **Dining** | 2 | 24 venues + per-day hours + live open-now status | `dining.msstate.edu` → `msstatedining.mydininghub.com` |
| **HR / employees** | 4 | 16 HR pages + 138 forms + 28 contacts + structured leave/retirement | `hrm.msstate.edu` |
| **Citation card (meta)** | 1 | Splits any answer → routes each claim → returns receipts across all 8 corpora | all of the above |
| **Diagnostics** | 1 | `health_check` — counts, build timestamp, last errors | n/a |

**Quality bar:** 662 unit tests, 4 deterministic eval suites (online 57/57, citation 16/16, semester 12/12, hr 15/15), mechanical security checklist at **335/335** with CI hard-gate at ≥100.

---

## What you can ask

**Students**
- *"What do I need to take before CSE 4733?"* → walks the prereq chain
- *"What should I take next semester in CSE? I've already done CSE 1284 and MA 1713."* → returns 2-3 candidate bundles
- *"How much is in-state undergrad tuition at Starkville for Fall 2026 with 15 credit hours?"* → structured rate + breakdown
- *"When does spring break start?"* → registrar calendar
- *"Is Perry open right now?"* → live `status_now` in America/Chicago

**Prospective students (online + admissions)**
- *"Which online program fits me? I have an accounting background, want to move into data, budget $25k, 2 years."* → ranked shortlist with fit reasons, advisor names, application deadlines
- *"How much does the online MBA cost for 30 credit hours?"* → per-credit × credits + fees breakdown
- *"Does MSU online operate in my state?"* → cross-referenced against the state-authorization page
- *"What's the application deadline for the online MS in Cybersecurity?"* → per-program deadline + advisor contact

**Faculty / staff (work)**
- *"What programs is Lily Hudson responsible for?"* → reverse lookup over the online staff directory
- *"What's the grade-appeal process?"* → OP citation with verbatim text
- *"What's the policy on amnesty?"* → OP 91.100 by direct cite

**Faculty / staff (HR)**
- *"What insurance options does MSU offer employees?"* → insurance page content + structured plan highlights
- *"Where do I find the FMLA leave form?"* → form catalog lookup with URL + format
- *"What retirement plans are available?"* → structured PERS / ORP plan list + contribution notes
- *"Who's the benefits coordinator?"* → directory with role-keyword resolver
- *"When's open enrollment?"* → insurance page (always paired with a "for personal balances, log in to Banner" disclaimer)

**Anyone, on safety**
- *"Severe weather refuge for McCool Hall?"* → building-aware refuge area + 911 reminder on every code path
- *"What's the number for MSU PD?"* → 662-325-2121, with structured contact metadata

**The trust surface (`citation_card`) works on any answer** — pass the model's reply back through `citation_card(text)` to get one card per claim with `source_url`, `last_updated`, `confidence`, and `reason`. Claims it can't trace to an MSU page get `confidence: "none"` with `null` URL. **Never a fabricated citation.**

The model is told to **refuse** when no MSU source covers the question (*"What's the weather?"*, *"Football scores?"*) instead of guessing from training data.

---

## Install

| Client | Path | Time |
|---|---|---|
| **claude.ai** (paid) | [Custom connector](#claudeai-web--mobile) | 30 sec |
| **ChatGPT** (Plus/Pro) | [Custom connector](#chatgpt-plus--pro) | 30 sec |
| **Claude Code** | [Plugin command](#claude-code) | 30 sec |
| **Claude Desktop, Cursor, Windsurf, Zed** | [JSON snippet](#claude-desktop-cursor-windsurf-zed) | 1 min |
| **OpenAI API** (any plan) | [Python sample](#openai-api) | 1 min |
| **Free claude.ai** | [Starter zip](#free-claudeai) | 1 min |

### claude.ai web + mobile

Fastest path. Works in browser and Claude iOS/Android. Requires a paid Claude plan.

1. Sign in at <https://claude.ai>
2. **Settings → Connectors → Add custom connector**
3. **Name:** `MSU` &nbsp; **URL:** `https://msstate-policies-mcp.mminsub90.workers.dev/mcp`
4. Save. You should see **33 tools** appear.
5. New chat → enable the connector → ask away.

Mobile apps pick up the connector automatically once set up on web.

### ChatGPT Plus / Pro

Same flow as claude.ai. Free-tier ChatGPT can't add connectors — use the [OpenAI API path](#openai-api) instead.

1. Sign in at <https://chatgpt.com>
2. **Settings → Connectors → Add custom connector**
3. **Name:** `MSU` &nbsp; **URL:** `https://msstate-policies-mcp.mminsub90.workers.dev/mcp`
4. Save → 33 tools available.

ChatGPT routing used to be hit-or-miss because there was no way to inject a system prompt through the connector. Since v0.8.0 the server provides routing rules via MCP's `InitializeResult.instructions` field, so GPT picks the right tool out of the box.

### Claude Code

```bash
/plugin marketplace add 3uLLd0gs/msstate-mcp
/plugin install msstate-policies@msstate-mcp
```

Two commands, no JSON. Restart Claude Code if tools don't appear.

### Claude Desktop, Cursor, Windsurf, Zed

You need [Node.js 18+](https://nodejs.org).

**1. Find your client's MCP config:**

| Client | Path |
|---|---|
| Claude Desktop (macOS) | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Claude Desktop (Windows) | `%APPDATA%\Claude\claude_desktop_config.json` |
| Claude Desktop (Linux) | `~/.config/Claude/claude_desktop_config.json` |
| Cursor | Settings → MCP → Add server |
| Windsurf | Settings → MCP servers |
| Zed | `~/.config/zed/settings.json` under `context_servers` |

**2. Add this entry** (inside `"mcpServers"` if other servers already live there):

```json
{
  "mcpServers": {
    "msstate-policies": {
      "command": "npx",
      "args": ["-y", "msstate-policies-mcp"]
    }
  }
}
```

**3.** Fully quit the client (Cmd+Q / right-click tray → Quit) and reopen.

**4.** Verify the `msstate-policies` server shows **33 tools**. First call takes ~5 seconds (cold fetch); later calls reuse cached data.

Ready-to-paste snippet at [`examples/claude_desktop_config.json`](examples/claude_desktop_config.json).

### OpenAI API

Independent of your ChatGPT subscription tier. Add credit at <https://platform.openai.com>; queries cost a few cents each.

```bash
pip install openai
export OPENAI_API_KEY=sk-...
```

```python
from openai import OpenAI

client = OpenAI()
resp = client.responses.create(
    model="gpt-4o",
    # No `instructions` parameter needed — the MCP server provides
    # routing rules via InitializeResult.instructions (since v0.8.0).
    tools=[{
        "type": "mcp",
        "server_label": "msstate-policies",
        "server_url": "https://msstate-policies-mcp.mminsub90.workers.dev/mcp",
        "require_approval": "never",
    }],
    input="What do I need to take before CSE 4733?",
)

for item in resp.output:
    if getattr(item, "type", None) == "message":
        for c in item.content:
            if getattr(c, "type", None) == "output_text":
                print(c.text)
```

Runnable sample at [`examples/openai_api_sample.py`](examples/openai_api_sample.py).

### Free claude.ai

Free claude.ai can't add MCP connectors. Use a curated **starter zip** of 22 high-traffic policy PDFs + a system-prompt template. Policies only (everything else changes too often for a static drop).

1. Download `msstate-policies-starter.zip` from the [latest release](https://github.com/3uLLd0gs/msstate-mcp/releases/latest)
2. Sign in at <https://claude.ai>, create a **Project**
3. Unzip + drag the PDFs + `SYSTEM_PROMPT.txt` into the Project's knowledge area
4. Ask policy questions inside that Project

---

## The 33 tools

| Tool | Use it for |
|---|---|
| **Policies (4)** | |
| `chain_find_relevant_policies` | One-call workflow: question → top-k policies → grounded answer with citation |
| `search_policies` | Keyword search; returns OP numbers + snippets |
| `get_policy` | Full text of one OP by number (`91.100`) or URL |
| `cite_policy` | Format a short or full citation string |
| **Calendars (2)** | |
| `find_msu_date` | Natural-language date lookup across 6 calendars. BM25 + LLM-paraphrased synonyms baked at build time — no runtime API. Smart fallback for term-specific queries when grad/financial-aid calendars haven't published yet. |
| `get_msu_calendar` | Raw dump of one calendar source with optional term filter |
| **Courses + planner (4)** | |
| `search_msu_courses` | Fuzzy search by code, title, or description (BM25 with code×4 / title×3 / description×1) |
| `get_msu_course` | One course's full record — title, hours, prereqs (structured + `prereq_summary` + `parse_warnings`), cross-listings, source URL |
| `get_msu_course_graph` | Walk the prereq DAG forward (`prereqs`) or reverse (`unlocks`). Depth 1–10, cycle detection, partial results when truncated |
| `plan_semester` | **v1.2.5.** Department + completed courses → up to 3 candidate course bundles. Prereq-validated (conservative AND on mixed/null; non_course gates like "instructor permission" exclude the course). Explicit non-goals in every response: no live sections, no degree-audit, no admission prediction. |
| **Emergency (4)** | |
| `get_msu_emergency_guideline` | Slug / alias / free-text fuzzy lookup. Body verbatim + 911 reminder + quick contacts. *Every response leads with the 911 reminder on every code path.* |
| `list_msu_emergency_types` | Enumerate the 12 published emergency-guideline types |
| `find_msu_severe_weather_refuge` | Severe-weather refuge area by building name. Returns interior-room fallback when the building isn't on the list |
| `get_msu_emergency_contacts` | 911 / MSU PD / Counseling / off-campus contacts. Filter by `all` \| `emergency` \| `campus` \| `off_campus` |
| **Tuition (4)** | |
| `get_msu_tuition_rate` | Structured rate by campus + level + residency + (optional) term + credit_hours. Line-item breakdown, verbatim `effective_term`, mandatory "rates subject to change" disclaimer |
| `get_msu_enrollment_fees` | Per-college / per-program / per-course fees with substring filter |
| `find_msu_tuition_faq` | BM25 search across MSU's 14-question tuition FAQ |
| `list_msu_tuition_campuses` | 5 published tuition campuses with `levels_offered` + `rate_basis` + source URL |
| **Online (7)** | |
| `list_online_programs` | Browse/filter MSU's 114 online programs by degree level + subject keyword |
| `get_online_program` | One program's full record (contacts, deadlines, tuition, accreditation, forms) by slug or fuzzy name |
| `get_online_admissions_process` | Admissions process sectioned by student type + central front-desk contact + application-fee tiers |
| `find_online_info` | BM25 search over 5 support pages (state authorization, military assistance, orientation, FAQ, financial matters) + staff |
| `list_programs_by_staff` | Reverse lookup: email or staff name → full program portfolio with per-program role labels |
| `match_online_program` | **v1.2.4.** Profile (career_goal, level, budget, time, state) → top-5 ranked with fit_score, fit_reasons, deadline, contact, estimated cost, state_authorization_flag. Does NOT predict admission probability. |
| `estimate_program_cost` | **v1.2.4.** Slug + credits (optional, defaults per degree level) → per_credit × credits + instructional fee + optional app fee, with `notes` surfacing every default applied. MSU Online tuition is largely flat-rate. |
| **Dining (2)** | |
| `list_msu_dining_locations` | Browse/filter dining venues; open-now filter; substring match |
| `get_msu_dining_hours` | Full per-venue hours (all 7 days) + `status_now` computed in America/Chicago |
| **HR (4) — v1.2.6** | |
| `find_msu_hr_info` | BM25 across HR pages (benefits / retirement / onboarding / manager_resources / learn_grow / forms / about). Catch-all for fuzzy phrasings |
| `find_msu_hr_form` | Search/filter over 138 forms by name and 5 categories. Format-tagged (`pdf` / `workflow` / `external_vendor` — vendor URLs leave msstate.edu) |
| `get_msu_hr_benefit` | Hybrid: page body for every benefit + structured fields for `leave` (accrual + FMLA) / `retirement` (PERS / ORP / supplemental %) / `employee_holidays` (pointer to existing calendar). Non-goal notes in every response |
| `list_msu_hr_contacts` | Substring on name + role-keyword resolver (`benefits_coordinator`, `payroll`, `talent_acquisition`, …) + trigram `did_you_mean` on misses |
| **Citation card (1) — meta-tool** | |
| `citation_card` | **v1.2.3.** Given any answer `text`, splits → routes each claim to one of the 8 corpora → returns one card per claim: `{claim, domain, source_url, source_title, last_updated, snippet, confidence, reason}`. `confidence='none'` cards have null URL — **never a fabricated citation.** |
| **Diagnostic (1)** | |
| `health_check` | Per-source counts, last-build timestamp, last errors |

---

## Sample responses

### HR benefit (v1.2.6)

*"What retirement plans does MSU offer staff?"*

> MSU offers the following retirement plans:
>
> **PERS (Public Employees' Retirement System)** — mandatory state plan.
> - Employer contribution: per the page (verify the current %)
> - Employee contribution: per the page
>
> **ORP (Optional Retirement Plan)** — alternative for eligible faculty/staff.
>
> Supplemental options available via TIAA-CREF + voluntary 403(b).
>
> *HR benefits, forms, retirement plans, and contact details on hrm.msstate.edu can change between releases. For personal balances and current enrollment, log in to Banner via my.msstate.edu.*
>
> **Source:** [Retirement](https://www.hrm.msstate.edu/retirement) (HR corpus built 2026-05-20).

### Program matcher (v1.2.4)

*"I'm an accountant looking to move into data analytics. Master's, $30k budget, 2 years."*

> **Top 3 matches** (49 online masters considered):
>
> **1. Master of Applied Data Science** (`msdata`) — fit_score 95. Matches career_goal tokens (2/3); within budget; level fits 24mo time budget. Estimated total: ~$13,950 (30 credits default). Next deadline: Fall — August 1. Contact: program advisor.
> **2. Master of Business Administration** (`mba`) — fit_score 78. Matches "business" token; within budget; level fits time budget.
> **3. M.S. in Information Systems** — fit_score 75.
>
> *State authorization not checked (no `state` supplied). Estimates assume the 30-credit default; programs may publish exact required credits on their page.*

### Semester planner (v1.2.5)

*"I'm a CSE student who's done CSE 1284, CSE 1213, MA 1713, ENGL 1113. Plan my next 12-credit semester."*

> **3 candidate bundles** (catalog-only; verify section availability separately):
>
> | Bundle | Total | Courses |
> |---|---|---|
> | **Core load** | 12 cr | CSE 2383, CSE 2813, CSE 2114, ENGL 1173 |
> | **Balanced load** | 12 cr | CSE 2383, MA 1723, HI 1063, COMM 1003 |
> | **Stretch load** | 12 cr | CSE 2383, CSE 2813, MA 1723, PSY 1013 |
>
> *Plan does NOT check live section / seat availability. Plan does NOT verify degree requirement coverage. Plan does NOT predict admission to restricted courses.* Treat as a starting point for advising.

### Citation card (v1.2.3)

Given the answer: *"MSU OP 91.100 governs amnesty. Spring break begins March 9, 2027. The online MBA application deadline is August 1."*

> **3 cards:**
> - *"MSU OP 91.100 governs amnesty"* — domain: `policies`, confidence: `high`, source: <https://www.policies.msstate.edu/policy/91100>
> - *"Spring break begins March 9, 2027"* — domain: `calendar`, confidence: `high`, source: registrar academic calendar
> - *"The online MBA application deadline is August 1"* — domain: `online`, confidence: `medium`, source: <https://www.online.msstate.edu/program/mba>

### Tuition

*"How much is in-state undergrad tuition at Starkville for Fall 2026 with 15 credit hours?"*

> Starkville Campus, in-state undergraduate, Fall 2026 / Spring 2027, full-time (12–16 hours):
>
> **$5,497.50 per semester.** Breakdown:
> - Tuition & Required Fees: $5,422.50
> - Capital Improvement Fee: $50.00
> - Student Activities Fee: $25.00
>
> *Rates are subject to change without notice. Verify at controller.msstate.edu before paying.*

### Emergency

*"What do I do if there's a tornado warning on campus?"*

> *If this is a life-threatening emergency, call 911 now (or MSU PD at 662-325-2121).*
>
> Per MSU's published severe-weather guideline:
> - Go to the nearest Severe Weather Refuge Area immediately when you hear MaroonAlert or a tornado siren.
> - If you can't reach a designated refuge, move to the lowest interior room with no windows.
> - Stay away from windows; protect your head and neck.
>
> **Source:** [Severe Weather / Tornado](https://www.emergency.msstate.edu/guidelines/severe-weather-tornado/).

---

## Always double-check

This server is built to **reduce** wrong answers — verbatim quoting, citation URLs in every response, refusal when no MSU source matches, optional `citation_card` trust surface. It cannot **eliminate** wrong answers. Click through before acting on:

- **Money-shaped** — tuition, fees, payment deadlines, financial aid, retirement match %, leave accrual rates.
- **Time-shaped** — registration windows, exam dates, application deadlines, dining hours during commencement/breaks/summer, open enrollment.
- **Safety-shaped** — emergency procedures, refuge locations. **Life-threatening situations: call 911 (or MSU PD at 662-325-2121) — not this server.**
- **Compliance-shaped** — academic policies, Title IX, FERPA, Greek-life conduct rules, HR benefits enrollment.

**Why you still need to verify:**

- **Corpus snapshots can be stale.** Worker non-dining corpora rebuild quarterly (next: 2026-08-01); dining rebuilds daily. MSU can update a page between rebuilds. Every response includes `corpus_built_at` — if it's old and the topic moves fast (tuition, deadlines, benefit %), distrust it.
- **LLMs can mis-quote.** Tool responses include verbatim source text; the model occasionally paraphrases anyway. The citation URL gives you ground truth. `citation_card` is the structural check.
- **MSU can change a page.** Build-time guards reject obviously broken snapshots, but subtler drift can slip through. The HR v1.2.6 ship caught and fixed 5 reorganized URLs during integration — pattern will recur.
- **This project is unofficial.** Final authority is `msstate.edu` today, not what the snapshot said yesterday.

Issues with wrong answers: <https://github.com/3uLLd0gs/msstate-mcp/issues>.

---

## What this WON'T do (limitations)

1. **Not a substitute for emergency services.** Returns MSU's *published* guidance verbatim. Not real-time alerts, not dispatch, not triage, not counseling. **Call 911 or MSU PD (662-325-2121) for actual emergencies.** Every emergency response leads with that reminder.
2. **Snapshots, not live data.** Worker reads pre-built corpus (daily for dining, quarterly for everything else). Local stdio path live-scrapes policies on demand.
3. **No coverage of:** Banner-gated personal data (financial aid status, billing, registration, paychecks, sick-leave balance, current benefits enrollment, advisee rosters), live section/seat availability, archived catalog editions.
4. **No predictions.** `match_online_program` ranks fit but does NOT predict admission probability. `plan_semester` returns candidates but does NOT predict whether you'll get into a restricted course. `get_msu_hr_benefit` returns plan details but does NOT advise which retirement plan to pick.
5. **LLM behavior is the model's responsibility.** Tools return grounded data with citations. The server provides routing + anti-hallucination instructions via MCP, but final enforcement lives in the model. `citation_card` exists to verify output structurally.
6. **Hosted Worker is unauthenticated.** Anyone on the internet can call it. Cloudflare's free-tier rate limits only. For auth, run locally.
7. **Course prereqs: lossless codes, best-effort logic.** `required_courses` + `raw_prose` are authoritative. `logic` (and/or/mixed) and `min_grade` are best-effort. `plan_semester` treats mixed/null as conservative AND; non_course gates ("instructor permission") exclude.
8. **HR structured fields are best-effort.** Leave accrual rates and retirement contribution % are regex-extracted from MSU's pages — if MSU rewords a page, fields may return null with a `parse_warnings` flag. The page body is always returned as fallback. For decision-grade numbers, follow the source URL.
9. **Tuition is time-sensitive.** Vetmed publishes one academic year behind controller — `effective_term` is surfaced verbatim. `estimate_program_cost` applies degree-level credit defaults when credits aren't supplied; defaults are documented in the `notes` array.
10. **Dining hours are snapshot data.** Refreshed daily at 09:00 UTC. If MSU changes hours mid-day, the next refresh picks it up. `status_now` is computed against the snapshot, not live.
11. **Unofficial.** Verify with the official MSU source. Read [SECURITY.md § "Out of scope: client-side circumvention"](SECURITY.md) for abuse classes this server explicitly does not defend against.

---

## Server-side routing

The MCP server returns an `InitializeResult.instructions` string on every `initialize` handshake. Spec-compliant clients (claude.ai, ChatGPT custom connector, Cursor, Windsurf, Zed) prepend this to the model's system context. It includes:

- **9 routing rules** — one per domain plus the citation meta-tool. Each maps question shapes to the right tool, plus disambiguation between overlapping domains (HR vs. policies; matcher vs. cost estimator; tuition vs. financial-aid policy).
- **Anti-hallucination rules** — use only tool data, quote verbatim, refuse outside-corpus questions, try alternative tools before falling back to general knowledge, never fabricate a URL on a `confidence: none` citation card.

Before this existed, ChatGPT's custom connector flow routed blind from tool descriptions alone. Adding server-side instructions fixed it without requiring users to inject their own system prompt.

Inspect the live string:

```bash
curl -s -X POST https://msstate-policies-mcp.mminsub90.workers.dev/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"inspect","version":"1.0"}}}' \
  | jq -r '.result.instructions'
```

---

## Privacy & data flow

- **Local install** (Claude Code / Desktop / Cursor / Windsurf / Zed via `npx`): truly local. MCP server runs on your machine. Outbound traffic only to `*.msstate.edu` (+ `msstatedining.mydininghub.com` for dining + `w.msstate.edu/hrm/online-files/` for HR form PDFs) to fetch the corpus. **No analytics, no telemetry, no third-party APIs.**
- **Hosted Worker** (claude.ai + ChatGPT connectors): query goes to Anthropic/OpenAI + the Cloudflare Worker. Worker reads its baked snapshot — never forwards your query elsewhere. Anonymous aggregate telemetry only: `(date, tool_name, country_bucket, ok)` per tool call, k-anonymity ≥ 5 enforced at query time. No IPs, no payloads, no user identifiers. Full policy in [`PRIVACY.md`](PRIVACY.md).
- **OpenAI API**: same as ChatGPT — query goes to OpenAI + Worker only.

If you opt in to semantic policy retrieval (`MSSTATE_POLICIES_RETRIEVAL=embed` or `=hybrid`), your query is sent to OpenAI for embedding. The default `bm25` mode does not require this. **Calendar, course, emergency, tuition, online, dining, HR, and citation retrieval are always BM25 / keyword at runtime — no third-party API calls.**

---

## Configuration

Most users set nothing. Local installs can tune:

| Variable | Default | Effect |
|---|---|---|
| `MSSTATE_POLICIES_RETRIEVAL` | `bm25` | Set to `embed` or `hybrid` for OpenAI embeddings on **policy** search |
| `OPENAI_API_KEY` | unset | Only needed if you change the retrieval mode above |
| `MSSTATE_POLICIES_CACHE` | unset | Set to `disk` to cache policy PDFs across restarts |

Self-hosters rebuilding the corpus additionally need `ANTHROPIC_API_KEY` for the build-time calendar-synonym generation step (Claude Haiku, ~$0.50 per full rebuild). **Never read at runtime** — mechanically enforced by the security checklist (SYN4).

---

## Quality

| Suite | What it tests | Pass rate |
|---|---|---|
| Policies | 50 hand-written questions, Claude Sonnet judge, k=5 | 86 / 88 composite |
| Calendar synonyms | 30 ground-truth queries (semantic-gap, BM25-favorable, smart-fallback) | +13.3pp lift on semantic-gap, 0pp regression elsewhere |
| Courses | 52 catalog-grounded questions across 3 buckets | 100% / 100% / 100% |
| Emergency | 25 questions | 24 / 25 |
| Tuition | 32 questions | 32 / 32 |
| **Online** (+ matcher + cost) | 57 questions | 57 / 57 |
| Dining | 15 questions | 15 / 15 |
| **Citation card** (v1.2.3) | 16 questions (per-domain routing / no-fabrication guarantee / disclaimer / hint override) | 16 / 16 |
| **Semester planner** (v1.2.5) | 12 questions (dept normalization / completed-course exclusion / focus_keyword / non-goal notes) | 12 / 12 |
| **HR module** (v1.2.6) | 15 questions (forms / benefits / structured fields / contacts / disclaimer / Banner non-goal) | 15 / 15 |
| Dates (manual) | 13 ISO-date assertions across spring break / Thanksgiving / Labor Day / finals / graduation | 13 / 13 |
| Adversarial (CI-gated) | 13 moat-defense cases across online / emergency / tuition / courses | 13 / 13 |

**Security score: 330 / 330** — `tools/security-checklist.sh` CI-gates at `>= 100`; current head must hit the documented target. See [`CLAUDE.md`](CLAUDE.md) § Security notes for the per-version history.

Run locally:

```bash
cd msstate-policies && npm run eval                          # policies (needs ANTHROPIC_API_KEY)
npm run eval:synonyms                                         # calendar synonyms
node ../scripts/run-eval.mjs --suite=courses
node ../scripts/run-eval.mjs --suite=emergency
node ../scripts/run-eval.mjs --suite=tuition
node ../scripts/run-eval.mjs --suite=online                   # includes matcher/cost cases
node ../scripts/run-eval.mjs --suite=dining
node ../scripts/run-eval.mjs --suite=citation                 # citation card
node ../scripts/run-eval.mjs --suite=semester                 # semester planner
node ../scripts/run-eval.mjs --suite=hr                       # HR module
node ../scripts/run-eval.mjs --suite=dates                    # dates (manual — live-scrapes)
node ../scripts/run-eval.mjs --suite=adversarial              # CI-gated moat defense
```

Full eval artifacts in [`msstate-policies/eval/`](msstate-policies/eval/).

---

## Troubleshooting

- **Empty answers / "no tool results"** — ask the LLM to call `health_check`. If counts are 0 or `last_index_error` is populated, MSU likely changed their site. File a GitHub issue.
- **ChatGPT picked the wrong tool** — was the connector added before v0.8.0? Some clients cache the tool list; refresh the connector or start a new chat.
- **Course not found** — `get_msu_course` returns `{found: false, suggestions: [...]}` with top 3 BM25 matches. Catalog scrape has ~95%+ parse success.
- **Connector won't connect** — URL must be exactly `https://msstate-policies-mcp.mminsub90.workers.dev/mcp` (note the `/mcp`).
- **Stale answers** — check `corpus_built_at`. Dining refreshes daily; everything else quarterly. For always-live policy text, use the local npm/plugin path.
- **Dining `status_now` mismatch** — computed against the snapshot, not live MSU. If hours changed after 09:00 UTC, the next refresh picks it up. Confirm at the venue before driving.
- **Matcher returned `state_authorization_flag: "unknown"`** — you didn't supply `state`, or the state-authorization page wasn't loaded. The matcher cross-references that page when present; absent it, every result is `"unknown"` rather than fabricating.
- **`plan_semester` returned 0 candidates** — either no `<dept>` courses satisfied prereqs from your `completed_courses`, or candidates exist but none combine to a total in the credit window. The `notes` field explains which.
- **`citation_card` returned `confidence: "none"` on a real MSU claim** — the keyword router missed it. Pass `domain_hints` (e.g., `["policies"]`) to force routing.
- **HR benefit returned `structured: null`** — the page exists but the regex-based extractor couldn't recover the field (MSU may have reworded the page). The page body is always returned as fallback. Read it directly or follow the source URL.

---

## Contributing & maintainers

- **Architecture, decision history, threat model, eval methodology** — [`docs/BUILD.md`](docs/BUILD.md)
- **Load-bearing rules** (corpus rule, stderr-only logging, security-score contract) — [`CLAUDE.md`](CLAUDE.md)
- **Security disclosure + out-of-scope abuse classes** — [`SECURITY.md`](SECURITY.md)
- **Privacy + telemetry** — [`PRIVACY.md`](PRIVACY.md)
- **Internal research/strategy notes** — [`.dev/README.md`](.dev/README.md) (de-emphasized via the leading-dot convention)

Issues and PRs welcome at <https://github.com/3uLLd0gs/msstate-mcp>.

---

## License

MIT. See [LICENSE](LICENSE).

---

*Unofficial. Not affiliated with, endorsed by, or sponsored by Mississippi State University. Always verify against the official MSU source before acting on any answer.*
