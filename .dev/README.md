# `.dev/` — internal building & planning docs

Working directory for the maintainer's spec/plan artifacts. Visible in the repo (so they're versioned and reviewable) but visually de-emphasized via the leading-dot convention, in the same family as `.agents/`, `.claude/`, `.github/`.

## What lives here

- **`.dev/research/`** — exploratory analysis and tool-ideation runs, named `YYYY-MM-DD-<topic>.md`. Captures the "why" behind a feature push before any code is written.
- **`.dev/strategy/`** — multi-perspective evaluations and strategy decks, named `YYYY-MM-DD-<topic>.md`. Used to align on direction before brainstorming concrete features.
- **Implementation plans** — currently saved by `superpowers:writing-plans` to `docs/superpowers/plans/YYYY-MM-DD-<feature-name>.md` (skill default). Plans for the v1.2.3–v1.2.5 features (citation card, program matcher, semester planner) live there. Moving plans to `.dev/plans/` to match the research/strategy convention is a future cleanup; it requires either overriding the skill's default save path or relocating after-the-fact.

After a project ships, the research / strategy / plan files in here can be deleted — the implementation history lives in `git log`. Keeping them around is optional, useful only when the "why" is non-obvious from commit messages.

## What does NOT live here

These docs stay at their current paths and are NOT moved into `.dev/`:

- **`README.md`** — user-facing entry point.
- **`CLAUDE.md`** — load-bearing rules every Claude session must read (corpus rule, security-score contract, stderr-only logging).
- **`SECURITY.md`** — vulnerability-disclosure policy, in-scope vs out-of-scope statement.
- **`docs/BUILD.md`** — architecture, decision history, threat model, eval methodology, deferred-work backlog.
- **`msstate-policies/README.md`** — npm-published package README.

## Future Claude sessions

The user's auto-memory captures this layout as a feedback rule, so `superpowers:brainstorming` and `superpowers:writing-plans` should land their artifacts here automatically rather than in `docs/superpowers/`.
