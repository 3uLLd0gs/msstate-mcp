import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseProgramHtml } from "../../src/online/parser.js";

const here = dirname(fileURLToPath(import.meta.url));
function fixture(name: string): string {
  return readFileSync(join(here, "..", "fixtures", "online", name), "utf8");
}
const MBA_URL = "https://www.online.msstate.edu/mba";
const BSEE_URL = "https://www.online.msstate.edu/bsee";

describe("parseProgramHtml — MBA structured fields", () => {
  test("extracts program name verbatim", () => {
    const p = parseProgramHtml(fixture("program-mba.html"), "mba", "master", MBA_URL);
    assert.ok(p);
    assert.match(p.name, /business administration/i);
  });
  test("extracts at least one contact with an @msstate.edu or @business.msstate.edu email", () => {
    const p = parseProgramHtml(fixture("program-mba.html"), "mba", "master", MBA_URL);
    assert.ok(p);
    const withEmail = p.contacts.find((c) => c.email && /@(business\.)?msstate\.edu$/.test(c.email));
    assert.ok(withEmail, `no contact with @msstate.edu email; got ${JSON.stringify(p.contacts)}`);
  });
  test("extracts MBA application deadline mentioning August", () => {
    const p = parseProgramHtml(fixture("program-mba.html"), "mba", "master", MBA_URL);
    assert.ok(p);
    const fall = p.application_deadlines.find((d) => /august/i.test(d.date_text));
    assert.ok(fall, `no August deadline; got ${JSON.stringify(p.application_deadlines)}`);
  });
  test("tuition.per_credit_usd is positive", () => {
    const p = parseProgramHtml(fixture("program-mba.html"), "mba", "master", MBA_URL);
    assert.ok(p);
    assert.ok((p.tuition.per_credit_usd ?? 0) > 0, `expected positive; got ${p.tuition.per_credit_usd}`);
  });
  test("admission_requirements section is non-empty", () => {
    const p = parseProgramHtml(fixture("program-mba.html"), "mba", "master", MBA_URL);
    assert.ok(p);
    assert.ok(p.admission_requirements.length > 0);
  });
  test("raw_sections has at least 3 entries", () => {
    const p = parseProgramHtml(fixture("program-mba.html"), "mba", "master", MBA_URL);
    assert.ok(p);
    assert.ok(Object.keys(p.raw_sections).length >= 3);
  });
  test("emits no parse_warnings when fully parsed", () => {
    const p = parseProgramHtml(fixture("program-mba.html"), "mba", "master", MBA_URL);
    assert.ok(p);
    assert.deepEqual(p.parse_warnings, []);
  });
});

describe("parseProgramHtml — BSEE (bachelor)", () => {
  test("extracts contacts AND application deadlines", () => {
    const p = parseProgramHtml(fixture("program-bsee.html"), "bsee", "bachelor", BSEE_URL);
    assert.ok(p);
    assert.ok(p.contacts.length >= 1);
    assert.ok(p.application_deadlines.length >= 1);
  });
});

describe("parseProgramHtml — empty input fallback", () => {
  test("returns a record with parse_warnings when page is empty", () => {
    const p = parseProgramHtml(
      "<html><body><p>nothing useful</p></body></html>",
      "empty",
      "certificate",
      "https://www.online.msstate.edu/empty",
    );
    assert.ok(p);
    assert.ok(p.parse_warnings.includes("no_contacts_extracted"));
    assert.ok(p.parse_warnings.includes("no_deadlines_extracted"));
  });
});

describe("parseProgramHtml — bas-bot (advisingBlock + quickInner)", () => {
  const html = fixture("program-bas-bot.html");
  const result = parseProgramHtml(html, "bas-bot", "bachelor", "https://www.online.msstate.edu/bas-bot");

  test("returns a program (not null)", () => {
    assert.ok(result);
  });
  test("extracts at least one contact via advisingBlock fallback", () => {
    assert.ok(result.contacts.length >= 1, `contacts=${result.contacts.length}`);
    assert.ok(result.contacts[0].name.length > 0);
    assert.ok(result.contacts[0].email || result.contacts[0].phone);
  });
  test("extracts tuition via quickInner fallback", () => {
    assert.notEqual(result.tuition.per_credit_usd, null);
    assert.ok((result.tuition.per_credit_usd ?? 0) > 100);
  });
  test("extracts at least one deadline via quickInner fallback", () => {
    assert.ok(result.application_deadlines.length >= 1, `deadlines=${result.application_deadlines.length}`);
  });
  test("does NOT emit no_contacts_extracted", () => {
    assert.ok(!result.parse_warnings.includes("no_contacts_extracted"));
  });
});

describe("parseProgramHtml — phcse (advisingBlock contacts + cowbell tuition)", () => {
  const html = fixture("program-phcse.html");
  const result = parseProgramHtml(html, "phcse", "doctoral", "https://www.online.msstate.edu/phcse");

  test("returns a program", () => {
    assert.ok(result);
  });
  test("extracts at least one contact via advisingBlock fallback", () => {
    assert.ok(result.contacts.length >= 1);
  });
  test("does NOT emit no_contacts_extracted", () => {
    assert.ok(!result.parse_warnings.includes("no_contacts_extracted"));
  });
});

