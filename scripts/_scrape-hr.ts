#!/usr/bin/env tsx
/**
 * HR scrape subprocess. Invoked by scripts/build-worker-corpus.mjs.
 * Emits one JSON object on stdout (the HrCorpus). Logs go to stderr.
 *
 * Mirrors scripts/_scrape-online.ts pattern: stdout-only JSON output,
 * stderr-only logging, defensive console.log redirect at the top.
 *
 * IMPORTANT: Do NOT call process.exit() after process.stdout.write() —
 * exit() terminates before stdout is flushed. Let the process exit
 * naturally after the async function resolves (same pattern as
 * _scrape-online.ts which uses .catch() without explicit exit).
 */

console.log = (...args: unknown[]) => process.stderr.write(args.join(" ") + "\n");

import { scrapeHr } from "../msstate-policies/src/hr/scraper.js";

async function main(): Promise<void> {
  process.stderr.write("[scrape-hr] starting sequential scrape of hrm.msstate.edu...\n");
  const corpus = await scrapeHr();
  process.stderr.write(
    `[scrape-hr]   ${corpus.pages.length} pages, ${corpus.forms.length} forms, ${corpus.contacts.length} contacts\n`,
  );
  process.stderr.write(
    `[scrape-hr]   leave=${corpus.benefit_structured.leave !== null}, retirement=${corpus.benefit_structured.retirement !== null}\n`,
  );
  process.stdout.write(JSON.stringify(corpus));
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`refusing to ship a poisoned HR corpus: ${msg}\n`);
  process.exit(2);
});
