/**
 * DINAR_LEAN_PROMPT=true: instructions about data that a turn does not carry are left out of it. When the data is
 * there, its instructions are sent whole, after the ones every turn has, so the opening that the provider
 * caches is the same in every turn. An instruction that also says what to answer when its data is missing
 * (operationState, earlierUserTopics) is not situational and always stays.
 */
import type { ModelToolDefinition } from "./model-gateway";

export const leanPrompt = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_LEAN_PROMPT?.trim().toLowerCase() === "true";

export type Situation = { employee: boolean; digest: boolean; listing: boolean; page: boolean };

/** Openings of the situational instructions. Each must match exactly one line (lean-prompt.test.ts). */
export const SITUATIONAL: Record<keyof Situation, readonly string[]> = {
  employee: [
    "When SERVER_CONVERSATION_CONTEXT.sellerEmployee.status is ACTIVE",
    "For D5 marketing copy",
    "For D5 publication",
    "For DRAFT_INQUIRY_REPLY",
    "For inventory claims in DRAFT_INQUIRY_REPLY",
  ],
  digest: ["conversationDigest in <dinar_data>", "When conversationDigest.topicChanged"],
  listing: ["SELLER_LISTING.claimCheck is authoritative"],
  page: ["When tool feedback contains a SUCCEEDED readWebPage result"],
};
const EMPLOYEE_FIELDS = new Set(["sellerEmployeeAction", "sellerEmployeeReply"]);

export function leanInstructions(prompt: string, situation: Situation): string {
  const always: string[] = [];
  const now: string[] = [];
  for (const line of prompt.split("\n")) {
    const kind = (Object.keys(SITUATIONAL) as (keyof Situation)[]).find((name) => SITUATIONAL[name].some((opening) => line.startsWith(opening)));
    if (!kind) always.push(line);
    else if (situation[kind]) now.push(line);
  }
  return [...always, ...now].join("\n");
}

/** The answer schema without the fields that only a seller-employee session can use. */
export function leanAnswerTool(tool: ModelToolDefinition, employee: boolean): ModelToolDefinition {
  if (employee) return tool;
  const properties = Object.fromEntries(Object.entries(tool.parameters.properties as Record<string, unknown>).filter(([name]) => !EMPLOYEE_FIELDS.has(name)));
  return { ...tool, parameters: { ...tool.parameters, properties } };
}
