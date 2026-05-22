import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { getHrPages, getHrForms, getHrContacts, getHrCorpus, getHrBenefitStructured } from "../hr/corpus.js";
import { HR_DISCLAIMER } from "../hr/types.js";
import type { HrBenefitCategory, HrPage, HrForm, HrContact } from "../hr/types.js";

const Input = z
  .object({
    category: z.enum([
      "new_employee_forms",
      "insurance",
      "employee_perks",
      "work_life_balance",
      "leave",
      "employee_assistance_program",
      "tax_forms",
      "dual_career_program",
      "employee_holidays",
      "retirement",
    ]),
  })
  .strict();

const SLUG_BY_CATEGORY: Record<HrBenefitCategory, string> = {
  new_employee_forms: "benefits/new-employee",             // was benefits/new-employee-forms (404 as of 2026-05-20)
  insurance: "benefits/insurance",
  employee_perks: "benefits/perks",                       // was benefits/employee-perks (404 as of 2026-05-20)
  work_life_balance: "benefits/work-life-balance",
  leave: "benefits/leave",
  employee_assistance_program: "benefits/eap",            // was benefits/employee-assistance-program (404 as of 2026-05-20)
  tax_forms: "benefits/form-information",                 // was benefits/tax-forms (404 as of 2026-05-20; covers 1095-C/W-2)
  dual_career_program: "benefits/dual-career-program",
  employee_holidays: "benefits/employee-holidays",        // /benefits/holidays redirects here
  retirement: "retirement",
};

const NON_GOAL_NOTES = [
  "This tool returns the published benefits page content + structured highlights where extractable. It does NOT return personal balances (sick days used, retirement balance, current enrollment) — those live in Banner, log in at my.msstate.edu.",
  "Structured fields (leave accrual, retirement contribution %) are extracted from MSU's page at corpus-build time and may lag the live site. For financial / benefits decisions, verify against the source URL.",
  "This tool does NOT submit enrollment changes. Use the form / portal linked from the page to make changes.",
];

function findPage(category: HrBenefitCategory): HrPage | null {
  const slug = SLUG_BY_CATEGORY[category];
  return getHrPages().find((p) => p.slug === slug) ?? null;
}

// Per-category keyword list. Each list is matched as "ANY keyword appears in
// the form name (case-insensitive)". Avoids over-matching that occurs when
// the strategy is `category.split("_")[0]` — e.g., `employee_assistance_program`
// would become `"employee"` and match dozens of forms unrelated to EAP.
const RELATED_FORM_KEYWORDS: Record<HrBenefitCategory, string[]> = {
  new_employee_forms:          ["new hire", "i-9", "onboarding", "w-4", "direct deposit"],
  insurance:                   ["insurance", "health", "dental", "vision", "1095"],
  employee_perks:              ["perk", "discount", "wellness", "recreation"],
  work_life_balance:           ["balance", "flex", "telework", "remote"],
  leave:                       ["leave", "fmla", "lwop", "absence", "bereavement"],
  employee_assistance_program: ["assistance", "eap", "counseling"],
  tax_forms:                   ["w-4", "w-2", "1095", "tax"],
  dual_career_program:         ["dual career", "spouse", "partner"],
  employee_holidays:           ["holiday"],
  retirement:                  ["retirement", "pers", "orp", "403", "tiaa"],
};

function relatedForms(category: HrBenefitCategory): HrForm[] {
  const keywords = RELATED_FORM_KEYWORDS[category] ?? [];
  if (keywords.length === 0) return [];
  return getHrForms().filter((f) => {
    const name = f.name.toLowerCase();
    return keywords.some((kw) => name.includes(kw));
  }).slice(0, 5);
}

function relatedContacts(category: HrBenefitCategory): HrContact[] {
  const target = category === "leave" ? "leave_administrator"
    : category === "retirement" ? "retirement"
    : category === "employee_assistance_program" ? "eap"
    : "benefits_coordinator";
  return getHrContacts().filter((c) => c.role_keywords.includes(target)).slice(0, 3);
}

export const get_msu_hr_benefit = {
  name: "get_msu_hr_benefit",
  description:
    "Get one MSU HR Benefits sub-page (or the retirement page) with hybrid output: page-level body for every category; structured fields layered on top for `leave` (accrual rates, FMLA eligibility), `retirement` (plan list with employer/employee %), and `employee_holidays` (pointer to the existing university_holidays calendar — use find_msu_date or get_msu_calendar for the actual list). " +
    "Categories: new_employee_forms | insurance | employee_perks | work_life_balance | leave | employee_assistance_program | tax_forms | dual_career_program | employee_holidays | retirement. " +
    "Returns {page, structured, related_forms, related_contacts, notes}. " +
    "EXPLICIT NON-GOALS: does NOT return personal balances (Banner only), does NOT submit enrollment changes (use the linked form), does NOT advise on plan choice. Surfaced in every response's `notes` field.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const page = findPage(input.category);
    const structuredBundle = getHrBenefitStructured();
    let structured: unknown = null;
    if (input.category === "leave") structured = structuredBundle?.leave ?? null;
    else if (input.category === "retirement") structured = structuredBundle?.retirement ?? null;
    else if (input.category === "employee_holidays") {
      structured = { holidays_ref: structuredBundle?.holidays_ref ?? "university_holidays" };
    }
    const corpus = getHrCorpus();
    const notes = [...NON_GOAL_NOTES];

    // v1.2.8 (defect #5): when accruals are empty for category=leave, point
    // the consuming model at the linked Operating Policy that DOES carry the
    // rates so it has a credible path forward rather than guessing.
    if (input.category === "leave" && structured !== null && typeof structured === "object") {
      const leaveStructured = structured as unknown as {
        accruals?: unknown[];
        accruals_canonical_source_url?: string | null;
      };
      if (
        Array.isArray(leaveStructured.accruals) &&
        leaveStructured.accruals.length === 0 &&
        leaveStructured.accruals_canonical_source_url
      ) {
        notes.unshift(
          `Accrual rates were not extractable from the /benefits/leave/ landing page (procedural content only). The rates are published in MSU's Leave/Leave Without Pay Policy: ${leaveStructured.accruals_canonical_source_url} — fetch it via get_policy if needed.`
        );
      }
    }

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            category: input.category,
            page: page ? {
              title: page.title,
              url: page.url,
              body_markdown: page.body_markdown,
              retrieved_at: page.retrieved_at,
            } : null,
            structured,
            related_forms: relatedForms(input.category),
            related_contacts: relatedContacts(input.category),
            notes,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
