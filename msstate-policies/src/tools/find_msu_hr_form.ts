import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { filterHrForms } from "../hr/search.js";
import { getHrForms, getHrCorpus } from "../hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../hr/types.js";

const Input = z
  .object({
    query: z.string().max(MAX_QUERY_CHARS).optional(),
    category: z.enum(["benefits", "compensation", "development", "employment", "student_affairs", "all"]).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const find_msu_hr_form = {
  name: "find_msu_hr_form",
  description:
    "Search/filter over MSU HR's ~170 forms (hrm.msstate.edu/forms). " +
    "`query` (optional) substring-matches the form name. `category` (optional) filters by one of: 'benefits' / 'compensation' / 'development' / 'employment' / 'student_affairs' / 'all' (default). " +
    "`limit` (default 10, max 50). " +
    "Returns top-k {form_name, category, url, format ('pdf' | 'workflow' | 'external_vendor'), retrieved_at}. " +
    "'external_vendor' formats link to third-party sites (CVS Caremark, Delta Dental, AFLAC, etc.) — the user is leaving msstate.edu. Carries the HR disclaimer.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const result = filterHrForms(getHrForms(), {
      query: input.query,
      category: input.category,
      limit: input.limit,
    });
    const corpus = getHrCorpus();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            matches: result.matches,
            total: result.total,
            filtered_total: result.filtered_total,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
