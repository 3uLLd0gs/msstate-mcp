import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { extractRetirementStructured } from "../../src/hr/benefits.js";

describe("extractRetirementStructured", () => {
  test("extracts PERS plan when present", () => {
    const html = "<html><body>The PERS plan requires an employee contribution of 9% with a mandatory employer match of 17.4%.</body></html>";
    const s = extractRetirementStructured(html);
    const pers = s.plans.find((p) => p.name === "PERS");
    assert.ok(pers);
    assert.equal(pers!.mandatory, true);
    assert.equal(pers!.employer_contribution_pct, 17.4);
    assert.equal(pers!.employee_contribution_pct, 9);
  });
  test("emits retirement_match_not_found when no percentages present", () => {
    const html = "<html><body>PERS and ORP are the two retirement options.</body></html>";
    const s = extractRetirementStructured(html);
    assert.ok(s.parse_warnings.includes("retirement_match_not_found"));
  });
});
