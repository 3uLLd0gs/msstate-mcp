import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseHrPage } from "../../src/hr/scraper.js";

const fixturePath = (name: string) => resolve(__dirname, "fixtures", name);

describe("parseHrPage", () => {
  test("benefits/leave page parses with title and non-empty body", () => {
    const html = readFileSync(fixturePath("benefits-leave.html"), "utf8");
    const page = parseHrPage({ html, url: "https://www.hrm.msstate.edu/benefits/leave/" });
    assert.equal(page.scope, "benefits");
    assert.equal(page.slug, "benefits/leave");
    assert.match(page.title.toLowerCase(), /leave/);
    assert.ok(page.body_markdown.length > 200, "body should be at least 200 chars");
    assert.ok(!page.body_markdown.includes("<script"), "body should not contain raw script tags");
  });
  test("retirement page scope correctly assigned", () => {
    const html = readFileSync(fixturePath("retirement.html"), "utf8");
    const page = parseHrPage({ html, url: "https://www.hrm.msstate.edu/retirement/" });
    assert.equal(page.scope, "retirement");
    assert.equal(page.slug, "retirement");
  });
  test("emits page_body_truncated warning for tiny body", () => {
    const page = parseHrPage({ html: "<html><body><main>tiny</main></body></html>", url: "https://www.hrm.msstate.edu/test/" });
    assert.ok(page.parse_warnings.includes("page_body_truncated"));
  });
});
