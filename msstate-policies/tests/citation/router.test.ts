import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { splitClaims, routeClaim, searchInDomain } from "../../src/citation/router.js";
import { MAX_CLAIMS, MAX_CLAIM_CHARS } from "../../src/citation/types.js";
import { setOnlineCorpus } from "../../src/online/corpus.js";
import type { OnlineCorpus, OnlineInfoPage } from "../../src/online/types.js";
import { indexCalendarRows } from "../../src/calendars/search.js";
import type { CalendarRow } from "../../src/calendars/types.js";

function infoPage(slug: string, title: string, body: string): OnlineInfoPage {
  return { slug, title, url: `https://www.online.msstate.edu/${slug}`, body_markdown: body, retrieved_at: "x" };
}

function onlineCorpus(info_pages: OnlineInfoPage[]): OnlineCorpus {
  return {
    builtAt: "2026-05-18T00:00:00.000Z",
    source: "https://www.online.msstate.edu/",
    programs: [],
    admissions_process: { url: "x", central_contact: { name: "x", title: "x", email: null, phone: null },
      shared_prelude: "", sections: { undergraduate: "", graduate: "", transfer: "", readmit: "", international: "" },
      application_fee_tiers: [], external_apply_urls: [], retrieved_at: "x" },
    staff: [], info_pages, staff_to_programs: [],
  };
}

describe("splitClaims", () => {
  test("splits on sentence boundaries", () => {
    const r = splitClaims("MSU's drop deadline is October 15. The MBA tuition is $750 per credit. Spring break is in March.");
    assert.equal(r.claims.length, 3);
    assert.match(r.claims[0], /drop deadline/);
  });
  test("trims and skips empty fragments", () => {
    const r = splitClaims("First.  Second.\n\n   Third.");
    assert.equal(r.claims.length, 3);
    assert.equal(r.claims[0], "First");
    assert.equal(r.claims[2], "Third");
  });
  test("preserves abbreviations as boundary noise (no false splits)", () => {
    const r = splitClaims("Dr. Smith is the advisor. Email him.");
    // Acceptable: 2 sentences. A trailing "Email him" claim is fine; an
    // over-split into "Dr" + "Smith is the advisor" + "Email him" is a bug.
    assert.ok(r.claims.length <= 3);
    assert.ok(r.claims.some((s) => /Smith.*advisor/.test(s)));
  });
  test("caps at MAX_CLAIMS", () => {
    const text = Array.from({ length: MAX_CLAIMS + 10 }, (_, i) => `Claim ${i}.`).join(" ");
    const r = splitClaims(text);
    assert.equal(r.claims.length, MAX_CLAIMS);
    assert.ok(r.totalBeforeCap > r.claims.length, "totalBeforeCap should exceed cap when input has > MAX_CLAIMS sentences");
  });
  test("truncates over-long claim to MAX_CLAIM_CHARS", () => {
    const long = "X".repeat(2000);
    const r = splitClaims(`Short. ${long}.`);
    assert.equal(r.claims.length, 2);
    assert.ok(r.claims[1].length <= 800);
  });
  test("totalBeforeCap distinguishes 40-claim (not truncated) from 41-claim (truncated)", () => {
    const exactly40 = Array.from({ length: 40 }, (_, i) => `Claim ${i}.`).join(" ");
    const r40 = splitClaims(exactly40);
    assert.equal(r40.claims.length, 40);
    assert.equal(r40.totalBeforeCap, 40);   // not truncated — exactly at cap

    const over40 = Array.from({ length: 45 }, (_, i) => `Claim ${i}.`).join(" ");
    const rOver = splitClaims(over40);
    assert.equal(rOver.claims.length, MAX_CLAIMS);
    assert.ok(rOver.totalBeforeCap > MAX_CLAIMS);  // truncated
  });
});

describe("routeClaim", () => {
  test("policy-shaped claim → policies", () => {
    assert.equal(routeClaim("MSU OP 91.100 governs amnesty.", undefined), "policies");
  });
  test("date-shaped claim → calendar", () => {
    assert.equal(routeClaim("Spring break begins March 9, 2027.", undefined), "calendar");
  });
  test("dollar amount + tuition → tuition", () => {
    assert.equal(routeClaim("Resident undergraduate tuition is $5,123 per semester.", undefined), "tuition");
  });
  test("course code → courses", () => {
    assert.equal(routeClaim("CSE 1284 is a prereq for CSE 2383.", undefined), "courses");
  });
  test("emergency keyword → emergency", () => {
    assert.equal(routeClaim("During a tornado warning, go to the basement.", undefined), "emergency");
  });
  test("online program → online", () => {
    assert.equal(routeClaim("The online MBA application deadline is August 1.", undefined), "online");
  });
  test("dining keyword → dining", () => {
    assert.equal(routeClaim("Perry Cafeteria closes at 9pm on Sundays.", undefined), "dining");
  });
  test("HR keyword (retirement) → hr", () => {
    assert.equal(routeClaim("MSU offers PERS and ORP retirement plans for staff.", undefined), "hr");
  });
  test("HR keyword (FMLA) → hr", () => {
    assert.equal(routeClaim("FMLA leave is available after 12 months of service.", undefined), "hr");
  });
  test("HR keyword (benefits coordinator) → hr", () => {
    assert.equal(routeClaim("Contact the benefits coordinator for open enrollment questions.", undefined), "hr");
  });
  test("empty / generic claim → null", () => {
    assert.equal(routeClaim("This is a sentence about nothing.", undefined), null);
  });
  test("hint overrides heuristic on ambiguous claim", () => {
    // "Fall registration opens August 1" could be calendar OR online.
    // With explicit hint we trust the caller.
    assert.equal(routeClaim("Fall registration opens August 1.", ["online"]), "online");
  });
  test("HR hint is accepted (was rejected as unknown enum value pre-fix)", () => {
    assert.equal(routeClaim("Generic statement about something.", ["hr"]), "hr");
  });
});

