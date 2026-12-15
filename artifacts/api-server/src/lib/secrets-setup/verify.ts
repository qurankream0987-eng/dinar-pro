/**
 * Explicit, owner-triggered provider checks against the RUNNING configuration. Each uses a
 * documented read-only endpoint that does not consume paid usage (Brave consumes one free-tier
 * query). Provider response bodies are never returned: only a fixed, value-free status text.
 */
type Probe = "groq" | "openrouter" | "resend" | "brave";
type Result = { ok: boolean; detail: string };

async function call(url: string, headers: Record<string, string>, fetchImpl: typeof fetch): Promise<number | null> {
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15_000) });
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  } catch {
    return null;
  }
}
function describe(status: number | null): Result {
  if (status === null) return { ok: false, detail: "تعذّر الوصول إلى المزوّد" };
  if (status >= 200 && status < 300) return { ok: true, detail: "قَبِل المزوّد بيانات الاعتماد" };
  if (status === 401 || status === 403) return { ok: false, detail: `رفض المزوّد بيانات الاعتماد (${status})` };
  if (status === 429) return { ok: false, detail: "تجاوز حد الطلبات لدى المزوّد (429)" };
  return { ok: false, detail: `استجابة غير متوقعة من المزوّد (${status})` };
}

export async function verifyIntegration(probe: Probe, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<Result> {
  const need = (name: string) => env[name]?.trim();
  switch (probe) {
    case "groq": {
      const k = need("GROQ_API_KEY"); if (!k) return { ok: false, detail: "المفتاح غير محمّل في النسخة العاملة بعد (أعد النشر)" };
      return describe(await call("https://api.groq.com/openai/v1/models", { Authorization: `Bearer ${k}` }, fetchImpl));
    }
    case "openrouter": {
      const k = need("OPENROUTER_API_KEY"); if (!k) return { ok: false, detail: "المفتاح غير محمّل في النسخة العاملة بعد (أعد النشر)" };
      return describe(await call("https://openrouter.ai/api/v1/key", { Authorization: `Bearer ${k}` }, fetchImpl));
    }
    case "resend": {
      const k = need("RESEND_API_KEY"); if (!k) return { ok: false, detail: "المفتاح غير محمّل في النسخة العاملة بعد (أعد النشر)" };
      const r = describe(await call("https://api.resend.com/domains", { Authorization: `Bearer ${k}` }, fetchImpl));
      // A sending-only key is valid but may not list domains.
      return r.detail.includes("401") ? { ok: false, detail: "رُفض المفتاح، أو أنه مقيّد بالإرسال فقط (401) — جرّب تسجيلًا تجريبيًا" } : r;
    }
    case "brave": {
      if ((env.DINAR_WEB_SEARCH_PROVIDER ?? "").toUpperCase() !== "BRAVE") return { ok: false, detail: "الفحص الآلي متاح لـ Brave فقط" };
      const k = need("DINAR_BRAVE_SEARCH_API_KEY"); if (!k) return { ok: false, detail: "المفتاح غير محمّل في النسخة العاملة بعد (أعد النشر)" };
      return describe(await call("https://api.search.brave.com/res/v1/web/search?q=jassimai&count=1", { Accept: "application/json", "X-Subscription-Token": k }, fetchImpl));
    }
  }
}
