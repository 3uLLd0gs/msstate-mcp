/**
 * HR corpus loader and in-memory accessors.
 *
 * Stdio: src/index.ts baked __HR_CORPUS__ via esbuild's `define`, calls
 * setHrCorpus() at startup.
 * Worker: corpus.json is imported and the Worker mirrors the search/filter
 * logic inline.
 */
import { indexHrPages } from "./search.js";
import type {
  HrCorpus,
  HrPage,
  HrForm,
  HrContact,
  HrBenefitStructuredBundle,
} from "./types.js";

let CORPUS: HrCorpus | null = null;

export function setHrCorpus(c: HrCorpus): void {
  CORPUS = c;
  indexHrPages(c.pages);
}

export function getHrCorpus(): HrCorpus | null {
  return CORPUS;
}

export function getHrPages(): HrPage[] {
  return CORPUS?.pages ?? [];
}

export function getHrForms(): HrForm[] {
  return CORPUS?.forms ?? [];
}

export function getHrContacts(): HrContact[] {
  return CORPUS?.contacts ?? [];
}

export function getHrBenefitStructured(): HrBenefitStructuredBundle | null {
  return CORPUS?.benefit_structured ?? null;
}

export function hrCorpusHealth(): {
  loaded: boolean;
  page_count: number;
  form_count: number;
  contact_count: number;
  built_at: string | null;
  parse_warnings: Record<string, number>;
} {
  if (!CORPUS) {
    return { loaded: false, page_count: 0, form_count: 0, contact_count: 0, built_at: null, parse_warnings: {} };
  }
  return {
    loaded: true,
    page_count: CORPUS.pages.length,
    form_count: CORPUS.forms.length,
    contact_count: CORPUS.contacts.length,
    built_at: CORPUS.builtAt,
    parse_warnings: CORPUS.parse_warnings_summary,
  };
}
