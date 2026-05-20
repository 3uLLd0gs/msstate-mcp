import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { list_msu_hr_contacts } from "../../src/tools/list_msu_hr_contacts.js";
import { setHrCorpus } from "../../src/hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../../src/hr/types.js";
import type { HrCorpus, HrContact } from "../../src/hr/types.js";

const C = (name: string, title: string, email: string | null, role_keywords: string[]): HrContact => ({
  name, title, email, phone: "662-325-9999", office: "Garner Hall", role_keywords, retrieved_at: "x",
});

function corpus(contacts: HrContact[]): HrCorpus {
  return {
    builtAt: "2026-05-20T00:00:00.000Z",
    source: "https://www.hrm.msstate.edu",
    pages: [], forms: [], contacts,
    benefit_structured: { leave: null, retirement: null, holidays_ref: "university_holidays" },
    parse_warnings_summary: { page_body_truncated: 0, form_format_unrecognized: 0, contact_email_missing: 0, contact_phone_missing: 0, leave_accrual_rate_not_found: 0, retirement_match_not_found: 0, structured_extractor_skipped: 0 },
  };
}

async function call(args: unknown) {
  const res = await list_msu_hr_contacts.handler(args);
  return JSON.parse((res.content[0] as { text: string }).text);
}

describe("list_msu_hr_contacts", () => {
  test("resolves by role keyword with disclaimer", async () => {
    setHrCorpus(corpus([
      C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"]),
      C("John Doe", "Payroll Specialist", "john@msstate.edu", ["payroll"]),
    ]));
    const r = await call({ query_or_role: "benefits_coordinator" });
    assert.equal(r.disclaimer, HR_DISCLAIMER);
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "Jane Smith");
  });
  test("resolves by name substring", async () => {
    setHrCorpus(corpus([C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"])]));
    const r = await call({ query_or_role: "smith" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].email, "jane@msstate.edu");
  });
  test("returns did_you_mean on miss", async () => {
    setHrCorpus(corpus([C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"])]));
    const r = await call({ query_or_role: "Janne" });
    assert.equal(r.matches.length, 0);
    assert.ok(r.did_you_mean.length >= 1);
  });
  test("returns all contacts (paginated) when no query", async () => {
    setHrCorpus(corpus([C("Jane Smith", "Benefits Coordinator", "jane@msstate.edu", ["benefits_coordinator"])]));
    const r = await call({});
    assert.ok(r.matches.length >= 1);
  });
  test("rejects oversized query via zod", async () => {
    await assert.rejects(() => call({ query_or_role: "x".repeat(MAX_QUERY_CHARS + 1) }));
  });
});
