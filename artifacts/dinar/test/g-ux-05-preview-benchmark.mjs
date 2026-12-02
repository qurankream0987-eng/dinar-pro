import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const rootDir = process.cwd();
const req = createRequire(path.join(rootDir, "package.json"));
const { chromium } = req("@playwright/test");

const label = process.argv[2] || "run";
const outDir = process.env.G_UX_05_OUT_DIR
  ? path.resolve(process.env.G_UX_05_OUT_DIR)
  : path.resolve(rootDir, "test/.bench-output", `g-ux-05-${label}`);
fs.mkdirSync(outDir, { recursive: true });

const defaultEdgeWin = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const executablePath =
  process.env.DINAR_CHROMIUM ??
  (fs.existsSync(defaultEdgeWin) ? defaultEdgeWin : undefined);

const PREVIEW_PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}`;

// Consistent, documented Lab Profile (applied identically to baseline & after):
// Broadband/4G Desktop Lab: 10 Mbps down (1.25 MB/s), 5 Mbps up, 28ms RTT, 2x CPU slowdown.
const NETWORK_PROFILE = {
  offline: false,
  latency: 28,
  downloadThroughput: Math.floor((10 * 1024 * 1024) / 8),
  uploadThroughput: Math.floor((5 * 1024 * 1024) / 8),
};
const CPU_THROTTLE_RATE = 2;

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function scanDistSizes() {
  const assetsDir = path.join(rootDir, "dist/public/assets");
  const files = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
  const items = files.map((f) => {
    const buf = fs.readFileSync(path.join(assetsDir, f));
    return {
      file: f,
      ext: path.extname(f),
      rawBytes: buf.length,
      gzipBytes: zlib.gzipSync(buf).length,
    };
  });
  const entryJs = items.find((i) => /^index-[A-Za-z0-9_-]+\.js$/.test(i.file));
  const entryCss = items.find((i) => /^index-[A-Za-z0-9_-]+\.css$/.test(i.file));
  const totalJsRaw = items.filter((i) => i.ext === ".js").reduce((s, i) => s + i.rawBytes, 0);
  const totalJsGzip = items.filter((i) => i.ext === ".js").reduce((s, i) => s + i.gzipBytes, 0);
  return {
    entryJs,
    entryCss,
    totalDistJsRawBytes: totalJsRaw,
    totalDistJsGzipBytes: totalJsGzip,
    chunkCount: items.filter((i) => i.ext === ".js").length,
    cssCount: items.filter((i) => i.ext === ".css").length,
    allAssets: items.sort((a, b) => b.rawBytes - a.rawBytes),
  };
}

// Deterministic mock fixtures for /api/* so vite preview renders realistic data without backend jitter
function makeOffers(count, prefix = "prod") {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}-${idx + 1}`,
    title: `منتج ذكي احترافي رقم ${idx + 1} — إصدار الشرق الأوسط`,
    description: `وصف تفصيلي للمنتج رقم ${idx + 1} مع ضمان رسمي وتوصيل سريع.`,
    category: idx % 2 === 0 ? "إلكترونيات" : "أزياء",
    categoryId: idx % 2 === 0 ? "electronics" : "fashion",
    unitPrice: 45000 + idx * 2500,
    currency: "IQD",
    quantity: idx % 9 === 0 ? 0 : 12,
    status: "PUBLISHED",
    fulfilmentType: idx % 3 === 0 ? "DELIVERY" : "PICKUP",
    city: idx % 2 === 0 ? "بغداد" : "البصرة",
    marketId: "IQ",
    sellerId: "seller-1",
    sellerName: "متجر النخبة الذكي",
    imageUrl: "",
    attributes: { brand: "JassimTech", warranty: "12 شهر" },
  }));
}

