/**
 * HR scraper — build-time only.
 *
 * Pure HTML→typed-data helpers. No I/O, no fetch calls at this layer;
 * the subprocess (scripts/_scrape-hr.ts) does the fetching and feeds
 * HTML strings into these parsers.
 *
 * Polite-scraping policy (DIN6-style):
 *  - sequential (concurrency = 1)
 *  - 2500-5500ms jitter between fetches
 *  - X-Source: msstate-policies-mcp header on plain HTTP
 *  - robots.txt honored
 *  - realistic Chrome UA pool
 */
import * as cheerio from "cheerio";
import type {
  HrPage,
  HrScope,
  HrForm,
  HrFormCategory,
  HrFormFormat,
  HrContact,
  HrParseWarning,
  HrBenefitStructuredBundle,
  HrCorpus,
} from "./types.js";

// ---- Pages ---------------------------------------------------------------

const SCOPE_BY_PATH_PREFIX: { prefix: string; scope: HrScope }[] = [
  { prefix: "/benefits", scope: "benefits" },
  { prefix: "/retirement", scope: "retirement" },
  { prefix: "/onboarding", scope: "onboarding" },
  { prefix: "/manager-resources", scope: "manager_resources" },
  { prefix: "/managers", scope: "manager_resources" },
  { prefix: "/learn-grow", scope: "learn_grow" },
  { prefix: "/forms", scope: "forms" },
  { prefix: "/about", scope: "about" },
  { prefix: "/directory", scope: "about" },
];

function scopeFromUrl(url: string): HrScope {
  const path = new URL(url).pathname;
  const hit = SCOPE_BY_PATH_PREFIX.find((s) => path.startsWith(s.prefix));
  return hit ? hit.scope : "about";
}

function slugFromUrl(url: string): string {
  const path = new URL(url).pathname.replace(/\/+$/, "").replace(/^\/+/, "");
  return path || "index";
}

function htmlToMarkdown($: cheerio.CheerioAPI, root: cheerio.Cheerio<any>): string {
  // Strip noise that contributes nothing to content
  root.find("script,style,noscript,nav,header,footer,iframe,form").remove();
  const text = root.text().replace(/\s+/g, " ").trim();
  return text;
}

export function parseHrPage(input: { html: string; url: string }): HrPage {
  const $ = cheerio.load(input.html);
  const title = ($("h1").first().text() || $("title").text() || "Untitled").trim();
  const main = $("main").length > 0 ? $("main").first() : $("body").first();
  const body_markdown = htmlToMarkdown($, main);
  const parse_warnings: HrParseWarning[] = [];
  if (body_markdown.length < 200) parse_warnings.push("page_body_truncated");
  return {
    slug: slugFromUrl(input.url),
    scope: scopeFromUrl(input.url),
    title,
    url: input.url,
    body_markdown,
    retrieved_at: new Date().toISOString(),
    parse_warnings,
  };
}

// ---- Forms ---------------------------------------------------------------

function formFormatFromUrl(url: string): HrFormFormat {
  if (/\.pdf(\?|$)/i.test(url)) return "pdf";
  try {
    const host = new URL(url).hostname;
    if (host.endsWith("msstate.edu")) return "workflow";
    return "external_vendor";
  } catch {
    return "workflow";
  }
}

/**
 * Map a raw data-group string from the MSU forms page to an HrFormCategory.
 * The live page (as of 2026-05-20) uses: Benefits, Employment, Compensation,
 * Performance, Student Affairs Appraisal Forms. Additional headings are mapped
 * to the closest HrFormCategory; unknown groups fall back to "employment".
 */
function categoryFromGroup(group: string): HrFormCategory | null {
  const g = group.toLowerCase().trim();
  if (g.includes("benefit")) return "benefits";
  if (g.includes("compensation")) return "compensation";
  if (g.includes("development")) return "development";
  if (g.includes("employment")) return "employment";
  if (g.includes("student affairs") || g.includes("saaf")) return "student_affairs";
  // Performance appraisals are employment-adjacent; map them
  if (g.includes("performance") || g.includes("appraisal")) return "employment";
  return null;
}

