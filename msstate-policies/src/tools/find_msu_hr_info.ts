import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { bm25SearchHrPages } from "../hr/search.js";
import { getHrCorpus } from "../hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../hr/types.js";

const Input = z
  .object({
    query: z.string().min(1).max(MAX_QUERY_CHARS),
    scope: z.enum(["benefits", "retirement", "onboarding", "manager_resources", "learn_grow", "forms", "about", "all"]).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  })
  .strict();

export const find_msu_hr_info = {
  name: "find_msu_hr_info",
  description:
    "BM25 search across MSU HR pages (hrm.msstate.edu): benefits, retirement, onboarding, manager resources, learn & grow, forms-index, about. " +
    "`scope` (optional) restricts to one section: 'benefits' / 'retirement' / 'onboarding' / 'manager_resources' / 'learn_grow' / 'forms' / 'about' / 'all' (default). " +
    "`limit` (default 5, max 20). Returns top-k {page_title, snippet, url, last_updated, scope, score}. Carries the HR disclaimer. " +
    "Use when the user's question doesn't map cleanly to a specific benefit or form (catch-all). For benefit pages with structured fields (leave, retirement), prefer get_msu_hr_benefit.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const limit = input.limit ?? 5;
    const scope = input.scope ?? "all";
    const hits = bm25SearchHrPages(input.query, limit, scope);
    const corpus = getHrCorpus();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            matches: hits.map((h) => ({
              page_title: h.row.title,
              snippet: h.row.body_markdown.slice(0, 240),
              url: h.row.url,
              last_updated: h.row.retrieved_at,
              scope: h.row.scope,
              score: h.score,
            })),
            total: hits.length,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