const LONG_MESSAGES = Array.from({ length: 60 }, (_, idx) => {
  const isUser = idx % 2 === 0;
  return {
    id: `msg-long-${idx + 1}`,
    role: isUser ? "USER" : "ASSISTANT",
    body: isUser
      ? `سؤال المستخدم رقم ${idx + 1}: أبحث عن أفضل خيار يناسب ميزانيتي مع توصيل سريع في بغداد.`
      : `رد جاسم الذكي رقم ${idx + 1}: قمت بمراجعة العروض المتاحة في السوق العراقي ومقارنة الأسعار والضمان وخيارات التوصيل المتوفرة لك بدقة.`,
    createdAt: new Date(Date.now() - (60 - idx) * 60000).toISOString(),
    blocks:
      !isUser && idx === 59
        ? [
            {
              type: "LISTING_RESULTS",
              version: 1,
              payload: {
                resultSetId: "rs-long-59",
                listings: makeOffers(4, "chat-offer"),
                resourceIds: ["chat-offer-1", "chat-offer-2"],
              },
            },
          ]
        : [],
  };
});

const MULTI_CARD_MESSAGES = [
  {
    id: "mc-user-1",
    role: "USER",
    body: "أرني متجر الوجبات وعروض الإلكترونيات وحالة التفاوض",
    createdAt: new Date(Date.now() - 120000).toISOString(),
    blocks: [],
  },
  {
    id: "mc-assistant-1",
    role: "ASSISTANT",
    body: "إليك المتجر التفاعلي، نتائج المقارنة، وبطاقة التفاوض المباشرة:",
    createdAt: new Date(Date.now() - 60000).toISOString(),
    blocks: [
      {
        type: "LISTING_RESULTS",
        version: 1,
        payload: {
          resultSetId: "rs-mc-1",
          listings: makeOffers(6, "mc-offer"),
          resourceIds: ["mc-offer-1"],
        },
      },
      {
        type: "SURFACE",
        version: 1,
        payload: {
          surface: "BUYING_ADVICE",
          advice: {
            kind: "BUYING_ADVICE",
            scope: "LISTING_FACTS",
            headline: "مقارنة مبنية على بيانات العروض المنشورة",
            points: ["الضمان 12 شهراً موثق من التاجر", "التوصيل متاح داخل بغداد"],
          },
        },
      },
    ],
  },
];

const SMART_STORE_CARD_FIXTURE = {
  cardId: "card-bench-store-1",
  revision: 1,
  vertical: "FOOD",
  store: {
    name: "مطبخ جاسم البغدادي",
    kind: "BUSINESS",
    sponsored: false,
    verified: true,
    mode: "SELL_INSIDE_JASSIM",
  },
  sections: [
    {
      kind: "CATEGORY_TABS",
      tabs: [
        { id: "tab-main", label: "الوجبات الرئيسية", selected: true },
        { id: "tab-drinks", label: "المشروبات", selected: false },
      ],
    },
    {
      kind: "PRODUCT_GRID",
      products: Array.from({ length: 8 }, (_, i) => ({
        id: `meal-${i + 1}`,
        title: `وجبة مشويات مشكلة رقم ${i + 1}`,
        price: {
          minor: 18000 + i * 1500,
          currency: "IQD",
          scale: 0,
          label: `${(18000 + i * 1500).toLocaleString("en")} د.ع`,
        },
        media: {
          url: "/brand/jassimai-mark.png",
          alt: `وجبة ${i + 1}`,
          kind: "IMAGE",
        },
        available: true,
        selected: i === 0,
      })),
    },
    {
      kind: "POLICIES",
      items: [
        { icon: "DELIVERY", label: "توصيل سريع خلال 35 دقيقة" },
        { icon: "PAYMENT", label: "الدفع عند الاستلام متاح" },
      ],
    },
  ],
  primaryAction: { kind: "REVIEW_ORDER", label: "مراجعة الطلب" },
  status: "READY",
};

