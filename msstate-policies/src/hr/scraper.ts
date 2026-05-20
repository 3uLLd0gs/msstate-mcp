/**
 * HR scraper — build-time only.
 *
 * Pure HTML→typed-data helpers. No I/O, no fetch calls at this layer;
 * the subprocess (scripts/_scrape-hr.ts) does the fetching and feeds
 * HTML strings into these parsers.
 *
 * Polite-scraping policy (DIN6-style):
 *  - sequential (concurrency = 1)
 *  - 1500-3500ms jitter between fetches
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
