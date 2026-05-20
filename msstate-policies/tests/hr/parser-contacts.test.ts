import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseHrDirectory } from "../../src/hr/scraper.js";

describe("parseHrDirectory", () => {
  test("extracts at least 5 contacts from the live directory", () => {
    const html = readFileSync(resolve(__dirname, "fixtures", "about-browse-directory.html"), "utf8");
    const contacts = parseHrDirectory({ html });
    assert.ok(contacts.length >= 5, `expected >=5 contacts, got ${contacts.length}`);
    for (const c of contacts) {
      assert.ok(c.name.length > 0, "every contact should have a name");
      assert.ok(c.title.length > 0, "every contact should have a title");
    }
  });
  test("derives benefits_coordinator role keyword from title", () => {
    const html = `
      <div class="card">
        <h3 class="name">Jane Smith</h3>
        <div class="title">Benefits Coordinator</div>
        <a href="mailto:jane@msstate.edu">jane@msstate.edu</a>
      </div>`;
    const contacts = parseHrDirectory({ html });
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].email, "jane@msstate.edu");
    assert.ok(contacts[0].role_keywords.includes("benefits_coordinator"));
  });
  test("missing email returns null (does not crash)", () => {
    const html = `
      <div class="card">
        <h3 class="name">No Email Person</h3>
        <div class="title">Payroll Specialist</div>
      </div>`;
    const contacts = parseHrDirectory({ html });
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].email, null);
    assert.equal(contacts[0].phone, null);
    assert.ok(contacts[0].role_keywords.includes("payroll"));
  });
});