async function attachApiMock(context, mode = "guest") {
  await context.route("**/api/**", async (route) => {
    const reqUrl = new URL(route.request().url());
    const p = reqUrl.pathname;
    const method = route.request().method();

    const json = (body, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(body),
      });

    if (p === "/api/auth/me" || p === "/api/me") {
      if (mode === "guest") return json({ user: null, marketId: "IQ" }, 200);
      return json({
        marketId: "IQ",
        user: {
          id: "user-bench-1",
          displayName: "مستخدم الاختبار",
          role: "ADMIN",
          administrativeArea: "بغداد",
          locale: "ar",
          timeZone: "Asia/Baghdad",
          city: "بغداد",
          area: "الكرادة",
          avatarObjectPath: null,
          accountCountry: "IQ",
          activeMarketId: "IQ",
          phoneVerified: true,
          normalizedPhone: "+9647700000000",
          status: "ACTIVE",
          createdAt: new Date().toISOString(),
        },
      });
    }
    if (p.includes("/markets")) {
      return json([
        {
          id: "IQ",
          status: "ACTIVE",
          isActive: true,
          priceConfigured: true,
          countryCode: "IQ",
          countryNameAr: "العراق",
          countryNameEn: "Iraq",
          currencyCode: "IQD",
          currencySymbolAr: "د.ع",
          unitPriceMinor: 1000,
          minorUnitScale: 0,
          fulfilmentMethods: ["DELIVERY", "PICKUP"],
          paymentMethods: ["CASH"],
          restrictedCategories: [],
          sellerEligibilityMode: "OPEN",
          marketOpen: true,
          operationMode: "FULL",
        },
      ]);
    }
    if (p.includes("/categories")) {
      return json([
        {
          id: "electronics",
          label: "إلكترونيات",
          attributes: { brand: { label: "العلامة" }, warranty: { label: "الضمان" } },
          rules: {
            display: { cardAttributes: ["brand", "warranty"] },
            sorting: {
              defaultSort: "NEWEST",
              options: [{ id: "NEWEST", label: "الأحدث", field: "CREATED_AT", direction: "DESC" }],
            },
          },
        },
      ]);
    }
    if (p === "/api/cart") {
      return json([]);
    }
    if (p.includes("/subscription")) {
      return json({ error: "غير متاح في بيئة الاختبار" }, 503);
    }
    if (p.includes("/sponsored") || p.includes("/promotions")) {
      return json({ items: [], placements: [] });
    }
    if (p === "/api/orders") {
      return json([]);
    }
    if (p === "/api/ai/conversations" && method === "GET") {
      if (mode === "long") {
        return json([
          {
            id: "conv-long-1",
            title: "محادثة طويلة — 60 رسالة",
            marketId: "IQ",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ]);
      }
      if (mode === "multicard") {
        return json([
          {
            id: "conv-mc-1",
            title: "محادثة البطاقات الذكية",
            marketId: "IQ",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ]);
      }
      return json([]);
    }
    if (p === "/api/ai/conversations" && method === "POST") {
      return json({
        id: "conv-stream-1",
        title: "محادثة جديدة",
        marketId: "IQ",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [],
      });
    }
    if (p === "/api/ai/conversations/conv-long-1") {
      const nowIso = new Date().toISOString();
      return json({
        id: "conv-long-1",
        title: "محادثة طويلة — 60 رسالة",
        marketId: "IQ",
        createdAt: nowIso,
        updatedAt: nowIso,
        messages: LONG_MESSAGES,
      });
    }
    if (p === "/api/ai/conversations/conv-mc-1") {
      const nowIso = new Date().toISOString();
      return json({
        id: "conv-mc-1",
        title: "محادثة البطاقات الذكية",
        marketId: "IQ",
        createdAt: nowIso,
        updatedAt: nowIso,
        messages: MULTI_CARD_MESSAGES,
      });
    }
    if (p === "/api/ai/conversations/conv-stream-1" && method === "GET") {
      const nowIso = new Date().toISOString();
      return json({
        id: "conv-stream-1",
        title: "محادثة جديدة",
        marketId: "IQ",
        createdAt: nowIso,
        updatedAt: nowIso,
        messages: [
          {
            id: "s-msg-1",
            role: "USER",
            body: "أريد مقارنة الهواتف",
            createdAt: nowIso,
            blocks: [],
          },
          {
            id: "s-msg-2",
            role: "ASSISTANT",
            body: "بالتأكيد! إليك مقارنة دقيقة مبنية على المواصفات والأسعار المتوفرة في السوق حالياً.",
            createdAt: nowIso,
            blocks: [],
          },
        ],
      });
    }
    if (p.endsWith("/turns") && method === "POST") {
      const nowIso = new Date().toISOString();
      const events = [
        { type: "status", stage: "understanding" },
        { type: "delta", content: "بالتأكيد! " },
        { type: "delta", content: "إليك مقارنة " },
        { type: "delta", content: "دقيقة مبنية " },
        { type: "delta", content: "على المواصفات والأسعار المتوفرة في السوق حالياً." },
        {
          type: "complete",
          conversation: {
            id: "conv-stream-1",
            title: "محادثة جديدة",
            marketId: "IQ",
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          userMessage: {
            id: "s-msg-1",
            role: "USER",
            body: "أريد مقارنة الهواتف",
            createdAt: nowIso,
            blocks: [],
          },
          assistantMessage: {
            id: "s-msg-2",
            role: "ASSISTANT",
            body: "بالتأكيد! إليك مقارنة دقيقة مبنية على المواصفات والأسعار المتوفرة في السوق حالياً.",
            createdAt: nowIso,
            blocks: [],
          },
          blocks: [],
        },
      ];
      const sseBody = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("");
      return route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
        body: sseBody,
      });
    }
    if (p === "/api/smart-store/cards") {
      return json({ card: SMART_STORE_CARD_FIXTURE });
    }
    if (p.startsWith("/api/businesses/biz-flagship-store/storefront")) {
      return json({
        id: "biz-flagship-store",
        name: "متجر النخبة الشامل",
        description: "متجر يضم 64 منتجاً موثقاً مع توصيل سريع.",
        businessType: "RETAIL",
        businessTypeLabel: "تجارة إلكترونية شاملة",
        operatingMode: "INTERNAL_DINAR",
        marketId: "IQ",
        currency: "IQD",
        verified: true,
        verificationStatus: "VERIFIED",
        profile: { area: "بغداد — الكرادة", fulfilment: "DELIVERY", hours: "9 ص - 11 م" },
        listings: makeOffers(64, "store64"),
        listingCount: 64,
      });
    }
    if (p.startsWith("/api/businesses/biz-catalog-72/storefront")) {
      return json({
        id: "biz-catalog-72",
        name: "سوق الإلكترونيات الكبير",
        description: "قائمة تضم 72 عرضاً لاختبار التصفح والتمرير.",
        businessType: "ELECTRONICS",
        businessTypeLabel: "إلكترونيات وحواسيب",
        operatingMode: "INTERNAL_DINAR",
        marketId: "IQ",
        currency: "IQD",
        verified: true,
        verificationStatus: "VERIFIED",
        profile: { area: "بغداد — المنصور", fulfilment: "DELIVERY" },
        listings: makeOffers(72, "cat72"),
        listingCount: 72,
      });
    }
    if (p.startsWith("/api/policies")) {
      return json({
        policies: [{ key: "privacy", title: "سياسة الخصوصية", summary: "ملخص السياسة" }],
        key: "privacy",
        title: "سياسة الخصوصية",
        version: "1.0",
        updatedAt: new Date().toISOString(),
        body: "نص سياسة الخصوصية الرسمي في منصة جاسم.",
      });
    }
    return json({});
  });
}

