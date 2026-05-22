/**
 * HR module — types, frozen allowlists, mandatory disclaimer.
 *
 * Corpus rule (CLAUDE.md): every value here comes from a live
 * hrm.msstate.edu page (or w.msstate.edu/hrm/online-files/ for hosted
 * form PDFs). hrm.msstate.edu is already *.msstate.edu — no corpus-rule
 * expansion needed. We already scrape /benefits/holidays/ for the
 * calendar corpus (since v0.4.0); this module covers the rest.
 *
 * No training-data fallback for accrual rates, contribution percentages,
 * or any structured field. When the extractor can't recover a number,
 * emit a parse_warnings entry and leave the field null.
 */

export const HR_ROOTS: readonly string[] = Object.freeze([
  "https://www.hrm.msstate.edu/",
  "https://w.msstate.edu/hrm/online-files/",
]);

export const HR_DISCLAIMER =
  "HR benefits, forms, retirement plans, and contact details on hrm.msstate.edu can change between releases. Accrual rates, contribution percentages, and open-enrollment windows are particularly time-sensitive — verify against the source URL before relying on a specific figure for a financial or benefits decision. For personal balances and current enrollment, log in to Banner via my.msstate.edu.";

export const MAX_QUERY_CHARS = 4096;

export type HrScope =
  | "benefits"
  | "retirement"
  | "onboarding"
  | "manager_resources"
  | "learn_grow"
  | "forms"
  | "about";

export type HrFormCategory =
  | "benefits"
  | "compensation"
  | "development"
  | "employment"
  | "student_affairs";

export type HrFormFormat = "pdf" | "workflow" | "external_vendor";

/**
 * Categories for get_msu_hr_benefit. Locked after live scrape (2026-05-20).
 * Dropped: release_of_benefits_info (404), submit_forms_online (404).
 * Occasionally-truncated pages (employee_assistance_program, employee_perks,
 * new_employee_forms, tax_forms, manager_resources) are real pages that
 * sometimes return antibot challenge responses mid-scrape — they are retained
 * in the enum because they map to real hrm.msstate.edu URLs.
 */
export type HrBenefitCategory =
  | "new_employee_forms"
  | "insurance"
  | "employee_perks"
  | "work_life_balance"
  | "leave"
  | "employee_assistance_program"
  | "tax_forms"
  | "dual_career_program"
  | "employee_holidays"
  | "retirement";

export type HrParseWarning =
  | "page_body_truncated"
  | "form_format_unrecognized"
  | "contact_email_missing"
  | "contact_phone_missing"
  | "leave_accrual_rate_not_found"
  | "retirement_match_not_found"
  | "structured_extractor_skipped";

export interface HrPage {
  slug: string;
  scope: HrScope;
  title: string;
  url: string;
  body_markdown: string;
  retrieved_at: string;
  parse_warnings: HrParseWarning[];
}

export interface HrForm {
  name: string;
  category: HrFormCategory;
  url: string;
  format: HrFormFormat;
  retrieved_at: string;
}

export interface HrContact {
  name: string;
  title: string;
  email: string | null;
  phone: string | null;
  office: string;
  role_keywords: string[];
  retrieved_at: string;
}

export interface HrLeaveAccrualRow {
  employee_type: string;
  sick_hours_per_month: number | null;
  annual_hours_per_month: number | null;
  notes: string;
}

export interface HrLeaveStructured {
  accruals: HrLeaveAccrualRow[];
  fmla_eligibility_months: number | null;
  paid_holiday_count_annual: number | null;
  parse_warnings: HrParseWarning[];
  /** v1.2.8 (defect #5): when accruals[] is empty because the page is
   *  procedural rather than data-bearing, this is the URL of the linked
   *  Operating Policy that DOES carry the rates — extracted from the
   *  page body's anchor list. Null when no such anchor is found. */
  accruals_canonical_source_url: string | null;
}

export interface HrRetirementPlan {
  name: string;
  mandatory: boolean;
  employer_contribution_pct: number | null;
  employee_contribution_pct: number | null;
  eligibility_note: string;
}

export interface HrRetirementStructured {
  plans: HrRetirementPlan[];
  supplemental_options: string[];
  parse_warnings: HrParseWarning[];
}

export interface HrBenefitStructuredBundle {
  leave: HrLeaveStructured | null;
  retirement: HrRetirementStructured | null;
  holidays_ref: "university_holidays";
}

export interface HrCorpus {
  builtAt: string;
  source: "https://www.hrm.msstate.edu";
  pages: HrPage[];
  forms: HrForm[];
  contacts: HrContact[];
  benefit_structured: HrBenefitStructuredBundle;
  parse_warnings_summary: Record<HrParseWarning, number>;
}

export class HrWafError extends Error {
  constructor(public readonly url: string) {
    super(`WAF challenge detected at ${url}`);
    this.name = "HrWafError";
  }
}