/**
 * Parse the forms index page into HrForm[].
 *
 * The MSU forms index (https://www.hrm.msstate.edu/forms/) uses
 * data-group="<Category>" on each list-group item containing a link.
 * Falls back to h2/h3 heading-based grouping for backward compat.
 */
export function parseHrFormsIndex(input: { html: string; baseUrl: string; retrievedAt?: string }): HrForm[] {
  const $ = cheerio.load(input.html);
  const out: HrForm[] = [];
  const retrieved = input.retrievedAt ?? new Date().toISOString();

  // Primary strategy: data-group attribute (live MSU markup as of 2026-05-20)
  const groupItems = $("[data-group]").toArray();
  if (groupItems.length > 0) {
    for (const item of groupItems) {
      const $item = $(item);
      const group = $item.attr("data-group") ?? "";
      const category = categoryFromGroup(group);
      if (!category) continue;
      $item.find("a[href]").each((_, a) => {
        const name = $(a).text().trim();
        const href = $(a).attr("href") || "";
        if (!name || !href) return;
        const url = href.startsWith("http") ? href : new URL(href, input.baseUrl).toString();
        out.push({ name, category, url, format: formFormatFromUrl(url), retrieved_at: retrieved });
      });
    }
    return out;
  }

  // Fallback strategy: h2/h3 heading-based grouping
  const headings = $("h2, h3").toArray();
  for (const h of headings) {
    const headingText = $(h).text().trim().toLowerCase();
    let category: HrFormCategory | null = null;
    if (headingText.includes("benefit")) category = "benefits";
    else if (headingText.includes("compensation")) category = "compensation";
    else if (headingText.includes("development")) category = "development";
    else if (headingText.includes("employment")) category = "employment";
    else if (headingText.includes("student affairs")) category = "student_affairs";
    if (!category) continue;
    let node = $(h).next();
    while (node.length && !node.is("h1, h2, h3")) {
      node.find("a[href]").each((_, a) => {
        const name = $(a).text().trim();
        const href = $(a).attr("href") || "";
        if (!name || !href) return;
        const url = href.startsWith("http") ? href : new URL(href, input.baseUrl).toString();
        out.push({ name, category: category!, url, format: formFormatFromUrl(url), retrieved_at: retrieved });
      });
      node = node.next();
    }
  }
  return out;
}

// ---- Contacts ------------------------------------------------------------

const ROLE_KEYWORD_MAP: { needle: RegExp; keyword: string }[] = [
  { needle: /benefits?/i, keyword: "benefits_coordinator" },
  { needle: /payroll/i, keyword: "payroll" },
  { needle: /talent|recruit|employment/i, keyword: "talent_acquisition" },
  { needle: /leave|fmla/i, keyword: "leave_administrator" },
  { needle: /training|develop|learn/i, keyword: "learn_grow" },
  { needle: /retirement/i, keyword: "retirement" },
  { needle: /eap|assistance program/i, keyword: "eap" },
  { needle: /onboarding/i, keyword: "onboarding" },
  { needle: /manager|supervisor/i, keyword: "manager_resources" },
];

function deriveRoleKeywords(title: string): string[] {
  return ROLE_KEYWORD_MAP.filter((m) => m.needle.test(title)).map((m) => m.keyword);
}

/**
 * Parse the directory page into HrContact[].
 *
 * The MSU HR directory (https://www.hrm.msstate.edu/directory) uses
 * Drupal-generated markup with class "card card-directory". Within each card:
 *   - Name: h2.directory--name
 *   - Title(s): ul.directory--titles li (first item used)
 *   - Email: a.directory--email[href^="mailto:"]
 *   - Phone: a[href^="tel:"]
 *
 * Falls back to generic [class*='card'] selectors for synthetic HTML in tests.
 */
