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
