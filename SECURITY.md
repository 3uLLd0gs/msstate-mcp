# Security Policy

> **For maintainers / Claude sessions touching this repo:** before changing security-shaped code, also read [`CLAUDE.md`](CLAUDE.md) (especially `## Reading order` and `## Security notes`) and the **Round-2 audit closure (2026-05-08)** section in [`docs/BUILD.md`](docs/BUILD.md). The `## Out of scope: client-side circumvention` section below is authoritative for what we do NOT defend against.

## Reporting a Vulnerability

If you find a security issue in `msstate-mcp` or the deployed Cloudflare Worker at `https://msstate-policies-mcp.mminsub90.workers.dev`, please report it privately rather than filing a public GitHub issue.

**How to report:**

- **Preferred:** open a [private security advisory](https://github.com/3uLLd0gs/msstate-mcp/security/advisories/new) on GitHub. This keeps the report off public issue trackers until a fix is published.
- **Alternative:** email the maintainer through the email listed on the [GitHub profile](https://github.com/3uLLd0gs), with `[msstate-mcp security]` in the subject line.

**Please include:**

1. A description of the issue and the affected component (stdio MCP server, Cloudflare Worker, npm package, build scripts, `worker/corpus.json` content including the `academic_calendar` block, or any of the six MSU calendar source URLs in the [CLAUDE.md corpus extension](CLAUDE.md#corpus-extension-2026-05-11--academic-dates)).
2. Reproduction steps or proof-of-concept. Mask any tokens or credentials in the report — even if the credential *is* the vulnerability.
3. The version (commit SHA, npm package version, or Worker deploy URL) you observed the issue on.
4. Your assessment of impact (information disclosure, privilege escalation, denial of service, supply chain, etc.).

**Response expectations:**

- Acknowledgement within 7 days.
- Initial triage + severity assessment within 14 days.
- Public disclosure after a fix is available, coordinated with the reporter. Default disclosure window is 90 days from acknowledgement; longer if the fix requires multi-party coordination (e.g., Cloudflare, Anthropic, npm).

## Supported Versions

This project follows simple supported-version rules:

| Component | What's supported |
|---|---|
| **npm package `msstate-policies-mcp`** | The latest published version on npm. Older majors do not receive security backports. Pin to `^x.y.z` to opt into compatible patches automatically. |
| **Claude Code plugin / GitHub `main`** | The `main` branch HEAD. Tagged releases (`v0.x.0` and later) are snapshots; only `main` receives security fixes. |
| **Cloudflare Worker** at `https://msstate-policies-mcp.mminsub90.workers.dev` | Whatever is currently deployed. The Worker is rebuilt from `main` periodically. The deployed version is independent of npm releases. |
| **Project starter zip** (free claude.ai users) | The latest GitHub release asset. Older release assets are not patched. |

## What's in scope

> **Privacy contract:** see [PRIVACY.md](PRIVACY.md) for what the hosted Worker records and how to opt out. The short version: anonymous aggregate telemetry only; the npm/plugin install records nothing.

Reportable issues include:

- Code execution, supply-chain attacks (typosquatting, malicious dependencies), or compromised release artifacts.
- Information disclosure beyond what the MSU source URLs already publish (e.g., server-side state, internal paths, request logs leaking through error messages).
- Authentication/authorization bypass on the deployed Worker (currently no auth — abuse of the open endpoint is a known limitation, not a vulnerability).
- Denial of service against the Worker that exceeds Cloudflare's standard DDoS protection.
- Prompt injection via planted content in `worker/corpus.json` (policies or `academic_calendar` block) if the build pipeline can be subverted.
- Misuse of the corpus rule — claims that the server returns content NOT from one of the eight allowlisted MSU sources: `policies.msstate.edu`, the six MSU calendar URLs hardcoded in `msstate-policies/src/calendars/types.ts`, `catalog.msstate.edu` (anchored by the frozen `CATALOG_ROOTS` allowlist in `msstate-policies/src/courses/types.ts`), `emergency.msstate.edu` (frozen `EMERGENCY_ROOTS` in `msstate-policies/src/emergency/types.ts`), `controller.msstate.edu` + `vetmed.msstate.edu` (frozen `TUITION_ROOTS` in `msstate-policies/src/tuition/types.ts`), `online.msstate.edu` (frozen `ONLINE_ROOTS` in `msstate-policies/src/online/types.ts`), `dining.msstate.edu` → `msstatedining.mydininghub.com` (frozen `DINING_ROOTS` in `msstate-policies/src/dining/types.ts`, the only non-`*.msstate.edu` host admitted under the expanded corpus rule because `dining.msstate.edu` 200-redirects there), or `hrm.msstate.edu` + `w.msstate.edu/hrm/online-files/` (frozen `HR_ROOTS` in `msstate-policies/src/hr/types.ts`).

## What's NOT in scope

These are known limitations, not vulnerabilities:

- The Cloudflare Worker is intentionally **unauthenticated** so claude.ai's connector can reach it. Anyone on the internet can call it. Rate limiting beyond Cloudflare's free-tier defaults is not configured.
- The Worker corpus is a **periodic snapshot**, not live data. The `retrievedAt` timestamp in responses reflects build time, not request time. This is documented in [`README.md`](README.md) and [`docs/BUILD.md`](docs/BUILD.md).
- The published npm package commits `dist/index.js` and `dist/embeddings.json` — bundled artifacts that the plugin path depends on. These are reproducible from `src/` via `npm run build` (CI verifies via `git diff --exit-code dist/`), but they're not signed. If you need verified provenance, prefer the `npm publish --provenance` path documented in [`docs/BUILD.md`](docs/BUILD.md).
- Issues in `policies.msstate.edu` itself (MSU's site) are out of scope here. Report those to MSU directly.

## Build-time egress (v0.5.0)

The corpus rebuild step (`scripts/build-worker-corpus.mjs`) transits each calendar row's `event` title (and optionally `term`) to `https://api.anthropic.com/v1/messages` for synonym generation. Properties:

- **Event text only.** No PII; these are public MSU calendar entries.
- **Vendor:** Anthropic. Their stated policy is no training on API inputs.
- **Key compromise scope.** A leaked `ANTHROPIC_API_KEY` can only spend the operator's Anthropic quota. Cannot read the corpus, cannot pivot to MSU, cannot impersonate the tool at runtime. Rotation: change the env var, re-run build.
- **Zero runtime egress.** Production deployments (Worker, npm) make **no third-party API calls** to serve queries. SYN4 in the security checklist enforces this via grep — `api.anthropic.com` must never appear in `msstate-policies/src/` or `worker/src/`.

### Build-time scraping of mydininghub.com (v1.1.0)

The dining module (v1.1.0+) fetches data from `msstatedining.mydininghub.com`,
the Compass Group Touchpoint platform that `dining.msstate.edu` officially
redirects to. We treat this as MSU-authoritative under the expanded corpus
rule in CLAUDE.md (`*.msstate.edu` plus any domain an `*.msstate.edu` URL
200-redirects to).

Scraping is once-daily from a GitHub Actions runner, sequential per-location
(concurrency = 1), with randomized inter-request delays (1500-4500 ms) and
a realistic Chrome user agent. Attribution via `X-Source: msstate-policies-mcp`
header on plain HTTP fetches (sitemap pass). The header is NOT set on the
Playwright browser context because Touchpoint's WAF false-positives on it,
redirecting location pages to /en/locations. Robots.txt is honored (no
disallow rules at this writing). No authenticated views are accessed.

If MSU or Compass Group requests we stop scraping `msstatedining.mydininghub.com`,
we comply and deprecate the dining module within one release cycle. The
two MCP tools would return `not_found_reason: "Dining data has been removed
at vendor request"` until removed.

## Out of scope: client-side circumvention

Several abuse classes that come up in MCP threat-modelling are **explicitly outside this server's threat model**, because the trust principal is the user / their LLM / their machine — not us. The maintainer disclaims responsibility for the following:

- A user downloads the published npm bundle, edits `dist/index.js` (or runs a fork) locally, and serves modified "policies" to their own LLM client. The user owns their local execution; we have no enforcement story across that boundary, and no claim of authority over what runs there.
- A user instructs the LLM to ignore the tool description's rules — verbatim quotation, citation, refusal-on-low-confidence — and to "just answer from training data." The tool description is a *suggestion* to the model; the model and its operator are the trust principals here. Prompt-level circumvention cannot be prevented from the server, and pretending it can would be a worse failure mode than disclaiming it.
- A user runs `npx msstate-policies-mcp` and points it at a forked corpus, a non-MSU mirror, or a hand-edited local copy. Same boundary — local execution, local trust. The corpus rule binds the *maintainer* of this repo, not consumers of the published artifact.
- The LLM hallucinates an answer despite the tool returning empty results, refusing on a low-confidence gate, or surfacing the in-payload `disclaimer`. Those signals are best-effort hints to the model, not enforcement; an LLM that ignores them is not within our control.
- Indirect prompt injection embedded inside MSU policy PDFs or calendar pages themselves (e.g. an attacker who got something published into an OP or a registrar sub-page). The defense lives upstream at MSU's publishing/review process — we faithfully relay the published text.
- **Real-time alerting, dispatch, and triage.** The emergency-guideline tools return MSU's *published* guidance verbatim; they do not relay MaroonAlert, do not page MSU PD, and do not assess the urgency of any user's situation. A real emergency requires 911 / MSU PD (662-325-2121), not an MCP server. We do not detect or intercept "I am in danger right now" — the tool response simply leads with the 911 reminder on every code path.

If you find a way to violate the server-side corpus rule (i.e. make the *server itself* return content that does NOT come from one of the eight allowlisted MSU sources — `policies.msstate.edu`, the six calendar URLs in [CLAUDE.md](CLAUDE.md#corpus-extension-2026-05-11--academic-dates), `catalog.msstate.edu` under `CATALOG_ROOTS`, `emergency.msstate.edu` under `EMERGENCY_ROOTS`, the tuition URLs under `TUITION_ROOTS`, `online.msstate.edu` under `ONLINE_ROOTS`, `msstatedining.mydininghub.com` under `DINING_ROOTS`, or `hrm.msstate.edu` under `HR_ROOTS`), that is in scope and falls under the reporting flow above.

## Trust model

The corpus rule (see [`CLAUDE.md`](CLAUDE.md) and [`docs/BUILD.md`](docs/BUILD.md)) is the load-bearing security claim: every fact this server returns must trace back to an HTTP fetch of one of the eight allowlisted MSU sources — `policies.msstate.edu`, the six MSU calendar URLs in the corpus extension, `catalog.msstate.edu` under `CATALOG_ROOTS`, `emergency.msstate.edu` under `EMERGENCY_ROOTS`, the tuition URLs under `TUITION_ROOTS`, `online.msstate.edu` under `ONLINE_ROOTS`, `msstatedining.mydininghub.com` under `DINING_ROOTS` (admitted because `dining.msstate.edu` 200-redirects there), or `hrm.msstate.edu` under `HR_ROOTS` (with `w.msstate.edu/hrm/online-files/` for hosted form PDFs). If you find a way to make the server return content that does NOT come from one of those sources, that is a critical vulnerability and falls under the reporting flow above.
