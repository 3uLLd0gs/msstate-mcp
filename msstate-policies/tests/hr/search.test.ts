import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  indexHrPages,
  bm25SearchHrPages,
  filterHrForms,
  resolveHrContact,
} from "../../src/hr/search.js";
import type { HrPage, HrForm, HrContact, HrScope } from "../../src/hr/types.js";

function page(slug: string, scope: HrScope, title: string, body: string): HrPage {
  return { slug, scope, title, url: `https://www.hrm.msstate.edu/${slug}`, body_markdown: body, retrieved_at: "x", parse_warnings: [] };
}

const PAGES: HrPage[] = [
  page("benefits/insurance", "benefits", "Insurance", "Health insurance options including dental and vision. Open enrollment runs each fall."),
  page("benefits/leave", "benefits", "Leave", "Annual and sick leave accrual rates by employee type. FMLA available after 12 months."),
  page("retirement", "retirement", "Retirement", "PERS and ORP are the two primary plans. Supplemental 403b also available."),
  page("manager-resources", "manager_resources", "Manager Resources", "Performance management, EEO, hiring procedures."),
];

describe("bm25SearchHrPages", () => {
  test("returns relevant page for keyword query", () => {
    indexHrPages(PAGES);
    const hits = bm25SearchHrPages("FMLA", 3, "all");
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].row.slug, "benefits/leave");
  });
  test("scope filter restricts results", () => {
    indexHrPages(PAGES);
    const hits = bm25SearchHrPages("PERS", 3, "benefits");
    assert.equal(hits.length, 0);
  });
  test("returns empty array for unmatched query", () => {
    indexHrPages(PAGES);
    const hits = bm25SearchHrPages("xyzzy-nothing-matches", 3, "all");
    assert.equal(hits.length, 0);
  });
});

const FORMS: HrForm[] = [
  { name: "W-4 Form", category: "employment", url: "https://w.msstate.edu/hrm/online-files/w4.pdf", format: "pdf", retrieved_at: "x" },
  { name: "FMLA Application", category: "benefits", url: "https://www.hrm.msstate.edu/forms/fmla", format: "workflow", retrieved_at: "x" },
  { name: "Position Refill Request", category: "compensation", url: "https://www.hrm.msstate.edu/forms/refill", format: "workflow", retrieved_at: "x" },
];

describe("filterHrForms", () => {
  test("filters by category", () => {
    const r = filterHrForms(FORMS, { category: "benefits" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "FMLA Application");
  });
  test("filters by query substring", () => {
    const r = filterHrForms(FORMS, { query: "fmla" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "FMLA Application");
  });
  test("filters by both query and category", () => {
    const r = filterHrForms(FORMS, { query: "form", category: "employment" });
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "W-4 Form");
  });
  test("respects limit", () => {
    const r = filterHrForms(FORMS, { limit: 2 });
    assert.equal(r.matches.length, 2);
    assert.equal(r.total, 3);
  });
});

const CONTACTS: HrContact[] = [
  { name: "Jane Smith", title: "Benefits Coordinator", email: "jane@msstate.edu", phone: "662-325-1111", office: "Garner 150", role_keywords: ["benefits_coordinator"], retrieved_at: "x" },
  { name: "John Doe", title: "Payroll Specialist", email: "john@msstate.edu", phone: null, office: "Garner 152", role_keywords: ["payroll"], retrieved_at: "x" },
  { name: "Alice Lee", title: "Talent Acquisition Manager", email: "alice@msstate.edu", phone: "662-325-2222", office: "Garner 154", role_keywords: ["talent_acquisition"], retrieved_at: "x" },
];

describe("resolveHrContact", () => {
  test("resolves by exact role keyword", () => {
    const r = resolveHrContact(CONTACTS, "benefits_coordinator");
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].name, "Jane Smith");
  });
  test("resolves by name substring (case-insensitive)", () => {
    const r = resolveHrContact(CONTACTS, "jane");
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].email, "jane@msstate.edu");
  });
  test("returns did_you_mean for no match", () => {
    const r = resolveHrContact(CONTACTS, "Janne");
    assert.equal(r.matches.length, 0);
    assert.ok(r.did_you_mean.length >= 1);
    assert.ok(r.did_you_mean.includes("Jane Smith"));
  });
});
