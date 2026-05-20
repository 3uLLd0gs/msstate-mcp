import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractLeaveStructured } from "../../src/hr/benefits.js";

describe("extractLeaveStructured", () => {
  test("extracts FMLA eligibility from synthetic html", () => {
    const html = "<html><body>FMLA eligible after 12 months of service.</body></html>";
    const s = extractLeaveStructured(html);
    assert.equal(s.fmla_eligibility_months, 12);
  });
  test("emits leave_accrual_rate_not_found when no rates present", () => {
    const html = "<html><body>Leave policies are governed by state law.</body></html>";
    const s = extractLeaveStructured(html);
    assert.ok(s.parse_warnings.includes("leave_accrual_rate_not_found"));
    assert.equal(s.accruals.length, 0);
  });
  test("extracts paid holiday count when published", () => {
    const html = "<html><body>MSU observes 14 paid holidays per year.</body></html>";
    const s = extractLeaveStructured(html);
    assert.equal(s.paid_holiday_count_annual, 14);
  });
  test("extracts an accrual row when 'X hours per month sick' appears", () => {
    const html = "<html><body>12-month staff: 8 hours per month sick, 10 hours per month annual leave.</body></html>";
    const s = extractLeaveStructured(html);
    assert.ok(s.accruals.length >= 1);
    assert.equal(s.accruals[0].sick_hours_per_month, 8);
    assert.equal(s.accruals[0].annual_hours_per_month, 10);
  });
});
