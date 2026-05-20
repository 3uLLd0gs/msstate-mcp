# `.dev/` — internal building & planning docs

Working directory for the maintainer's spec/plan artifacts. Visible in the repo (so they're versioned and reviewable) but visually de-emphasized via the leading-dot convention, in the same family as `.agents/`, `.claude/`, `.github/`.

## What lives here

- **`.dev/research/`** — exploratory analysis and tool-ideation runs, named `YYYY-MM-DD-<topic>.md`. Captures the "why" behind a feature push before any code is written.
- **`.dev/strategy/`** — multi-perspective evaluations and strategy decks, named `YYYY-MM-DD-<topic>.md`. Used to align on direction before brainstorming concrete features.

**Implementation plans + specs from `superpowers:writing-plans` / `superpowers:brainstorming`** historically landed at `docs/superpowers/plans/` and `docs/superpowers/specs/`. Those directories are now empty: per the cleanup convention below, the v1.2.3–v1.2.6 plans + specs (citation card, program matcher, semester planner, HR module) were removed after their features shipped. Future plans should still land at the skill default and follow the same cleanup pattern. Implementation history lives in `git log` and `docs/BUILD.md` release notes.

**Cleanup convention:** after a project ships, the research / strategy / plan / spec files for that project can be deleted — the implementation history lives in `git log`. Keeping them around is optional, useful only when the "why" is non-obvious from commit messages.

## What does NOT live here

These docs stay at their current paths and are NOT moved into `.dev/`:

- **`README.md`** — user-facing entry point.
- **`CLAUDE.md`** — load-bearing rules every Claude session must read (corpus rule, security-score contract, stderr-only logging).
- **`SECURITY.md`** — vulnerability-disclosure policy, in-scope vs out-of-scope statement.
- **`docs/BUILD.md`** — architecture, decision history, threat model, eval methodology, deferred-work backlog.
- **`msstate-policies/README.md`** — npm-published package README.

## Future Claude sessions

The user's auto-memory captures this layout as a feedback rule, so `superpowers:brainstorming` and `superpowers:writing-plans` should land their artifacts here automatically rather than in `docs/superpowers/`.
