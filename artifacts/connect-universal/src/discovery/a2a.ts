/**
 * A2A agent discovery.
 *
 * An A2A agent publishes an Agent Card. We read the card, keep its *declared* skills, and propose
 * one capability per skill. A skill is a delegation target, not an HTTP endpoint: the adapter sends
 * `message/send` and tracks a task id. Nothing in the card is trusted as instructions.
 *
 * The card is optional and never required: a site without one is simply an ordinary site.
 */
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import type { Evidence } from "../core/types";
import type { SafeHttpClient } from "../net/client";
import { assertUrlAllowed, type NetworkPolicy } from "../net/guard";
import { sanitizeIdentifier, sanitizeProviderText } from "./sanitize";

export const A2A_CARD_PATHS = ["/.well-known/agent-card.json", "/.well-known/agent.json"] as const;
const JSON_ACCEPT = [/^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i];

export interface A2aSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  inputModes: string[];
  outputModes: string[];
  injectionSuspected: boolean;
}

export interface A2aAgentDescription {
  cardUrl: string;
  name: string;
  description: string;
  /** The JSON-RPC endpoint the agent declares for tasks. */
  url: string;
  version: string;
  protocolVersion: string;
  streaming: boolean;
  skills: A2aSkill[];
  evidence: Evidence;
  notes: string[];
}

function stringList(value: unknown, max = 10): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length <= 80).slice(0, max);
}

/** Reads one card. Returns null when the origin does not publish one. */
export async function discoverA2aAgent(
  client: SafeHttpClient,
  origin: string,
  policy: NetworkPolicy,
): Promise<A2aAgentDescription | null> {
  for (const path of A2A_CARD_PATHS) {
    const cardUrl = `${origin.replace(/\/$/, "")}${path}`;
    let document: Record<string, unknown>;
    let finalUrl = cardUrl;
    try {
      const response = await client.request(cardUrl, { accept: JSON_ACCEPT, maxBytes: 256 * 1024 });
      if (response.status !== 200) continue;
      const parsed: unknown = JSON.parse(response.text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      document = parsed as Record<string, unknown>;
      finalUrl = response.finalUrl;
    } catch (error) {
      if (error instanceof ConnectError && /BLOCKED|UNSAFE|INVALID_URL/.test(error.code)) throw error;
      continue;
    }

    const declaredUrl = typeof document.url === "string" ? document.url : "";
    if (!declaredUrl) continue;
    let endpoint: string;
    try {
      const target = /^https?:\/\//i.test(declaredUrl) ? declaredUrl : `https://${declaredUrl}`;
      assertUrlAllowed(target, policy);
      endpoint = new URL(target).href;
    } catch {
      continue;
    }

    const notes: string[] = [];
    const skillsRaw = Array.isArray(document.skills) ? document.skills : [];
    const skills: A2aSkill[] = [];
    for (const raw of skillsRaw.slice(0, 60)) {
      if (!raw || typeof raw !== "object") continue;
      const skill = raw as Record<string, unknown>;
      if (typeof skill.id !== "string" || !/^[A-Za-z0-9_.:-]{1,120}$/.test(skill.id)) {
        notes.push("مهارة A2A بمعرّف غير صالح تم تجاهلها");
        continue;
      }
      const title = sanitizeProviderText(skill.name, 120);
      const description = sanitizeProviderText(skill.description, 400);
      skills.push({
        id: sanitizeIdentifier(skill.id, "skill"),
        name: title.text || skill.id,
        description: description.text,
        tags: stringList(skill.tags, 8),
        inputModes: stringList(skill.inputModes, 6),
        outputModes: stringList(skill.outputModes, 6),
        injectionSuspected: title.injectionSuspected || description.injectionSuspected,
      });
    }
    if (!skills.length) {
      notes.push("بطاقة الوكيل لا تعلن مهارات قابلة للاستدعاء");
      return null;
    }
    const capabilities = (document.capabilities ?? {}) as Record<string, unknown>;
    const name = sanitizeProviderText(document.name, 120).text || new URL(endpoint).hostname;
    return {
      cardUrl: finalUrl,
      name,
      description: sanitizeProviderText(document.description, 400).text,
      url: endpoint,
      version: typeof document.version === "string" ? document.version.slice(0, 40) : "unknown",
      protocolVersion: typeof document.protocolVersion === "string" ? document.protocolVersion.slice(0, 40) : "unknown",
      streaming: capabilities.streaming === true,
      skills,
      evidence: {
        kind: "OBSERVED",
        source: finalUrl,
        fetchedAt: new Date().toISOString(),
        digest: digestOf(document),
        note: `A2A agent card ${name}`,
      },
      notes,
    };
  }
  return null;
}
