/**
 * Controlled browser fallback discovery.
 *
 * Used only when a site publishes no machine interface. We open the page in an authorized,
 * isolated session and look at what a person could read: product listings and product details.
 * We do **not** guess write operations, do not submit forms, and stop immediately when the page
 * needs the person (login, MFA, CAPTCHA, access denial).
 *
 * A browser-only capability is marked `BROWSER_SESSION` so the runtime and the report can say
 * plainly that it is not a durable backend integration.
 */
import { digestOf } from "../core/digest";
import type { BrowserAutomationBridge, BrowserPageSnapshot } from "../browser/contracts";
import type { BrowserObstacle, Evidence, JsonSchema } from "../core/types";
import { sanitizeProviderText } from "./sanitize";

export interface BrowserCapabilityDraft {
  key: string;
  name: string;
  description: string;
  access: "READ";
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  digest: string;
}

export interface BrowserDiscovery {
  pageUrl: string;
  available: boolean;
  obstacle: BrowserObstacle | null;
  title: string;
  note: string;
  capabilities: BrowserCapabilityDraft[];
  evidence: Evidence[];
}

const PRODUCT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    products: {
      type: "array",
      maxItems: 100,
      items: {
        type: "object",
        properties: {
          id: { type: "string", maxLength: 120 },
          title: { type: "string", maxLength: 300 },
          price: { type: "number" },
          url: { type: "string", maxLength: 500 },
        },
        required: ["id", "title"],
      },
    },
  },
  required: ["products"],
};

const SINGLE_PRODUCT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    id: { type: "string", maxLength: 120 },
    title: { type: "string", maxLength: 300 },
    price: { type: "number" },
    url: { type: "string", maxLength: 500 },
  },
  required: ["id", "title"],
};

const OBSTACLE_NOTE: Record<BrowserObstacle, string> = {
  LOGIN_REQUIRED: "الصفحة تتطلب تسجيل دخول؛ يلزم أن يتمه المالك بنفسه",
  MFA_REQUIRED: "الصفحة تتطلب تحققًا بخطوتين؛ لا يتجاوزه Connect",
  CAPTCHA: "الصفحة تعرض CAPTCHA؛ لا يتجاوزه Connect",
  ACCESS_DENIED: "الصفحة ترفض الوصول",
  UNSUPPORTED_UI: "واجهة الصفحة غير قابلة للقراءة الآمنة",
};

export async function discoverBrowserFallback(
  bridge: BrowserAutomationBridge | null,
  pageUrl: string,
  options: { signal?: AbortSignal } = {},
): Promise<BrowserDiscovery | null> {
  if (!bridge) return null;
  if (!bridge.available) {
    return {
      pageUrl,
      available: false,
      obstacle: null,
      title: "",
      note: "لا توجد جلسة متصفح مصرّح بها",
      capabilities: [],
      evidence: [],
    };
  }
  let snapshot: BrowserPageSnapshot;
  try {
    snapshot = await bridge.open(pageUrl, { timeoutMs: 10_000, ...(options.signal ? { signal: options.signal } : {}) });
  } catch {
    return {
      pageUrl,
      available: false,
      obstacle: null,
      title: "",
      note: "تعذّر فتح الصفحة في الجلسة المعزولة",
      capabilities: [],
      evidence: [],
    };
  }
  const evidence: Evidence[] = [
    {
      kind: "OBSERVED",
      source: snapshot.url,
      fetchedAt: new Date().toISOString(),
      digest: digestOf({ url: snapshot.url, text: snapshot.text.slice(0, 2_000) }),
      note: "قراءة صفحة عبر جلسة متصفح معزولة",
    },
  ];
  const title = sanitizeProviderText(snapshot.title, 120).text;

  if (snapshot.obstacle) {
    return {
      pageUrl: snapshot.url,
      available: true,
      obstacle: snapshot.obstacle,
      title,
      note: OBSTACLE_NOTE[snapshot.obstacle],
      capabilities: [],
      evidence,
    };
  }

  const products = (snapshot.products ?? []).filter((product) => typeof product.id === "string" && typeof product.title === "string");
  if (products.length) {
    return {
      pageUrl: snapshot.url,
      available: true,
      obstacle: null,
      title,
      note: `قرأت الصفحة ${products.length} منتجًا قابلًا للعرض`,
      capabilities: [
        {
          key: "browser.products.list",
          name: "قراءة المنتجات من صفحة الموقع",
          description: "قراءة قائمة المنتجات المعروضة على الصفحة العامة (قراءة فقط).",
          access: "READ",
          inputSchema: { type: "object", properties: {}, required: [] },
          outputSchema: PRODUCT_SCHEMA,
          digest: digestOf({ pageUrl: snapshot.url, key: "browser.products.list", sample: products.slice(0, 5).map((p) => p.id) }),
        },
        {
          key: "browser.products.get",
          name: "قراءة منتج واحد من الصفحة",
          description: "قراءة بيانات منتج معروض على الصفحة بمعرّفه (قراءة فقط).",
          access: "READ",
          inputSchema: { type: "object", properties: { id: { type: "string", maxLength: 120 } }, required: ["id"] },
          outputSchema: SINGLE_PRODUCT_SCHEMA,
          digest: digestOf({ pageUrl: snapshot.url, key: "browser.products.get" }),
        },
      ],
      evidence,
    };
  }

  if (snapshot.text.trim().length < 40) {
    return {
      pageUrl: snapshot.url,
      available: true,
      obstacle: "UNSUPPORTED_UI",
      title,
      note: "الصفحة لا تعرض محتوى قابلًا للقراءة (قد تعتمد على JavaScript غير مكتمل)",
      capabilities: [],
      evidence,
    };
  }

  return {
    pageUrl: snapshot.url,
    available: true,
    obstacle: null,
    title,
    note: "الصفحة لا تعرض منتجات؛ يمكن قراءة نصها فقط",
    capabilities: [
      {
        key: "browser.page.read",
        name: "قراءة نص الصفحة",
        description: "قراءة النص الظاهر على الصفحة العامة (قراءة فقط، بلا إرسال نماذج).",
        access: "READ",
        inputSchema: { type: "object", properties: {}, required: [] },
        outputSchema: { type: "object", properties: { text: { type: "string", maxLength: 20_000 } }, required: ["text"] },
        digest: digestOf({ pageUrl: snapshot.url, key: "browser.page.read" }),
      },
    ],
    evidence,
  };
}