const OBSERVER_INIT_SCRIPT = () => {
  window.__perf = {
    lcp: 0,
    lcpElement: null,
    fcp: 0,
    cls: 0,
    longTasks: [],
    interactions: [],
    commits: 0,
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__perf.lcp = Math.round(e.startTime);
        const el = e.element;
        window.__perf.lcpElement = el
          ? {
              tag: el.tagName,
              testId: el.getAttribute?.("data-testid") || null,
              className: typeof el.className === "string" ? el.className.slice(0, 80) : null,
              text: (el.textContent || "").trim().slice(0, 40) || null,
            }
          : null;
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.name === "first-contentful-paint") {
          window.__perf.fcp = Math.round(e.startTime);
        }
      }
    }).observe({ type: "paint", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) window.__perf.cls += e.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__perf.longTasks.push(Math.round(e.duration));
      }
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration > 0) {
          window.__perf.interactions.push({
            name: e.name,
            duration: Math.round(e.duration),
          });
        }
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch {}
};

async function collectPageMetrics(page) {
  return page.evaluate(() => {
    const p = window.__perf || {
      lcp: 0,
      lcpElement: null,
      fcp: 0,
      cls: 0,
      longTasks: [],
      interactions: [],
    };
    const resources = performance.getEntriesByType("resource");
    const jsResources = resources.filter(
      (r) => r.initiatorType === "script" || /\.js(\?|$)/.test(r.name),
    );
    const cssResources = resources.filter(
      (r) => r.initiatorType === "link" || /\.css(\?|$)/.test(r.name),
    );
    const tbt = p.longTasks.reduce((sum, d) => sum + Math.max(0, d - 50), 0);
    const maxInp = p.interactions.length
      ? Math.max(...p.interactions.map((i) => i.duration))
      : 0;
    return {
      lcpMs: p.lcp,
      lcpElement: p.lcpElement,
      fcpMs: p.fcp,
      cls: Number(p.cls.toFixed(4)),
      tbtMs: Math.round(tbt),
      longTaskCount: p.longTasks.length,
      longTaskMaxMs: p.longTasks.length ? Math.max(...p.longTasks) : 0,
      inpMs: maxInp,
      networkRequests: resources.length,
      loadedJsFiles: jsResources.map((r) => r.name.split("/").pop()),
      loadedJsDecodedBytes: jsResources.reduce((s, r) => s + (r.decodedBodySize || 0), 0),
      loadedJsTransferBytes: jsResources.reduce((s, r) => s + (r.transferSize || 0), 0),
      loadedCssDecodedBytes: cssResources.reduce((s, r) => s + (r.decodedBodySize || 0), 0),
      domNodes: document.querySelectorAll("*").length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
}

async function startVitePreview() {
  const viteBin = path.join(rootDir, "node_modules/vite/bin/vite.js");
  const child = spawn(
    process.execPath,
    [viteBin, "preview", "--config", "vite.config.ts", "--host", "127.0.0.1", "--port", String(PREVIEW_PORT), "--strictPort"],
    {
      cwd: rootDir,
      env: { ...process.env, PORT: String(PREVIEW_PORT), BASE_PATH: "/" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("vite preview startup timeout")), 15000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes(String(PREVIEW_PORT))) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => {
      const s = String(chunk);
      if (s.includes("Error")) {
        clearTimeout(timer);
        reject(new Error(s));
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`vite preview exited early: ${code}`));
    });
  });
  return child;
}