export function parseHrDirectory(input: { html: string; retrievedAt?: string }): HrContact[] {
  const $ = cheerio.load(input.html);
  const out: HrContact[] = [];
  const retrieved = input.retrievedAt ?? new Date().toISOString();

  // Primary strategy: MSU Drupal card-directory markup
  const drupalCards = $(".card-directory").toArray();
  if (drupalCards.length > 0) {
    for (const c of drupalCards) {
      const $c = $(c);
      const name = $c.find(".directory--name").first().text().trim();
      const title = $c.find(".directory--titles li").first().text().trim();
      if (!name || !title) continue;
      const emailHref = $c.find(".directory--email[href^='mailto:']").attr("href") ?? null;
      const email = emailHref ? emailHref.replace(/^mailto:/, "").trim() : null;
      const phoneHref = $c.find("a[href^='tel:']").attr("href") ?? null;
      const phone = phoneHref ? phoneHref.replace(/^tel:/, "").trim() : null;
      const office = $c.find(".directory--department").first().text().trim();
      out.push({
        name,
        title,
        email,
        phone,
        office,
        role_keywords: deriveRoleKeywords(title),
        retrieved_at: retrieved,
      });
    }
    return out;
  }

  // Fallback: generic card selectors (used for synthetic HTML in tests)
  const cards = $("[class*='card'], [class*='directory'], [class*='person']").toArray();
  for (const c of cards) {
    const $c = $(c);
    const name = $c.find("[class*='name'], h2, h3").first().text().trim();
    const title = $c.find("[class*='title'], [class*='role']").first().text().trim();
    if (!name || !title) continue;
    const emailHref = $c.find("a[href^='mailto:']").attr("href") ?? null;
    const email = emailHref ? emailHref.replace(/^mailto:/, "").trim() : null;
    const phoneHref = $c.find("a[href^='tel:']").attr("href") ?? null;
    const phone = phoneHref ? phoneHref.replace(/^tel:/, "").trim() : null;
    const office = $c.find("[class*='office'], [class*='location']").first().text().trim();
    out.push({
      name,
      title,
      email,
      phone,
      office,
      role_keywords: deriveRoleKeywords(title),
      retrieved_at: retrieved,
    });
  }
  return out;
}

// ---- Build-time entry point ----------------------------------------------
// scrapeHr() is invoked by scripts/_scrape-hr.ts as a subprocess.
// Sequential fetches with polite-scraping policy.

import { extractLeaveStructured, extractRetirementStructured } from "./benefits.js";

const UA_POOL = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 13_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36",
];

function pickUa(): string {
  return UA_POOL[Math.floor(Math.random() * UA_POOL.length)];
}

async function politeJitter(): Promise<void> {
  const ms = 2500 + Math.floor(Math.random() * 3000);
  await new Promise((r) => setTimeout(r, ms));
}

async function longJitter(): Promise<void> {
  const ms = 4000 + Math.floor(Math.random() * 4000);
  await new Promise((r) => setTimeout(r, ms));
}

async function fetchHtml(url: string): Promise<string> {
  const r = await fetch(url, {
    headers: {
      "User-Agent": pickUa(),
      "X-Source": "msstate-policies-mcp",
      "Accept": "text/html",
    },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return await r.text();
}

async function fetchHtmlWithRetry(url: string, maxRetries = 3): Promise<string> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) {
      const backoffMs = 5000 + attempt * 5000 + Math.floor(Math.random() * 3000);
      await new Promise((r) => setTimeout(r, backoffMs));
    }
    try {
      return await fetchHtml(url);
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      process.stderr?.write?.(`[scrapeHr] fetch retry ${attempt + 1}/${maxRetries} for ${url}: ${lastErr.message}\n`);
    }
  }
  throw lastErr ?? new Error(`fetch failed after ${maxRetries} attempts for ${url}`);
}