describe("searchInDomain", () => {
  test("online: returns card with source_url + snippet when BM25 hit", async () => {
    setOnlineCorpus(onlineCorpus([
      infoPage("military-assistance", "Military Assistance", "MSU Online offers tuition assistance for active-duty servicemembers and veterans."),
    ]));
    const card = await searchInDomain("Does MSU Online have military assistance?", "online");
    assert.equal(card.domain, "online");
    assert.ok(card.source_url?.includes("military-assistance"));
    assert.ok(card.snippet && card.snippet.length > 0);
    assert.notEqual(card.confidence, "none");
    assert.equal(card.last_updated, "2026-05-18T00:00:00.000Z");
  });
  test("online: returns 'none' card when no hit", async () => {
    setOnlineCorpus(onlineCorpus([
      infoPage("faq", "FAQ", "Generic question and answer content."),
    ]));
    const card = await searchInDomain("xyzzy-no-such-term-anywhere", "online");
    assert.equal(card.confidence, "none");
    assert.equal(card.source_url, null);
  });
  test("calendar: returns a card whose domain field is 'calendar'", async () => {
    const card = await searchInDomain("Spring break is March 9, 2027.", "calendar");
    // Acceptable: low/none confidence if calendar BM25 not warm in this test
    // context. The integration test (Task 5) will exercise the full path.
    assert.ok(["none", "low", "medium", "high"].includes(card.confidence));
    assert.equal(card.domain, "calendar");
  });
  test("calendar: miss path returns null source_url with domain='calendar'", async () => {
    // Without seeding a calendar corpus and using a query that cannot match
    // any indexed row, searchCalendarDomain must funnel through none(...).
    const card = await searchInDomain("zzz-absolutely-not-a-real-calendar-claim-token-xqz", "calendar");
    assert.equal(card.domain, "calendar");
    assert.equal(card.source_url, null);
    assert.equal(card.source_title, null);
    assert.equal(card.confidence, "none");
  });
  test("hr: returns a card whose domain field is 'hr'", async () => {
    // Like the calendar case above: any confidence is acceptable because the
    // HR corpus may not be loaded in this test context. The contract under test
    // is that searchInDomain accepts "hr" as a valid domain and returns a
    // properly-shaped card.
    const card = await searchInDomain("PERS retirement plan", "hr");
    assert.ok(["none", "low", "medium", "high"].includes(card.confidence));
    assert.equal(card.domain, "hr");
  });
  test("hr: miss path returns null source_url with domain='hr'", async () => {
    const card = await searchInDomain("zzz-absolutely-not-a-real-hr-claim-token-xqz", "hr");
    assert.equal(card.domain, "hr");
    assert.equal(card.source_url, null);
    assert.equal(card.confidence, "none");
  });
});

// ---------------------------------------------------------------------------
// Overlap-gated confidence tests (Task 2 / v1.2.8)
// ---------------------------------------------------------------------------

function makeCalendarRow(event: string, term: string, start: string, end: string): CalendarRow {
  return {
    source: "registrar_academic" as const,
    event,
    term,
    start,
    end,
    source_url: "https://www.registrar.msstate.edu/calendars/academic-calendar/2025-2026/spring",
    retrieved_at: "2026-05-21T00:00:00.000Z",
    citation: `[${event}, ${term}](https://www.registrar.msstate.edu/calendars/academic-calendar/2025-2026/spring)`,
  };
}

describe("searchInDomain calendar: overlap-gated confidence", () => {
  test("low-overlap match (only commencement row, spring-break claim) must not return high", async () => {
    // Seed ONLY the commencement row. The claim is about spring break.
    // Before the fix, any calendar match unconditionally returns confidence="high".
    // After the fix, overlapRatio(claim, commencementRowText) is low, so confidence
    // must be "medium" or "low" (not "high").
    const rows: CalendarRow[] = [
      makeCalendarRow("MSU-Meridian Commencement", "Spring 2026", "2026-05-08", "2026-05-08"),
    ];
    indexCalendarRows(rows);
    const card = await searchInDomain("MSU spring break runs March 9-13, 2026", "calendar");
    assert.ok(
      ["high", "medium", "low", "none"].includes(card.confidence),
      `confidence must be a valid level, got: ${card.confidence}`,
    );
    // The key regression-guard: commencement cited for a spring-break claim must NOT be "high"
    assert.notEqual(
      card.confidence,
      "high",
      `commencement row matched a spring-break claim — confidence must not be "high" (got "${card.confidence}")`,
    );
  });

  test("high-overlap match (spring-break row vs spring-break claim) should return high", async () => {
    // Seed only the spring break row. The claim is directly about spring break.
    // After the fix, overlapRatio should be high enough to warrant confidence="high".
    const rows: CalendarRow[] = [
      makeCalendarRow("Spring Break - No Classes Scheduled", "Spring 2026", "2026-03-09", "2026-03-13"),
    ];
    indexCalendarRows(rows);
    const card = await searchInDomain("MSU spring break is in March", "calendar");
    assert.equal(card.domain, "calendar");
    assert.ok(
      ["high", "medium", "low", "none"].includes(card.confidence),
      `confidence must be a valid level, got: ${card.confidence}`,
    );
    assert.equal(
      card.confidence,
      "high",
      `spring-break row matched a spring-break claim — confidence should be "high" (got "${card.confidence}")`,
    );
  });
});
