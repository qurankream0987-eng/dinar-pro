/** Any service of a connected business, in the one conversation (connect/any-service.ts, DINAR_CONNECT_ANY_SERVICE). */
import { randomUUID } from "node:crypto";
import { connectEnabled } from "../connect/access-gate";
import { advanceService, answerService, anyServiceEnabled, parseServiceRequest, suggestedServices, type ServiceOutcome, type ServiceState } from "../connect/any-service";
import type { ConnectNetwork } from "../connect/network";
import type { ConnectMarket } from "../connect/partners";
import { latestResultSet } from "../connect/pick";
import { quoteLine } from "../connect/request-flow";
import type { ToolResult } from "./tool-registry";

let injectedNetwork: ConnectNetwork | undefined;
/** Tests only: set through setConnectRequestNetworkForTests, which checks the disposable database. */
export const useServiceNetwork = (network: ConnectNetwork | undefined) => { injectedNetwork = network; };

type Turn = { tool: string; version: 1; result: ToolResult };
type Option = { label: string; message: string };
const REFUSALS: Record<string, string> = {
  LIVE_MODE_REQUIRED: "هذا النشاط لم يفعّل الطلبات الحقيقية بعد، فلم أرسل شيئًا.",
  RATE_LIMITED: "أرسلت طلبات كثيرة خلال الساعة الأخيرة. حاول بعد قليل.",
  TOOL_NOT_AVAILABLE: "هذا النشاط لم يعد يقبل هذا الطلب عبر جاسم.",
};
const CANCEL: Option = { label: "إلغاء", message: "إلغاء الطلب" };

function advice(prompt: string, query: Record<string, unknown> = {}, options: Option[] = []): Turn {
  return {
    tool: "connectIntent",
    version: 1,
    result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query, listings: [], prompt, advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(options.length ? { options } : {}) } } as ToolResult,
  };
}

function render(outcome: ServiceOutcome): Turn {
  switch (outcome.status) {
    case "ASK": {
      const { state, label, values } = outcome;
      return advice(
        `لأكمل طلبك مع «${state.businessName}» أحتاج: ${label}. ${values ? "اختر أو اكتب الجواب." : "اكتبه في رسالتك التالية."} لم أرسل شيئًا بعد.`,
        { ...state } as Record<string, unknown>,
        [...(values ?? []).slice(0, 5).map((value) => ({ label: value.slice(0, 60), message: `${label}: ${value}`.slice(0, 120) })), CANCEL],
      );
    }
    case "ANSWER":
      return advice(`يقول نظام «${outcome.businessName}» الآن:\n${outcome.lines.map((line) => `- ${line}`).join("\n")}`);
    case "NO_ANSWER":
      return advice(`لم أحصل على جواب من نظام «${outcome.businessName}» الآن. حاول بعد قليل.`);
    case "NOT_OFFERED":
      return advice(outcome.readOnly ? `«${outcome.businessName}» لم يفتح الاستعلام عبر جاسم.` : `«${outcome.businessName}» لا يقبل هذا النوع من الطلبات عبر جاسم الآن. لم أرسل شيئًا.`);
    case "TOO_COMPLEX":
      return advice(`نظام «${outcome.businessName}» يطلب بيانات لا أستطيع جمعها في المحادثة بعد. لم أرسل شيئًا.`);
    case "REFUSED":
      return advice(`${REFUSALS[outcome.refusal] ?? "رفض النظام هذا الطلب، ولم أرسل شيئًا."} (${outcome.businessName})`);
    case "CONFIRM": {
      const quote = quoteLine(outcome.quote);
      return {
        tool: "connectIntent",
        version: 1,
        result: {
          kind: "SURFACE", surface: "CONNECT_RESULTS", resultSetId: randomUUID(), query: { ...outcome.state } as Record<string, unknown>, listings: [],
          prompt: `جهّزت طلبك إلى «${outcome.state.businessName}».${quote ? ` عرض النشاط نفسه: ${quote}.` : ""} راجع ما سيُرسل في البطاقة، ولن يُرسل شيء قبل أن تؤكد. السعر والدفع والتنفيذ لدى النشاط.`,
          connectToolResult: { ...outcome.call, connector: outcome.state.businessName },
        } as ToolResult,
      };
    }
  }
}

/** The answer to a value a business's system still needs; null when nothing is being asked. */
export async function executeServiceAnswerTurn(input: { actorId: string; market: ConnectMarket; conversationId: string; message: string }): Promise<Turn | null> {
  if (!connectEnabled() || !anyServiceEnabled()) return null;
  const latest = await latestResultSet(input.conversationId, input.market.id);
  if (latest?.query.kind !== "CONNECT_SERVICE" || latest.query.step !== "ASKING") return null;
  const state = latest.query as unknown as ServiceState;
  const outcome = await answerService({ ...input, network: injectedNetwork, state });
  if (outcome === "CANCELLED") return advice("ألغيت الطلب. لم أرسل شيئًا إلى النشاط.", { ...state, step: "DONE", asking: undefined });
  return outcome === "NOT_AN_ANSWER" || !outcome ? null : render(outcome);
}

/** «اطلب من <النشاط>: …», «احجز عند <النشاط>: …», «اسأل <النشاط>: …». Null when no open business has that name. */
export async function executeServiceRequestTurn(input: { actorId: string; market: ConnectMarket; message: string }): Promise<Turn | null> {
  if (!connectEnabled() || !anyServiceEnabled()) return null;
  const asked = parseServiceRequest(input.message);
  if (!asked) return null;
  const outcome = await advanceService({ ...input, network: injectedNetwork, state: { kind: "CONNECT_SERVICE", step: "ASKING", answers: {}, ...asked } });
  return outcome ? render(outcome) : null;
}

/** A service a connected business registered by this name; the marketplace stays one tap away. */
export async function executeServiceSuggestionTurn(input: { marketId: string; message: string }): Promise<Turn | null> {
  if (!connectEnabled()) return null;
  const matches = await suggestedServices(input.marketId, input.message);
  if (!matches.length) return null;
  const request = input.message.trim().slice(0, 300);
  return advice(
    `هذه نشاطات مربوطة في سوقك تقدّم ما طلبته:\n${matches.map((match, index) => `${index + 1}. ${match.businessName}`).join("\n")}\nاختر واحدًا لأكمل معه. السعر والتنفيذ لديه، ولن أرسل شيئًا قبل تأكيدك.`,
    {},
    [
      ...matches.slice(0, 4).map((match) => ({ label: `اطلب من ${match.businessName.slice(0, 24)}`, message: `اطلب من ${match.businessName}: ${request}` })),
      { label: "ابحث في الإعلانات", message: `ابحث عن ${request.replace(/^(?:جاسم\s+)?\S+\s+/u, "")}` },
    ],
  );
}