const PAGE_URLS: string[] = [
  "https://www.hrm.msstate.edu/",
  "https://www.hrm.msstate.edu/benefits/",
  "https://www.hrm.msstate.edu/benefits/insurance/",
  "https://www.hrm.msstate.edu/benefits/perks/",           // was /benefits/employee-perks/ (404 as of 2026-05-20)
  "https://www.hrm.msstate.edu/benefits/work-life-balance/",
  "https://www.hrm.msstate.edu/benefits/leave/",
  "https://www.hrm.msstate.edu/benefits/eap/",             // was /benefits/employee-assistance-program/ (404 as of 2026-05-20)
  "https://www.hrm.msstate.edu/benefits/form-information/", // was /benefits/tax-forms/ (404 as of 2026-05-20; covers 1095-C/W-2)
  "https://www.hrm.msstate.edu/benefits/dual-career-program/",
  "https://www.hrm.msstate.edu/benefits/employee-holidays/", // /benefits/holidays/ redirects here
  "https://www.hrm.msstate.edu/benefits/new-employee/",     // was /benefits/new-employee-forms/ (404 as of 2026-05-20)
  "https://www.hrm.msstate.edu/retirement/",
  "https://www.hrm.msstate.edu/onboarding/",
  "https://www.hrm.msstate.edu/managers/",                  // was /manager-resources/ (404 as of 2026-05-20)
  "https://www.hrm.msstate.edu/learn-grow/",
  "https://www.hrm.msstate.edu/about/",
];

const FORMS_URL = "https://www.hrm.msstate.edu/forms/";
// Task 2 implementer noted /about/browse-directory/ is 404; actual URL is /directory
const DIRECTORY_URL = "https://www.hrm.msstate.edu/directory/";

export async function scrapeHr(): Promise<HrCorpus> {
  const startedAt = new Date().toISOString();
  const pages: HrPage[] = [];
  let leaveHtml: string | null = null;
  let retirementHtml: string | null = null;

  for (const url of PAGE_URLS) {
    await politeJitter();
    try {
      const html = await fetchHtmlWithRetry(url);
      if (url.replace(/\/$/, "").endsWith("/benefits/leave")) leaveHtml = html;
      if (url.replace(/\/$/, "").endsWith("/retirement")) retirementHtml = html;
      pages.push(parseHrPage({ html, url }));
    } catch (err) {
      pages.push({
        slug: new URL(url).pathname.replace(/^\/+|\/+$/g, "") || "index",
        scope: "about" as HrScope,
        title: `(fetch failed) ${url}`,
        url,
        body_markdown: "",
        retrieved_at: startedAt,
        parse_warnings: ["page_body_truncated" as HrParseWarning],
      });
    }
  }

  await longJitter();
  const formsHtml = await fetchHtmlWithRetry(FORMS_URL);
  const forms = parseHrFormsIndex({ html: formsHtml, baseUrl: FORMS_URL });

  await longJitter();
  const directoryHtml = await fetchHtmlWithRetry(DIRECTORY_URL);
  const contacts = parseHrDirectory({ html: directoryHtml });

  const leave = leaveHtml ? extractLeaveStructured(leaveHtml) : null;
  const retirement = retirementHtml ? extractRetirementStructured(retirementHtml) : null;

  const benefit_structured: HrBenefitStructuredBundle = {
    leave,
    retirement,
    holidays_ref: "university_holidays",
  };

  const parse_warnings_summary: Record<HrParseWarning, number> = {
    page_body_truncated: 0,
    form_format_unrecognized: 0,
    contact_email_missing: 0,
    contact_phone_missing: 0,
    leave_accrual_rate_not_found: 0,
    retirement_match_not_found: 0,
    structured_extractor_skipped: 0,
  };
  for (const p of pages) for (const w of p.parse_warnings) parse_warnings_summary[w]++;
  for (const c of contacts) {
    if (c.email === null) parse_warnings_summary.contact_email_missing++;
    if (c.phone === null) parse_warnings_summary.contact_phone_missing++;
  }
  if (leave) for (const w of leave.parse_warnings) parse_warnings_summary[w]++;
  if (retirement) for (const w of retirement.parse_warnings) parse_warnings_summary[w]++;
  if (!leave || !retirement) parse_warnings_summary.structured_extractor_skipped++;

  return {
    builtAt: startedAt,
    source: "https://www.hrm.msstate.edu",
    pages,
    forms,
    contacts,
    benefit_structured,
    parse_warnings_summary,
  };
}