// v1.0.1: prioritized admissions heading match (avoid "Direct Admission" capture).
describe("parseProgramHtml — phchemeng (admissions heading priority)", () => {
  const html = fixture("program-phchemeng.html");
  const result = parseProgramHtml(html, "phchemeng", "doctoral", "https://www.online.msstate.edu/phchemeng");

  test("admission_requirements does NOT start with degree-plan coursework text", () => {
    const ar = (result.admission_requirements ?? "").trim();
    assert.ok(ar.length > 0, "admission_requirements is empty");
    assert.ok(
      !/^CHE\s+XXXX\s+Graduate-level coursework/i.test(ar),
      `admission_requirements wrongly resolves to degree-plan text: ${JSON.stringify(ar.slice(0, 80))}`,
    );
  });
});

// v1.0.1: short_description sourcing — prefer index, fall back to col-md-8 paragraph.
describe("parseProgramHtml — short_description sourcing", () => {
  test("uses index short_description when supplied (highest priority)", () => {
    const html = fixture("program-mba.html");
    const result = parseProgramHtml(
      html,
      "mba",
      "master",
      "https://www.online.msstate.edu/mba",
      "Index-curated MBA marketing blurb.",
    );
    assert.equal(result.short_description, "Index-curated MBA marketing blurb.");
  });
  test("falls back to col-md-8 paragraph when index description is missing", () => {
    const html = fixture("program-mba.html");
    const result = parseProgramHtml(html, "mba", "master", "https://www.online.msstate.edu/mba");
    assert.ok(result.short_description.length >= 20, `short_description: ${JSON.stringify(result.short_description)}`);
  });
});

// v1.2.8 (defect #4): plausibility gate on BAS-style strong#deadline text
describe("parseProgramHtml deadline plausibility (defect #4)", () => {
  test("rejects deadline date_text that doesn't look like a date", () => {
    const html = `
      <html><body><main>
        <h1>Master of Conservation Education</h1>
        <div class="quickInner">
          <p>Next Application Deadline: <strong id="deadline">WFA 87</strong></p>
        </div>
        <div class="tuitioncowbell"><table><tr><td>Tuition per credit hour</td><td>$606.00</td></tr></table></div>
      </main></body></html>
    `;
    const result = parseProgramHtml(
      html,
      "conservationed",
      "master",
      "https://www.online.msstate.edu/conservationed",
    );
    for (const d of result.application_deadlines) {
      assert.notEqual(d.date_text, "WFA 87", "implausible date_text 'WFA 87' must be filtered out");
    }
    assert.ok(
      result.parse_warnings.includes("deadline_implausible") ||
        result.parse_warnings.includes("no_deadlines_extracted"),
      `expected deadline_implausible or no_deadlines_extracted, got: ${JSON.stringify(result.parse_warnings)}`,
    );
  });

  test("accepts plausible deadline date_text", () => {
    const html = `
      <html><body><main>
        <h1>Master of Conservation Education</h1>
        <div class="quickInner">
          <p>Fall Semester: <strong id="deadline">August 1</strong></p>
        </div>
        <div class="tuitioncowbell"><table><tr><td>Tuition per credit hour</td><td>$606.00</td></tr></table></div>
      </main></body></html>
    `;
    const result = parseProgramHtml(
      html,
      "conservationed",
      "master",
      "https://www.online.msstate.edu/conservationed",
    );
    assert.ok(result.application_deadlines.length > 0, "plausible date_text must be retained");
    assert.equal(result.application_deadlines[0].date_text, "August 1");
  });

  test("rejects implausible date_text in Start Term/Deadline table (defect #4 extension)", () => {
    // Live regression: the conservationed page has a Start Term/Deadline
    // table whose Summer row's Deadline cell reads "WFA 87". The plausible
    // rows (Fall/Spring/Summer with real dates) must survive; the WFA row
    // must be dropped and a deadline_implausible warning emitted.
    const html = `
      <html><body><main>
        <h1>Master of Conservation Education</h1>
        <table>
          <thead><tr><th>Start Term</th><th>Deadline</th></tr></thead>
          <tbody>
            <tr><td>Summer</td><td>WFA 87</td></tr>
            <tr><td>Fall</td><td>August 1</td></tr>
            <tr><td>Spring</td><td>December 1</td></tr>
          </tbody>
        </table>
      </main></body></html>
    `;
    const result = parseProgramHtml(
      html,
      "conservationed",
      "master",
      "https://www.online.msstate.edu/conservationed",
    );
    for (const d of result.application_deadlines) {
      assert.notEqual(d.date_text, "WFA 87", "table row with implausible date must be dropped");
    }
    const plausibleTexts = result.application_deadlines.map((d) => d.date_text);
    assert.ok(plausibleTexts.includes("August 1"), `expected "August 1" preserved, got ${JSON.stringify(plausibleTexts)}`);
    assert.ok(plausibleTexts.includes("December 1"), `expected "December 1" preserved, got ${JSON.stringify(plausibleTexts)}`);
    assert.ok(
      result.parse_warnings.includes("deadline_implausible"),
      `expected deadline_implausible warning, got: ${JSON.stringify(result.parse_warnings)}`,
    );
  });
});
