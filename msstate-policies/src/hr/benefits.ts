/**
 * HR benefits — build-time structured extractors + runtime accessor.
 *
 * The extractors run at scrape time (called from scraper.ts via the
 * subprocess). The runtime accessor reads the already-baked struct.
 */
import * as cheerio from "cheerio";
import { getHrCorpus } from "./corpus.js";
import type {
  HrLeaveStructured,
  HrLeaveAccrualRow,
  HrRetirementStructured,
  HrRetirementPlan,
  HrParseWarning,
} from "./types.js";

// ---- Build-time: leave -------------------------------------------------

const ACCRUAL_LINE_RE = /([0-9]{1,3}(?:\.[0-9]+)?)\s*hours?\s*per\s*month/i;

/**
 * Walks the /benefits/leave/ page looking for accrual-rate lines.
 * Real-world markup varies; this is the conservative version. If MSU's
 * page uses a table layout, swap the implementation to walk <table> rows
 * and emit warnings if fields go missing.
 */
export function extractLeaveStructured(html: string): HrLeaveStructured {
  const $ = cheerio.load(html);
  const text = $("body").text().replace(/\s+/g, " ");
  const accruals: HrLeaveAccrualRow[] = [];
  const warnings: HrParseWarning[] = [];

  // FMLA eligibility — MSU follows federal rule (12 months tenure, 1250 hrs)
  const fmlaMatch = text.match(/([0-9]+)\s*months?\s*(?:of\s*)?(?:tenure|service|employment)/i);
  const fmla_eligibility_months = fmlaMatch ? Number(fmlaMatch[1]) : null;

  // Holiday count — MSU typically publishes ~14 paid holidays. Pull from
  // any "X holidays" mention; null if not found (we already serve the full
  // list via university_holidays calendar).
  const holidayMatch = text.match(/([0-9]{1,2})\s*paid\s*holidays?/i);
  const paid_holiday_count_annual = holidayMatch ? Number(holidayMatch[1]) : null;

  // Accruals: best-effort. Look for rows of the form
  //   "12-month staff: 8 hours per month sick, 10 hours per month annual"
  // If not extractable, emit warning and return empty array.
  const candidateRows = text.split(/(?=\b(?:12-month|9-month|faculty|staff|administrator|employee))/i);
  for (const row of candidateRows) {
    const m = row.match(ACCRUAL_LINE_RE);
    if (!m) continue;
    const employee_type = row.split(":")[0]?.trim().slice(0, 60) || "unspecified";
    // The first accrual number found in this row — heuristic; if both
    // sick and annual appear, prefer the one preceded by "sick"
    const sickMatch = row.match(/([0-9.]+)\s*hours?\s*per\s*month[^a-z]*sick/i);
    const annualMatch = row.match(/([0-9.]+)\s*hours?\s*per\s*month[^a-z]*(?:annual|vacation)/i);
    accruals.push({
      employee_type,
      sick_hours_per_month: sickMatch ? Number(sickMatch[1]) : null,
      annual_hours_per_month: annualMatch ? Number(annualMatch[1]) : null,
      notes: row.trim().slice(0, 200),
    });
  }

  if (accruals.length === 0) warnings.push("leave_accrual_rate_not_found");

  // v1.2.8 (defect #5): when accruals empty, find a linked OP that probably
  // carries the rates. Heuristic: an <a> whose text contains "policy" AND
  // "leave" (case-insensitive), pointing at policies.msstate.edu. The leave
  // landing page is procedural — accrual rates live in OP 60.501-style docs.
  let accruals_canonical_source_url: string | null = null;
  if (accruals.length === 0) {
    $("a").each((_, el) => {
      if (accruals_canonical_source_url) return;
      const href = ($(el).attr("href") ?? "").trim();
      const label = $(el).text().toLowerCase();
      if (
        href.includes("policies.msstate.edu") &&
        label.includes("policy") &&
        label.includes("leave")
      ) {
        accruals_canonical_source_url = href;
      }
    });
  }

  return {
    accruals,
    fmla_eligibility_months,
    paid_holiday_count_annual,
    parse_warnings: warnings,
    accruals_canonical_source_url,
  };
}

// ---- Build-time: retirement -------------------------------------------

const PLAN_NAMES = ["PERS", "ORP", "TIAA-CREF", "TIAA", "Supplemental"];

export function extractRetirementStructured(html: string): HrRetirementStructured {
  const $ = cheerio.load(html);
  const text = $("body").text().replace(/\s+/g, " ");
  const plans: HrRetirementPlan[] = [];
  const warnings: HrParseWarning[] = [];
  for (const name of PLAN_NAMES) {
    if (!text.includes(name)) continue;
    const context = text.slice(Math.max(0, text.indexOf(name) - 50), text.indexOf(name) + 250);
    const employerMatch = context.match(/employer.{0,40}?([0-9]{1,2}(?:\.[0-9]+)?)\s*%/i);
    const employeeMatch = context.match(/employee.{0,40}?([0-9]{1,2}(?:\.[0-9]+)?)\s*%/i);
    plans.push({
      name,
      mandatory: /mandatory|required/i.test(context),
      employer_contribution_pct: employerMatch ? Number(employerMatch[1]) : null,
      employee_contribution_pct: employeeMatch ? Number(employeeMatch[1]) : null,
      eligibility_note: context.slice(0, 200).trim(),
    });
  }
  if (plans.length > 0 && plans.every((p) => p.employer_contribution_pct === null)) {
    warnings.push("retirement_match_not_found");
  }
  return {
    plans,
    supplemental_options: plans.filter((p) => /supplemental/i.test(p.name)).map((p) => p.name),
    parse_warnings: warnings,
  };
}

// ---- Runtime accessor -------------------------------------------------

export function getStructuredBenefit(category: "leave" | "retirement" | "employee_holidays"): unknown {
  const corpus = getHrCorpus();
  if (!corpus) return null;
  if (category === "leave") return corpus.benefit_structured.leave;
  if (category === "retirement") return corpus.benefit_structured.retirement;
  if (category === "employee_holidays") return { holidays_ref: corpus.benefit_structured.holidays_ref };
  return null;
}
