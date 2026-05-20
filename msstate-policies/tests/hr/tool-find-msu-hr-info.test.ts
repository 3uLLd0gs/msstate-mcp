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