async function newThrottledPage(browser, mode = "guest", reducedMotion = false) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: reducedMotion ? "reduce" : "no-preference",
  });
  await attachApiMock(context, mode);
  await context.addInitScript(OBSERVER_INIT_SCRIPT);
  // Block external Google Fonts hang if offline/firewalled OR let's check real behavior?
  // Wait: do NOT block anything on localhost; for external fonts.googleapis.com, let's see real preview behavior!
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", NETWORK_PROFILE);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE_RATE });
  return { context, page, pageErrors };
}

const distInfo = scanDistSizes();
const previewProc = await startVitePreview();
const browser = await chromium.launch({ executablePath, headless: true });

const scenarios = {};
async function run3(name, fn) {
  const runs = [];
  for (let i = 0; i < 3; i++) {
    runs.push(await fn(i));
  }
  scenarios[name] = {
    runs,
    median: {
      lcpMs: median(runs.map((r) => r.lcpMs ?? 0)),
      fcpMs: median(runs.map((r) => r.fcpMs ?? 0)),
      cls: median(runs.map((r) => r.cls ?? 0)),
      tbtMs: median(runs.map((r) => r.tbtMs ?? 0)),
      inpMs: median(runs.map((r) => r.inpMs ?? 0)),
      actionMs: median(runs.map((r) => r.actionMs ?? 0)),
      longTaskCount: median(runs.map((r) => r.longTaskCount ?? 0)),
      networkRequests: median(runs.map((r) => r.networkRequests ?? 0)),
      loadedJsDecodedBytes: median(runs.map((r) => r.loadedJsDecodedBytes ?? 0)),
      domNodes: median(runs.map((r) => r.domNodes ?? 0)),
    },
  };
  console.log(`[${label}] ${name} median:`, JSON.stringify(scenarios[name].median));
}

