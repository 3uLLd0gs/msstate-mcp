import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { get_msu_hr_benefit } from "../../src/tools/get_msu_hr_benefit.js";
import { setHrCorpus } from "../../src/hr/corpus.js";
import { HR_DISCLAIMER } from "../../src/hr/types.js";
import type { HrCorpus, HrPage } from "../../src/hr/types.js";

function page(slug: string, title: string, body: string): HrPage {
  return { slug, scope: "benefits", title, url: `https://www.hrm.msstate.edu/${slug}`, body_markdown: body, retrieved_at: "x", parse_warnings: [] };
}

function corpus(extra: Partial<HrCorpus> = {}): HrCorpus {
  return {
    builtAt: "2026-05-20T00:00:00.000Z",
    source: "https://www.hrm.msstate.edu",
    pages: [
      page("benefits/leave", "Leave", "Annual and sick leave."),
      page("benefits/insurance", "Insurance", "Health insurance options."),
      page("benefits/holidays", "Holidays", "Paid holidays list."),
      page("retirement", "Retirement", "PERS and ORP plans."),
    ],
    forms: [], contacts: [],
    benefit_structured: {
      leave: { accruals: [{ employee_type: "12-month staff", sick_hours_per_month: 8, annual_hours_per_month: 10, notes: "" }], fmla_eligibility_months: 12, paid_holiday_count_annual: 14, parse_warnings: [], accruals_canonical_source_url: null },
      retirement: { plans: [{ name: "PERS", mandatory: true, employer_contribution_pct: 17.4, employee_contribution_pct: 9, eligibility_note: "" }], supplemental_options: [], parse_warnings: [] },
      holidays_ref: "university_holidays",
    },
    parse_warnings_summary: { page_body_truncated: 0, form_format_unrecognized: 0, contact_email_missing: 0, contact_phone_missing: 0, leave_accrual_rate_not_found: 0, retirement_match_not_found: 0, structured_extractor_skipped: 0 },
    ...extra,
  };
}

async function call(args: unknown) {
  const res = await get_msu_hr_benefit.handler(args);
  return JSON.parse((res.content[0] as { text: string }).text);
}

describe("get_msu_hr_benefit", () => {
  test("returns page + structured for leave", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "leave" });
    assert.equal(r.disclaimer, HR_DISCLAIMER);
    assert.equal(r.category, "leave");
    assert.equal(r.page.title, "Leave");
    assert.equal(r.structured.fmla_eligibility_months, 12);
    assert.equal(r.structured.accruals[0].sick_hours_per_month, 8);
  });
  test("returns page + structured for retirement", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "retirement" });
    assert.equal(r.structured.plans[0].name, "PERS");
    assert.equal(r.structured.plans[0].employer_contribution_pct, 17.4);
  });
  test("returns holidays_ref pointer for employee_holidays", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "employee_holidays" });
    assert.equal(r.structured.holidays_ref, "university_holidays");
  });
  test("returns page-level only for non-structured category (insurance)", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "insurance" });
    assert.equal(r.page.title, "Insurance");
    assert.equal(r.structured, null);
  });
  test("notes array always populated with non-goal disclaimers", async () => {
    setHrCorpus(corpus());
    const r = await call({ category: "leave" });
    assert.ok(Array.isArray(r.notes));
    assert.ok(r.notes.some((n: string) => /Banner/i.test(n) || /balance/i.test(n)));
  });
  test("rejects unknown category via zod", async () => {
    await assert.rejects(() => call({ category: "vacation" }));
  });
});
