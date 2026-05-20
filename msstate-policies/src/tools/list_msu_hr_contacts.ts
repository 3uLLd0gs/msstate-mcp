import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { resolveHrContact } from "../hr/search.js";
import { getHrContacts, getHrCorpus } from "../hr/corpus.js";
import { HR_DISCLAIMER, MAX_QUERY_CHARS } from "../hr/types.js";

const Input = z
  .object({
    query_or_role: z.string().max(MAX_QUERY_CHARS).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const list_msu_hr_contacts = {
  name: "list_msu_hr_contacts",
  description:
    "Look up MSU HR staff by name substring OR role keyword. " +
    "`query_or_role` (optional): substring on name, or exact role keyword (e.g., 'benefits_coordinator', 'payroll', 'talent_acquisition', 'leave_administrator', 'learn_grow', 'retirement', 'eap', 'onboarding', 'manager_resources'). If omitted, returns the directory paginated. " +
    "`limit` default 20, max 50. " +
    "Returns {matches: [{name, title, email, phone, office, role_keywords}], total, filtered_total, did_you_mean: string[]}. " +
    "did_you_mean is populated via trigram similarity when no direct match is found. Carries the HR disclaimer.",
  inputSchema: zodToJsonSchema(Input, { target: "openApi3" }),
  zodSchema: Input,
  async handler(rawInput: unknown) {
    const input = Input.parse(rawInput);
    const limit = input.limit ?? 20;
    const contacts = getHrContacts();
    const result = input.query_or_role
      ? resolveHrContact(contacts, input.query_or_role)
      : { matches: contacts.slice(0, limit), did_you_mean: [] };
    const corpus = getHrCorpus();
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disclaimer: HR_DISCLAIMER,
            matches: result.matches.slice(0, limit),
            total: contacts.length,
            filtered_total: result.matches.length,
            did_you_mean: result.did_you_mean,
            corpus_built_at: corpus?.builtAt ?? null,
          }, null, 2),
        },
      ],
    };
  },
};
