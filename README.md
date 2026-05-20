# msstate-mcp

**Ask any LLM about Mississippi State University. Get answers grounded in MSU's own pages — every claim traceable to a `msstate.edu` URL.**

> ⚠️ **Unofficial.** Not affiliated with, endorsed by, or sponsored by Mississippi State University. Always verify against the official MSU source before acting on any answer — see [Always double-check](#always-double-check).

**33 MCP tools across 8 MSU content domains, plus a trust-surface meta-tool.** Current version: **v1.2.6** (2026-05-20). Works with Claude, ChatGPT, Cursor, Claude Desktop, Windsurf, Zed, the OpenAI API, and the Claude Code plugin marketplace. The hosted Cloudflare Worker ships routing instructions over MCP — the model picks the right tool without per-session prompting.

| Domain | Coverage | Source |
|---|---|---|
| **Operating Policies** | 217 current OPs (PDFs + landing pages) | `policies.msstate.edu/current` |
| **Academic dates & deadlines** | 914 rows × 6 calendars | `registrar` / `hrm` / `grad` / `sfa` / `housing` |
| **Course catalog + semester planner** | 3,737 undergrad + grad courses, prereq DAG, bundle generator | `catalog.msstate.edu` |
| **Emergency guidance** | 12 guidelines + 6 refuge-area sets + 12 contacts | `emergency.msstate.edu` |
| **Tuition & fees** | 74 rate rows × 5 campuses + 23 fees + 14 FAQs | `controller.msstate.edu` + `vetmed.msstate.edu` |
| **Online programs + matcher** | 114 programs + admissions + 23 staff + 5 support pages + profile-fit + cost rollup | `online.msstate.edu` |
| **Dining** | 24 venues + per-day hours + live open-now status | `dining.msstate.edu` → `msstatedining.mydininghub.com` |
| **HR / employees** | ~16 HR pages + ~138 forms + ~28 contacts + structured leave/retirement | `hrm.msstate.edu` |
| **Citation card (meta)** | Splits answer text → routes each claim → returns receipts across all 8 corpora | all of the above |

---

## What you can ask

**Students**
- *"What do I need to take before CSE 4733?"* → walks the prereq chain
- *"What should I take next semester in CSE? I've already done CSE 1284 and MA 1713."* → returns 2-3 candidate bundles
- *"How much is in-state undergrad tuition at Starkville for Fall 2026 with 15 credit hours?"* → structured rate + breakdown
- *"What are the staff holidays for the rest of 2026?"* → registrar + HR calendars
- *"Is Perry open right now?"* → live `status_now` in America/Chicago

**Prospects (online + admissions)**
- *"Which online program fits me? I have an accounting background, want to move into data, budget $25k, 2 years."* → ranked shortlist with fit reasons, advisor names, application deadlines
- *"How much does the online MBA cost for 30 credit hours?"* → per-credit × credits + fees breakdown
- *"Does MSU online operate in my state?"* → cross-referenced against the state-authorization page
- *"What's the application deadline for the online MS in Cybersecurity?"* → per-program deadline + advisor contact

**Faculty / staff**
- *"What programs is Lily Hudson responsible for?"* → reverse lookup over the online staff directory
- *"What's the grade-appeal process?"* → OP citation with verbatim text
- *"What's the policy on amnesty?"* → OP 91.100 by direct cite

**Anyone, on safety**
- *"Severe weather refuge for McCool Hall?"* → building-aware refuge area + 911 reminder on every code path
- *"What's the number for MSU PD?"* → 662-325-2121, with structured contact metadata

**HR / employees**
- *"What insurance options does MSU offer employees?"* → insurance page content + structured plan highlights
- *"Where do I find the FMLA leave form?"* → form catalog lookup with URL and format
- *"Who handles benefits coordination in HR?"* → contact directory with role-keyword resolver
- *"What retirement plans are available to MSU staff?"* → structured plan list (PERS/ORP) + contribution notes

**The trust surface (`citation_card`) works on any of these answers** — pass the model's reply back through `citation_card(text)` and get one card per claim with `source_url`, `last_updated`, `confidence`, and `reason`. Claims it can't trace to an MSU page get `confidence: "none"` with `null` URL — never a fabricated citation.

The model is told to **refuse** when no MSU source covers the question (*"What's the weather?"*, *"Football scores?"*) instead of guessing from training data.

---

## How it works

```
       you ask                                                MSU's site
          ↓                                                       ↑
   ┌──────────────┐    tool call    ┌─────────────────┐    HTTP    │
   │ Claude /     │ ──────────────► │   msstate-mcp   │ ───────────┘
   │ ChatGPT /    │                 │ (Worker or npm) │
   │ Cursor / …   │ ◄────────────── │                 │
   └──────────────┘   tool result   └─────────────────┘
                     {data + URL}      pre-baked corpus
                                       OR live scrape
```

1. **Your question goes to your LLM client** (Claude, ChatGPT, Cursor, Claude Desktop, etc.).
2. **The MCP server hands the client a routing playbook** during the `initialize` handshake. 8 rules map question shapes → the right tool. ChatGPT used to guess blind from tool descriptions; the playbook fixed that.
3. **The matched tool returns structured MSU data** — verbatim text, dates, course records, hours — plus the canonical `msstate.edu` URL it came from.
4. **The model answers grounded in that data**, with the URL surfaced in its reply so you can click through to MSU directly.
5. **Optional:** the model (or you) calls `citation_card(answer_text)` to attach receipts — one card per claim with `source_url`, `last_updated`, `confidence`. Unverifiable claims are flagged `confidence: "none"`.

**Two deployment surfaces, one bundle:**

- **Hosted Cloudflare Worker** (`https://msstate-policies-mcp.mminsub90.workers.dev/mcp`) — what claude.ai and ChatGPT custom connectors talk to. Reads a baked snapshot of all 7 domains, refreshed daily (dining) or quarterly (everything else).
- **Local stdio** (npm / Claude Code plugin) — runs on your machine via `npx`. Policies are live-scraped on demand; the other six domains read the same baked snapshot the Worker uses.

The corpus rule is load-bearing: **every fact the server returns must trace back to an HTTP fetch of an MSU-authoritative URL** — `policies.msstate.edu`, the six calendar pages, `catalog.msstate.edu`, `emergency.msstate.edu`, the tuition pages on `controller.msstate.edu` + `vetmed.msstate.edu`, `online.msstate.edu`, or `msstatedining.mydininghub.com` (the Compass Group platform that `dining.msstate.edu` officially 200-redirects to). No training data, no third-party mirrors, no web search. See [`CLAUDE.md`](CLAUDE.md) for the full rule.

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

Fastest path. Works in the browser and Claude iOS/Android. Requires a paid Claude plan.

1. Sign in at <https://claude.ai>
2. **Settings → Connectors → Add custom connector**
3. **Name:** `MSU` &nbsp; **URL:** `https://msstate-policies-mcp.mminsub90.workers.dev/mcp`
4. Save. You should see **33 tools** appear.
5. New chat, enable the connector, ask a question.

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

To override or extend the server's routing rules, pass your own `instructions=...` — the OpenAI Responses API concatenates yours with the server's. Runnable sample at [`examples/openai_api_sample.py`](examples/openai_api_sample.py).

### Free claude.ai

Free claude.ai can't add MCP connectors. Use a curated **starter zip** of 22 high-traffic policy PDFs + a system-prompt template. Policies only (calendars + courses + tuition + dining change too often for a static drop).

1. Download `msstate-policies-starter.zip` from the [latest release](https://github.com/3uLLd0gs/msstate-mcp/releases/latest)
2. Sign in at <https://claude.ai>, create a **Project**
3. Unzip and drag the PDFs + `SYSTEM_PROMPT.txt` into the Project's knowledge area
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
| `get_msu_course` | One course's full record — title, hours, prereqs (structured + `prereq_summary` one-liner + `parse_warnings` diagnostic array), cross-listings, source URL |
| `get_msu_course_graph` | Walk the prereq DAG forward (`prereqs`) or reverse (`unlocks`). Depth 1–10, cycle detection, partial results when truncated |
| `plan_semester` | **v1.2.5.** Department + completed courses → up to 3 candidate course bundles within a credit-hour window. Prereq-validated (conservative AND on mixed/null logic; non_course gates like "instructor permission" exclude the course). Explicit non-goals surfaced in every response: no live sections, no degree-audit, no admission prediction. |
| **Emergency (4)** | |
| `get_msu_emergency_guideline` | Slug / alias / free-text fuzzy lookup. Body verbatim + 911 reminder + quick contacts. *Every response leads with the 911 reminder on every code path.* |
| `list_msu_emergency_types` | Enumerate the 12 published emergency-guideline types |
| `find_msu_severe_weather_refuge` | Severe-weather refuge area by building name. Returns interior-room fallback guidance when the building isn't on the list |
| `get_msu_emergency_contacts` | 911 / MSU PD / Counseling / off-campus contacts. Filter by `all` \| `emergency` \| `campus` \| `off_campus` |
| **Tuition (4)** | |
| `get_msu_tuition_rate` | Structured rate lookup by campus + level + residency + (optional) term + credit_hours. Line-item breakdown, `effective_term` verbatim, mandatory "rates subject to change" disclaimer. Routing: vetmed = DVM-only; mgccc = undergrad-only. |
| `get_msu_enrollment_fees` | Per-college / per-program / per-course fees with substring filter (e.g. "engineering", "honors", "business administration") |
| `find_msu_tuition_faq` | BM25 search across MSU's 14-question tuition FAQ. Top-k Q&A pairs verbatim with anchor URLs |
| `list_msu_tuition_campuses` | Enumerate the 5 published tuition campuses with `levels_offered` + `rate_basis` + source URL |
| **Online (7)** | |
| `list_online_programs` | Browse/filter MSU's 114 online programs by degree level and subject keyword |
| `get_online_program` | One program's full record (contacts, deadlines, tuition, accreditation, forms) by slug or fuzzy name |
| `get_online_admissions_process` | Admissions process sectioned by student type (UG / Grad / Transfer / Readmit / International) + central front-desk contact + application-fee tiers |
| `find_online_info` | BM25 search over 5 support pages (state authorization, military assistance, orientation, FAQ, financial matters) + central staff directory |
| `list_programs_by_staff` | Reverse lookup: given an email or staff name, return their full MSU Online program portfolio with per-program role labels |
| `match_online_program` | **v1.2.4.** Profile (career_goal, level, budget, time, state) → ranked top-5 with fit_score (0–100), fit_reasons, application_deadline_next, primary contact, estimated total cost, state_authorization_flag. Deterministic scoring; does NOT predict admission probability. |
| `estimate_program_cost` | **v1.2.4.** Slug + credits (optional, defaults per degree level: master/cert 30, bachelor 120, doctoral 60) → per_credit × credits + per-credit instructional fee + optional application fee, with `notes` surfacing every default applied. MSU Online tuition is largely flat-rate. |
| **Dining (2)** | |
| `list_msu_dining_locations` | Browse/filter dining venues; open-now filter; substring match. Returns 24 venues with today's hours. |
| `get_msu_dining_hours` | Full per-venue hours (all 7 days) + `status_now` (open / closed / unknown) computed in America/Chicago. Slug or fuzzy name. |
| **HR (4, v1.2.6)** | |
| `find_msu_hr_info` | BM25 search across HR pages (benefits, retirement, onboarding, forms, about). Returns top-k page snippets with source URLs and the HR disclaimer. |
| `find_msu_hr_form` | Search the ~138-form catalog by keyword (e.g., "W-4", "FMLA", "1095"). Returns form name, category, URL, and format (PDF/workflow/external). |
| `get_msu_hr_benefit` | Hybrid page + structured data for a benefit category (insurance, leave, retirement, EAP, employee_holidays, etc.). Structured blocks for leave accruals, retirement plan names + contribution percentages, and holidays pointer. |
| `list_msu_hr_contacts` | Directory lookup over ~28 HR contacts with role-keyword filtering and did_you_mean suggestions for no-match queries. |
| **Citation card (1 — meta-tool)** | |
| `citation_card` | **v1.2.3.** Given any answer `text`, splits it into sentence-level claims, routes each claim to one of the 7 corpora via keyword heuristics (overridable via `domain_hints`), delegates to the matching per-corpus search helper, returns one card per claim — `{claim, domain, source_url, source_title, last_updated, snippet, confidence, reason}`. `confidence='none'` cards carry null URL — **never a fabricated citation**. |
| **Diagnostic (1)** | |
| `health_check` | Per-source counts, last-build timestamp, last errors |

---

## Sample responses

### Program matcher (v1.2.4)

*"I'm an accountant looking to move into data analytics. Master's level, $30k budget, 2 years. What MSU Online programs fit?"*

> **Top 3 matches** (out of 49 online masters):
>
> **1. Master of Applied Data Science** (`msdata`) — fit_score 95.
> Matches career_goal tokens (2/3); within budget; level fits 24mo time budget.
> Estimated total: ~$13,950 (default 30 credits × $465/cr).
> Next deadline: Fall — August 1. Contact: Dr. Joel Brown (joel.brown@msstate.edu).
> [Source](https://www.online.msstate.edu/program/msdata)
>
> **2. Master of Business Administration** (`mba`) — fit_score 78.
> Matches career_goal tokens (1/3); within budget; level fits time budget.
>
> **3. M.S. in Information Systems** (`ms-mis`) — fit_score 75. …
>
> *State authorization not checked (no `state` supplied). Estimates assume the 30-credit default; programs may publish exact required credits on their page. Online disclaimer: contact info, application deadlines, tuition, and program details can change between releases — verify against the source URL.*

### Semester planner (v1.2.5)

*"I'm a CSE student who's done CSE 1284, CSE 1213, MA 1713, and ENGL 1113. Plan my next 12-credit semester."*

> **3 candidate bundles** (catalog-only; verify section availability separately):
>
> | Bundle | Total | Courses |
> |---|---|---|
> | **Core load** | 12 cr | CSE 2383, CSE 2813, CSE 2114, ENGL 1173 |
> | **Balanced load** | 12 cr | CSE 2383, MA 1723, HI 1063, COMM 1003 |
> | **Stretch load** | 12 cr | CSE 2383, CSE 2813, MA 1723, PSY 1013 |
>
> *Plan does NOT check live section / seat availability — `catalog.msstate.edu` does not publish term sections. Plan does NOT verify degree requirement coverage. Plan does NOT predict admission to restricted courses.* Treat as a starting point for advising.

### Citation card (v1.2.3)

Given the answer: *"MSU OP 91.100 governs amnesty. Spring break begins March 9, 2027. The online MBA application deadline is August 1."*

> **3 cards:**
> - *"MSU OP 91.100 governs amnesty"* — domain: `policies`, confidence: `high`, source: <https://www.policies.msstate.edu/policy/91100> (effective 2024-08-15)
> - *"Spring break begins March 9, 2027"* — domain: `calendar`, confidence: `high`, source: registrar academic calendar (snapshot 2026-05-13)
> - *"The online MBA application deadline is August 1"* — domain: `online`, confidence: `medium`, source: <https://www.online.msstate.edu/program/mba>

### Tuition

*"How much is in-state undergrad tuition at Starkville for Fall 2026 with 15 credit hours?"*

> Starkville Campus, in-state (resident) undergraduate, Fall 2026 / Spring 2027, full-time (12–16 hours):
>
> **$5,497.50 per semester.** Breakdown:
> - Tuition & Required Fees: $5,422.50
> - Capital Improvement Fee: $50.00
> - Student Activities Fee: $25.00
>
> *Rates are subject to change without notice. Always verify the current rate at <https://www.controller.msstate.edu/accountservices/tuition> before paying.*

### Course chain

*"What do I need to take before CSE 4733?"*

> CSE 4733 (Operating Systems I) requires (with a C or better):
>
> - CSE 3183 — Systems Programming
> - CSE 3724 — Computer Organization, **or** ECE 3714 — Digital Devices and Logic Design
>
> Walking back one more hop, CSE 3183 itself requires CSE 1384 (Intermediate Computer Programming).
>
> **Source:** [CSE 4733](https://catalog.msstate.edu/search/?P=CSE%204733) (catalog scraped 2026-05-13).

### Emergency

*"What do I do if there's a tornado warning on campus?"*

> *If this is a life-threatening emergency, call 911 now (or MSU PD at 662-325-2121).*
>
> Per MSU's published severe-weather guideline:
>
> - Go to the nearest Severe Weather Refuge Area immediately when you hear MaroonAlert or a tornado siren.
> - If you can't reach a designated refuge, move to the lowest interior room with no windows.
> - Stay away from windows; protect your head and neck.
>
> **Source:** [Severe Weather / Tornado](https://www.emergency.msstate.edu/guidelines/severe-weather-tornado/) (snapshot built 2026-05-13).

---

## Always double-check

This server is built to **reduce** wrong answers — verbatim quoting, citation URLs in every response, refusal when no MSU source matches, and the optional `citation_card` trust surface. It cannot **eliminate** wrong answers. Always click the citation before acting on:

- **Anything money-shaped** — tuition, fees, payment deadlines, financial aid.
- **Anything time-shaped** — registration windows, exam dates, application deadlines, dining hours during commencement / breaks / summer.
- **Anything safety-shaped** — emergency procedures, refuge locations. **Life-threatening situations: call 911 (or MSU PD at 662-325-2121) — not this server.**
- **Anything compliance-shaped** — academic policies, Title IX, FERPA, Greek-life conduct rules.

**Why you still need to verify:**

- **Corpus snapshots can be stale.** The Worker's non-dining corpus rebuilds quarterly (next: 2026-08-01); the dining block rebuilds daily. MSU can update a page between rebuilds. Every response includes a `corpus_built_at` timestamp — if it's old and the topic moves fast (tuition rates, deadlines), distrust it.
- **LLMs can mis-quote even from correct data.** Tool responses include verbatim source text; the model occasionally paraphrases anyway. The citation URL gives you ground truth. `citation_card` is the structural check.
- **MSU can change a page.** A typo, a re-organization, a policy revision — the scraper might capture mid-flight state. Build-time guards reject obviously broken corpus snapshots, but subtler drift can slip through.
- **This project is unofficial.** Final authority is whatever `msstate.edu` says today, not what the snapshot said yesterday.

If you find a wrong answer, file an issue with the transcript at <https://github.com/3uLLd0gs/msstate-mcp/issues>.

---

## What this WON'T do (limitations)

**0. Substitute for emergency services.** This server returns MSU's *published* emergency guidance verbatim. It is not real-time alerts, not a dispatcher, not triage, not counseling. **If you are in a life-threatening emergency, stop reading and call 911 (or MSU PD at 662-325-2121).** Every emergency-tool response leads with that reminder.

**1. Snapshots, not live data.** The hosted Worker reads a pre-built corpus, rebuilt daily for dining and quarterly for everything else. Responses include a `corpus_built_at` field so the model can flag staleness. For *always-live* (fetch-on-request) policy text, use a local install — the npm/plugin path live-scrapes `policies.msstate.edu`.

**2. No coverage of:**

- Real-time enrollment / billing / registration / financial-aid award status (that's MSU's Banner system; out of scope).
- Specific course offerings (which semester, which professor, seats available). `plan_semester` is explicitly catalog-only — it does NOT check section availability or degree-requirement coverage.
- Archived catalog editions (current undergrad + grad only).
- Anything outside the 7 listed domains' canonical pages.

**3. No predictions.** `match_online_program` ranks fit; it does NOT predict admission probability. `plan_semester` returns candidate course bundles; it does NOT predict whether you'll get into a restricted course. The model is told to refuse predictions if asked.

**4. LLM behavior is the model's responsibility.** The tools return grounded data with citations. The server provides routing + anti-hallucination instructions via MCP, but final enforcement lives in the model. If you see a paraphrased policy or a fabricated citation, that's a model failure, not a corpus failure — report it. `citation_card` exists specifically so you can verify the model's output structurally.

**5. The hosted Worker is unauthenticated.** Anyone on the internet can call it. There's no rate limit beyond Cloudflare's free-tier defaults, no per-user logging. If your use case needs auth, run a local install.

**6. Course prereqs: lossless codes, best-effort logic.** The prereq parser captures every course code verbatim (`required_courses` is authoritative) and the full prose (`raw_prose` is authoritative). The `logic` field (and/or/mixed) and `min_grade` field are best-effort — the LLM is told to fall back to `raw_prose` when the structured field looks ambiguous. `plan_semester` treats `mixed`/null as conservative AND; non-course gates (e.g., "instructor permission") exclude the course from candidates.

**7. Tuition rates are time-sensitive.** Rates are baked at corpus-rebuild time. Vetmed publishes one academic year behind controller — `effective_term` is surfaced verbatim on every response so the model can flag staleness. `estimate_program_cost` applies degree-level credit defaults when the user doesn't supply a number; defaults are documented in the `notes` array per response.

**8. Dining hours are a snapshot too.** Refreshed daily at 09:00 UTC, but if MSU changes a venue's hours mid-day (special event, weather closure), the corpus won't reflect it until the next refresh. The `status_now` field is computed against the snapshot, not live.

**9. Unofficial.** Always verify with the official MSU source before acting. Read [SECURITY.md § "Out of scope: client-side circumvention"](SECURITY.md) for the abuse classes this server explicitly does not defend against.

---

## Server-side routing

The MCP server returns an `InitializeResult.instructions` string on every `initialize` handshake. Spec-compliant clients (claude.ai, ChatGPT custom connector, Cursor, Windsurf, Zed) prepend this to the model's system context. It includes:

- **8 routing rules** — one per domain plus the citation meta-tool. Each maps question shapes (e.g. "when is…", "how much is…", "what's the prereq for…", "which online program fits me", "where did you get that?") to the right tool, plus disambiguation between overlapping domains (online-program admissions vs. general policies; tuition tools vs. financial-aid policy; matcher vs. cost estimator).
- **Anti-hallucination rules** — use only tool data, quote verbatim, refuse outside-corpus questions, try alternative tools before falling back to general knowledge, and never fabricate a URL on a `confidence: none` citation card.

Before this existed, ChatGPT's custom connector flow routed blind from tool descriptions alone — it would sometimes pick a policy tool for a date question and then fall back to training data when the wrong tool returned nothing useful. Adding server-side instructions fixed it without requiring users to inject their own system prompt.

Inspect the live string with:

```bash
curl -s -X POST https://msstate-policies-mcp.mminsub90.workers.dev/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"inspect","version":"1.0"}}}' \
  | jq -r '.result.instructions'
```

---

## Privacy & data flow

- **Local install** (Claude Code / Desktop / Cursor / Windsurf / Zed via `npx`): truly local. The MCP server runs on your machine. Outbound traffic only to `*.msstate.edu` (and `msstatedining.mydininghub.com` for dining) to fetch the corpus. No analytics, no telemetry, no third-party APIs.
- **Hosted Worker** (claude.ai + ChatGPT connectors): your query goes to Anthropic/OpenAI and to the Cloudflare Worker. The Worker reads its baked snapshot — never forwards your query elsewhere. Anonymous aggregate telemetry only: `(date, tool_name, country_bucket, ok)` per tool call, k-anonymity ≥ 5 enforced at query time. No IPs, no payloads, no user identifiers. Full policy in [`PRIVACY.md`](PRIVACY.md).
- **OpenAI API**: same as ChatGPT — query goes to OpenAI + Worker only.

If you opt in to semantic policy retrieval (`MSSTATE_POLICIES_RETRIEVAL=embed` or `=hybrid`), your query is sent to OpenAI for embedding. The default `bm25` mode does not require this. **Calendar, course, emergency, tuition, online, dining, and citation retrieval are always BM25 / keyword at runtime — no third-party API calls.**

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
| Courses | 52 catalog-grounded questions across 3 buckets (course_explain / prereq_chain / unlocks) | 100% / 100% / 100% |
| Emergency | 25 questions (guideline / alias / refuge / contacts / refusal) | 24 / 25 |
| Tuition | 32 questions (rate lookup / not-found routing / fees / FAQ / adversarial) | 32 / 32 |
| **Online** (+ matcher + cost) | 57 questions (program lookup / list / admissions / info / staff / matcher / cost / adversarial) | 57 / 57 |
| Dining | 15 questions (slug / name_query / list / open-status / adversarial) | 15 / 15 |
| **Citation card (v1.2.3)** | 16 questions (per-domain routing / no-fabrication guarantee / claim-truncation / disclaimer / hint override / empty-input rejection) | 16 / 16 |
| **Semester planner (v1.2.5)** | 12 questions (dept normalization / completed-course exclusion / focus_keyword / level filter / invalid-dept rejection / no-bundle path / non-goal notes) | 12 / 12 |
| Dates (manual) | 13 ISO-date assertions across spring break / Thanksgiving / Labor Day / finals / classes-begin / graduation | 13 / 13 |
| Adversarial (CI-gated) | 13 moat-defense cases across online / emergency / tuition / courses | 13 / 13 |

| **HR module (v1.2.6)** | 15 questions (form lookup / benefit page / structured leave + retirement / contact resolver / disclaimer / adversarial) | 14 / 15 |

**Security score: 330 / 330** — `tools/security-checklist.sh` gates on `>= 100` in CI; current head must be at the documented target. See [`CLAUDE.md`](CLAUDE.md) § Security notes for the per-version history (192 → 220 → 230 → 235 → 245 → 257 → 269 → 284 → 292 → 300 → 310 → 315 → 330).

Run locally:

```bash
cd msstate-policies && npm run eval                          # policies (needs ANTHROPIC_API_KEY)
npm run eval:synonyms                                         # calendar synonyms
node ../scripts/run-eval.mjs --suite=courses                  # courses
node ../scripts/run-eval.mjs --suite=emergency                # emergency
node ../scripts/run-eval.mjs --suite=tuition                  # tuition
node ../scripts/run-eval.mjs --suite=online                   # online (includes matcher/cost cases)
node ../scripts/run-eval.mjs --suite=dining                   # dining
node ../scripts/run-eval.mjs --suite=citation                 # citation card
node ../scripts/run-eval.mjs --suite=semester                 # semester planner
node ../scripts/run-eval.mjs --suite=hr                       # HR module
node ../scripts/run-eval.mjs --suite=dates                    # dates (manual — live-scrapes calendars)
node ../scripts/run-eval.mjs --suite=adversarial              # adversarial moat defense (CI-gated)
```

Full eval artifacts in [`msstate-policies/eval/`](msstate-policies/eval/).

---

## Troubleshooting

- **Empty answers / "no policies found"** — ask the LLM to call `health_check`. If counts are 0 or `last_index_error` is populated, MSU likely changed their site. File a GitHub issue.
- **ChatGPT picked the wrong tool** — was the connector added before v0.8.0? Some clients cache the tool list; refresh the connector or start a new chat to pick up the server's routing instructions.
- **Course not found** — `get_msu_course` returns `{found: false, suggestions: [...]}` with the top 3 BM25 matches. The catalog scrape has ~95%+ parse success — a small minority of pages don't yield structured records.
- **Connector won't connect** — URL must be exactly `https://msstate-policies-mcp.mminsub90.workers.dev/mcp` (note the `/mcp`). Hit the bare URL in a browser; you should see a JSON info page.
- **Stale answers** — check `corpus_built_at` in the response. Dining refreshes daily; everything else refreshes quarterly. For always-live policy text, use the local npm/plugin path.
- **Dining shows "closed" when a place is open (or vice versa)** — `status_now` is computed against the snapshot, not live MSU. If MSU updated hours after 09:00 UTC, the next daily refresh will pick it up. Always confirm at the venue or on dining.msstate.edu before driving there.
- **Matcher returned `state_authorization_flag: "unknown"`** — you didn't supply `state`, or the state-authorization info page wasn't loaded. The matcher cross-references the page only when present; absent it, every result is `"unknown"` rather than fabricating.
- **`plan_semester` returned 0 candidates** — either the candidate pool was empty (no `<dept>` courses satisfied prereqs from your `completed_courses`), or candidates existed but none combined to a total in the credit window. The `notes` field explains which.
- **`citation_card` returned `confidence: "none"` on a claim you thought MSU publishes** — the keyword router missed it. Pass an explicit `domain_hints` array (e.g., `["policies"]`) to force routing.

---

## Contributing & maintainers

- **Architecture, decision history, threat model, eval methodology** — [`docs/BUILD.md`](docs/BUILD.md)
- **Load-bearing rules for contributors** (corpus rule, stderr-only logging, security-score contract) — [`CLAUDE.md`](CLAUDE.md)
- **Security disclosure + out-of-scope abuse classes** — [`SECURITY.md`](SECURITY.md)
- **Privacy + telemetry** — [`PRIVACY.md`](PRIVACY.md)
- **In-progress design specs and plans** — `.dev/` and `docs/superpowers/plans/` (versioned, visually de-emphasized via the leading-dot convention). See [`.dev/README.md`](.dev/README.md).

Issues and PRs welcome at <https://github.com/3uLLd0gs/msstate-mcp>.

---

## License

MIT. See [LICENSE](LICENSE).

---

*Unofficial. Not affiliated with, endorsed by, or sponsored by Mississippi State University. Always verify against the official MSU source before acting on any answer.*
