import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseHrFormsIndex } from "../../src/hr/scraper.js";

describe("parseHrFormsIndex", () => {
  test("extracts at least 50 forms across multiple categories from the live index", () => {
    const html = readFileSync(resolve(__dirname, "fixtures", "forms-index.html"), "utf8");
    const forms = parseHrFormsIndex({ html, baseUrl: "https://www.hrm.msstate.edu/forms/" });
    assert.ok(forms.length >= 50, `expected >=50 forms, got ${forms.length}`);
    const categories = new Set(forms.map((f) => f.category));
    assert.ok(categories.size >= 3, `expected >=3 distinct categories, got ${[...categories].join(",")}`);
  });
  test("PDF URLs are tagged format='pdf' (synthetic)", () => {
    // The live forms index routes all forms through internal /forms/<slug> pages
    // rather than direct PDF URLs (as of 2026-05-20). Test PDF detection via
    // synthetic HTML to ensure the format classifier still works.
    const html = `
      <h2>Benefits</h2>
      <ul>
        <li><a href="https://w.msstate.edu/hrm/online-files/w4.pdf">W-4 Form</a></li>
        <li><a href="https://www.hrm.msstate.edu/benefits/insurance/">Insurance overview</a></li>
      </ul>`;
    const forms = parseHrFormsIndex({ html, baseUrl: "https://www.hrm.msstate.edu/forms/" });
    const pdfs = forms.filter((f) => f.format === "pdf");
    assert.ok(pdfs.length >= 1, "expected at least one form tagged as pdf");
    for (const p of pdfs) assert.match(p.url, /\.pdf/i);
  });
  test("external-vendor URLs (non-msstate hosts) are tagged format='external_vendor'", () => {
    const html = `
      <h2>Benefits</h2>
      <ul>
        <li><a href="https://www.caremark.com/info">CVS Caremark Drug Lookup</a></li>
        <li><a href="https://www.hrm.msstate.edu/benefits/insurance/">Insurance overview</a></li>
        <li><a href="https://w.msstate.edu/hrm/online-files/w4.pdf">W-4 Form</a></li>
      </ul>`;
    const forms = parseHrFormsIndex({ html, baseUrl: "https://www.hrm.msstate.edu/forms/" });
    const cvs = forms.find((f) => f.name.includes("CVS"));
    const ins = forms.find((f) => f.name.includes("Insurance"));
    const w4 = forms.find((f) => f.name.includes("W-4"));
    assert.equal(cvs?.format, "external_vendor");
    assert.equal(ins?.format, "workflow");
    assert.equal(w4?.format, "pdf");
  });
});
