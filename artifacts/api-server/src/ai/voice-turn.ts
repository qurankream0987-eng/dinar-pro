/**
 * «احكي زرقاوي»، «ارجع للصوت الأساسي»، «إعدادات الصوت» in the one conversation, typed or spoken
 * (DINAR_VOICE_PROFILES). The choice is saved first and the answer claims the choice only: the provider may still refuse the voice. No model is asked.
 */
import { randomUUID } from "node:crypto";
import { saveVoicePreference, voiceCommand, voiceProfilesEnabled, voiceSettings } from "../lib/voices";
import type { ToolResult } from "./tool-registry";

export async function executeVoiceTurn(input: { message: string; actorId?: string }): Promise<{ tool: string; version: 1; result: ToolResult } | undefined> {
  if (!voiceProfilesEnabled()) return undefined;
  const command = voiceCommand(input.message);
  if (!command) return undefined;
  const answer = (prompt: string, card?: unknown) => ({
    tool: "voiceSettings",
    version: 1 as const,
    result: {
      kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt,
      advice: { kind: "GROUNDED_ADVICE", scope: "CONVERSATION", authority: "SERVER", ...(card ? { voiceSettings: card } : {}) },
    } as ToolResult,
  });
  if (!input.actorId) return answer("اختيار الصوت يحتاج حسابًا. سجّل الدخول، ثم اطلبه مني.");
  if (command.kind === "CHANGE") {
    const saved = await saveVoicePreference(input.actorId, command.change);
    const card = await voiceSettings(input.actorId);
    if ("auto" in command.change)
      return answer(saved.auto ? "تمام، بغيّر صوتي حسب لهجتك لما تكون واضحة." : "تمام، ببقى على هذا الصوت.", card);
    return answer(saved.voice === "ZARKA" ? "تمام، اخترت لك الصوت الزرقاوي. خلينا نكمل من وين وصلنا." : "تمام، اخترت لك الصوت الأساسي. خلينا نكمل من وين وصلنا.", card);
  }
  return answer("هذه أصواتي. اختر اللي يعجبك، والمحادثة تبقى كما هي.", await voiceSettings(input.actorId));
}