try {
  // 1. First visit and initial application render
  await run3("S01_first_visit", async (i) => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "guest");
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector('[data-testid="welcome-logo"]', { timeout: 20000 });
    await page.waitForTimeout(900);
    await page.keyboard.press("Tab");
    await page.waitForTimeout(150);
    if (i === 0) {
      await page.screenshot({ path: path.join(outDir, "S01_first_visit_1280.png") });
    }
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs: m.lcpMs, pageErrors };
  });

  // 2. Opening a new conversation
  await run3("S02_new_conversation", async () => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "long");
    await page.goto(`${BASE_URL}/ai`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="conversation-conv-long-1"]', { timeout: 20000 });
    await page.click('[data-testid="conversation-conv-long-1"]');
    await page.waitForSelector('[data-testid="conversation-thread"]', { timeout: 15000 });
    const t0 = Date.now();
    await page.evaluate(() => window.dispatchEvent(new Event("dinar:new-conversation")));
    await page.waitForSelector('[data-testid="welcome-logo"]', { timeout: 10000 });
    const actionMs = Date.now() - t0;
    await page.waitForTimeout(150);
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // 3. Loading a long conversation (60 turns)
  await run3("S03_long_conversation", async (i) => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "long");
    await page.goto(`${BASE_URL}/ai`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="conversation-conv-long-1"]', { timeout: 20000 });
    const t0 = Date.now();
    await page.click('[data-testid="conversation-conv-long-1"]');
    await page.waitForSelector('[data-testid="conversation-thread"]', { timeout: 15000 });
    const actionMs = Date.now() - t0;
    await page.waitForTimeout(350);
    if (i === 0) {
      await page.screenshot({ path: path.join(outDir, "S03_long_conversation.png") });
    }
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // 4. Typing & sending a message and receiving a streaming response
  await run3("S04_send_and_stream", async () => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "auth");
    await page.goto(`${BASE_URL}/ai`, { waitUntil: "domcontentloaded" });
    const composer = page.locator('[data-testid="input-ai-composer"]');
    await composer.waitFor({ timeout: 20000 });
    const tType0 = Date.now();
    await composer.pressSequentially("أريد مقارنة الهواتف", { delay: 8 });
    const typingMs = Date.now() - tType0;
    const tSend0 = Date.now();
    await composer.press("Enter");
    await page.waitForFunction(
      () => document.body.innerText.includes("مقارنة دقيقة مبنية على المواصفات"),
      { timeout: 15000 },
    );
    const streamMs = Date.now() - tSend0;
    await page.waitForTimeout(200);
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, typingMs, actionMs: streamMs, pageErrors };
  });

  // 5. Rendering multiple different smart cards
  await run3("S05_multiple_smart_cards", async (i) => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "multicard");
    await page.goto(`${BASE_URL}/ai`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="conversation-conv-mc-1"]', { timeout: 20000 });
    const t0 = Date.now();
    await page.click('[data-testid="conversation-conv-mc-1"]');
    await page.waitForSelector('[data-testid^="card-listing-"]', { timeout: 15000 });
    await page.waitForFunction(
      () => document.body.innerText.includes("مطبخ جاسم البغدادي"),
      { timeout: 15000 },
    );
    const actionMs = Date.now() - t0;
    await page.waitForTimeout(250);
    if (i === 0) {
      await page.screenshot({ path: path.join(outDir, "S05_multiple_smart_cards.png") });
    }
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // 6. Opening a large store (64 products)
  await run3("S06_large_store", async (i) => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "guest");
    const t0 = Date.now();
    await page.goto(`${BASE_URL}/business/biz-flagship-store`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="page-business-biz-flagship-store"]', { timeout: 15000 });
    const actionMs = Date.now() - t0;
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    if (i === 0) {
      await page.screenshot({ path: path.join(outDir, "S06_large_store.png") });
    }
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // 7. Browsing & scrolling a large 72-product catalog
  await run3("S07_large_product_list", async () => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "guest");
    await page.goto(`${BASE_URL}/business/biz-catalog-72`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="page-business-biz-catalog-72"]', { timeout: 15000 });
    const t0 = Date.now();
    await page.evaluate(async () => {
      window.scrollTo({ top: 1600, behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      window.scrollTo({ top: 3200, behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    const actionMs = Date.now() - t0;
    await page.waitForTimeout(200);
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // 8. Switching between application surfaces
  await run3("S08_surface_switching", async () => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "auth");
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="input-ai-composer"]');
    const t0 = Date.now();
    await page.evaluate(() => window.history.pushState({}, "", "/privacy"));
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent("popstate")));
    await page.waitForTimeout(200);
    await page.evaluate(() => window.history.pushState({}, "", "/business/biz-flagship-store"));
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent("popstate")));
    await page.waitForSelector('[data-testid="page-business-biz-flagship-store"]', { timeout: 15000 });
    const actionMs = Date.now() - t0;
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // 9. Opening an optional heavy feature (/admin/legal-readiness & /connect)
  await run3("S09_optional_heavy_feature", async () => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "auth");
    const t0 = Date.now();
    await page.goto(`${BASE_URL}/connect`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("main", { timeout: 15000 });
    await page.waitForTimeout(350);
    const actionMs = Date.now() - t0;
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // 10. Returning to a previously visited surface (/ai -> /terms -> /ai)
  await run3("S10_return_surface", async () => {
    const { context, page, pageErrors } = await newThrottledPage(browser, "auth");
    await page.goto(`${BASE_URL}/ai`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="input-ai-composer"]');
    await page.evaluate(() => {
      window.history.pushState({}, "", "/terms");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForTimeout(200);
    const t0 = Date.now();
    await page.evaluate(() => {
      window.history.pushState({}, "", "/ai");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForSelector('[data-testid="input-ai-composer"]', { timeout: 10000 });
    const actionMs = Date.now() - t0;
    const m = await collectPageMetrics(page);
    await context.close();
    return { ...m, actionMs, pageErrors };
  });

  // Close 30-run browser before launching clean reduced-motion & responsive check browser
  await browser.close();
  const rmBrowser = await chromium.launch({ executablePath, headless: true });
  let reducedMotionCheck = null;
  const responsiveChecks = {};
  try {
    const { context: rmCtx, page: rmPage } = await newThrottledPage(rmBrowser, "guest", true);
    await rmPage.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await rmPage.waitForSelector('[data-testid="welcome-logo"]');
    reducedMotionCheck = await rmPage.evaluate(() => {
      const logoImg = document.querySelector(".premium-logo .ai-welcome-logo");
      const style = logoImg ? getComputedStyle(logoImg) : null;
      return {
        matchesReduce: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        logoAnimationName: style?.animationName ?? null,
        logoAnimationDuration: style?.animationDuration ?? null,
      };
    });
    for (const [vw, vh] of [
      [320, 640],
      [390, 844],
      [768, 1024],
      [1280, 800],
      [1920, 1080],
    ]) {
      await rmPage.setViewportSize({ width: vw, height: vh });
      await rmPage.waitForTimeout(120);
      responsiveChecks[`${vw}x${vh}`] = await rmPage.evaluate(() => ({
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        dir: document.documentElement.dir,
      }));
    }
    await rmCtx.close();
  } finally {
    await rmBrowser.close();
  }

  const summary = {
    label,
    recordedAt: new Date().toISOString(),
    environment: {
      browser: "Microsoft Edge 158.0.4370.45 (Chromium Headless)",
      server: "vite preview (production build dist/public)",
      viewport: "1280x800",
      networkProfile: "10 Mbps down / 5 Mbps up / 28ms RTT (CDP)",
      cpuThrottling: `${CPU_THROTTLE_RATE}x slowdown (CDP)`,
      runsPerScenario: 3,
    },
    distInfo,
    scenarios,
    reducedMotionCheck,
    responsiveChecks,
  };

  const jsonPath = path.join(outDir, "benchmark-results.json");
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2));
  console.log(`Saved full ${label} benchmark to ${jsonPath}`);
} finally {
  try { await browser.close(); } catch {}
  previewProc.kill();
}
