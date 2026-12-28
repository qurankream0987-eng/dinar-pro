import express, { type Request, type Router } from "express";
import { existsSync, readFileSync } from "node:fs";
import { currentPolicy, withPolicyContact } from "./policies";
import path from "node:path";
import type { ProductFacts, PublicLink, SharePage } from "./share-pages";
import { GUEST_MARKET_COOKIE, guestDefaultMarket } from "./markets";
import { logger } from "./logger";

/**
 * Serves the built web app (artifacts/dinar/dist/public) from the API's own origin, so the
 * relative /api calls, the Origin check on writes and the SameSite=Lax session cookie all
 * see one origin. Enabled only when DINAR_WEB_DIST names that directory; mounted after /api.
 */
export function createWebFrontend(directory: string, sharePage?: (kind: "listings" | "business", id: string) => Promise<SharePage | undefined>, publicLinks?: () => Promise<PublicLink[]>): Router {
  const root = path.resolve(directory);
  const shell = path.join(root, "index.html");
  if (!existsSync(shell))
    throw new Error("DINAR_WEB_DIST must point at a built web app containing index.html.");

  const router = express.Router();
  router.use(
    express.static(root, {
      index: false,
      dotfiles: "ignore",
      fallthrough: true,
      setHeaders(res, filePath) {
        // Vite emits content-hashed names under assets/; everything else may change per release.
        res.setHeader(
          "Cache-Control",
          path.relative(root, filePath).startsWith(`assets${path.sep}`)
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        );
      },
    }),
  );
  // Public pages that must be readable without JavaScript (Google OAuth branding review,
  // crawlers): the home page, the privacy policy and the terms are sent with their real text
  // inside #root. The app replaces it on mount (createRoot), so the signed-in experience is
  // unchanged; the policy text comes from the same versioned registry as /policies/:key.
  const shellHtml = readFileSync(shell, "utf8");
  // Search engines: only the canonical public host is indexable, and its product and store
  // pages only while DINAR_PRODUCT_INDEXING is on (they still run on test data). Every other host (staging, the
  // Railway default domain) answers «Disallow: /» so it never competes with the real site.
  router.get("/robots.txt", (req, res) => {
    res.type("text/plain").setHeader("Cache-Control", "public, max-age=3600");
    if (req.hostname !== CANONICAL_HOST) {
      res.send("User-agent: *\nDisallow: /\n");
      return;
    }
    res.send(
      [
        "User-agent: *",
        "Allow: /$",
        "Allow: /privacy$",
        "Allow: /terms$",
        "Allow: /policies",
        "Allow: /assets/",
        "Allow: /brand/",
        "Allow: /sitemap.xml$",
        ...(productIndexing(req) ? INDEXED_PATHS.map((path) => `Allow: ${path}`) : []),
        "Disallow: /",
        "",
        `Sitemap: https://${CANONICAL_HOST}/sitemap.xml`,
        "",
      ].join("\n"),
    );
  });
  router.get("/sitemap.xml", async (req, res) => {
    if (req.hostname !== CANONICAL_HOST) {
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    const updated = currentPolicy("privacy")?.effectiveDate;
    const items = productIndexing(req) && publicLinks ? await publicLinks().catch((error: unknown) => {
      logger.error({ err: error }, "sitemap products unavailable");
      return [];
    }) : [];
    const urls: { path: string; priority: string; lastmod?: string }[] = [
      { path: "/", priority: "1.0" },
      { path: "/privacy", priority: "0.5", lastmod: updated },
      { path: "/terms", priority: "0.5", lastmod: currentPolicy("terms")?.effectiveDate },
      { path: "/policies", priority: "0.3" },
      ...items.map((item) => ({ ...item, priority: "0.7" })),
    ];
    res.type("application/xml").setHeader("Cache-Control", "public, max-age=3600");
    res.send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
        .map((url) => `  <url><loc>https://${CANONICAL_HOST}${url.path}</loc>${url.lastmod ? `<lastmod>${url.lastmod}</lastmod>` : ""}<priority>${url.priority}</priority></url>`)
        .join("\n")}\n</urlset>\n`,
    );
  });
  router.get(["/", "/privacy", "/terms"], (req, res) => {
    const page = publicPage(req.path);
    res.setHeader("Cache-Control", "no-cache");
    if (!page) return res.sendFile(shell);
    const canonicalUrl = `https://${CANONICAL_HOST}${req.path === "/" ? "/" : req.path}`;
    const imageUrl = `https://${CANONICAL_HOST}/brand/jassimai-mark.png`;
    const seoTags = [
      `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
      `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
      `<meta property="og:site_name" content="JassimAI" />`,
      `<meta property="og:image" content="${escapeHtml(imageUrl)}" />`,
      `<meta property="og:image:width" content="512" />`,
      `<meta property="og:image:height" content="512" />`,
      `<meta name="twitter:image" content="${escapeHtml(imageUrl)}" />`,
    ];
    if (req.path === "/") {
      const jsonLd = JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "Organization",
            name: "JassimAI",
            alternateName: "جاسم",
            url: `https://${CANONICAL_HOST}/`,
            logo: imageUrl,
          },
          {
            "@type": "WebSite",
            name: "JassimAI — جاسم، مساعدك الذكي",
            alternateName: "جاسم",
            url: `https://${CANONICAL_HOST}/`,
            inLanguage: "ar",
          },
        ],
      });
      seoTags.push(`<script type="application/ld+json">${jsonLd}</script>`);
    }
    res.type("html").send(
      shellHtml
        .replace(/<title>[^<]*<\/title>/u, `<title>${escapeHtml(page.title)}</title>`)
        .replace("</head>", `    ${seoTags.join("\n    ")}\n  </head>`)
        .replace('<div id="root"></div>', `<div id="root">${page.body}</div>`),
    );
  });
  // The public page of one product or store. The app draws it; the title, the description and the photo
  // are written into the page itself, because the chat apps that show a shared link run no JavaScript.
  if (sharePage)
    router.get(["/listings/:id", "/business/:id"], async (req, res) => {
      const kind = req.path.startsWith("/listings/") ? "listings" : "business";
      res.setHeader("Cache-Control", "no-cache");
      const id = String(req.params.id);
      let page: SharePage | undefined;
      try {
        page = PUBLIC_ID.test(id) ? await sharePage(kind, id) : undefined;
      } catch (error) {
        // The app still opens and reports the problem itself; the link is not declared missing.
        logger.error({ err: error }, "share page unavailable");
        return res.sendFile(shell);
      }
      // A first visit through a link opens in the item's own market; a market the visitor chose is kept.
      if (page && !req.cookies?.[GUEST_MARKET_COOKIE] && page.marketId !== guestDefaultMarket())
        res.cookie(GUEST_MARKET_COOKIE, page.marketId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 30 * 86_400_000 });
      return res.status(page ? 200 : 404).type("html").send(sharedShell(shellHtml, page, req.path, productIndexing(req)));
    });
  // Client-side routes: extension-less GET/HEAD paths get the SPA shell; a missing file
  // (anything with an extension) stays a 404 instead of masquerading as the app.
  router.get(/^\/(?!api(?:\/|$))[^.]*$/, (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(shell);
  });
  return router;
}

/** The public production hostname; anything else (staging, *.up.railway.app) is not indexed. */
const CANONICAL_HOST = (process.env.PUBLIC_CANONICAL_HOST ?? "jassimai.com").trim().toLowerCase();

/**
 * DINAR_PRODUCT_INDEXING (off by default): product and store pages may appear in search engines. Works only
 * on the canonical host, and never on a staging deployment whatever the variable says.
 */
const productIndexing = (req: Request) =>
  process.env.DINAR_PRODUCT_INDEXING?.trim().toLowerCase() === "true" &&
  process.env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase() !== "staging" &&
  req.hostname === CANONICAL_HOST;
/** The pages, and what a search engine has to read to draw them. */
const INDEXED_PATHS = ["/listings/", "/business/", "/api/listings/", "/api/businesses/", "/api/storage/objects/"];

const PUBLIC_ID = /^[A-Za-z0-9_-]{1,80}$/u;
/** Where shared links and their photos live: the configured origin, never the request's own Host header. */
const publicOrigin = () => (process.env.APP_ORIGIN ?? `https://${CANONICAL_HOST}`).replace(/\/$/u, "");

/** The app's page with one item's own title, description and photo; `undefined` is the missing-item page. */
export function sharedShell(shellHtml: string, page: SharePage | undefined, pathname: string, indexed = false): string {
  const title = page ? `${page.title} — JassimAI` : "هذا الرابط غير متاح — JassimAI";
  const description = page?.description || "قد يكون العرض أُزيل أو توقف نشره في جاسم.";
  const tag = (kind: "name" | "property", key: string, value: string) => `<meta ${kind}="${key}" content="${escapeHtml(value)}" />`;
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    tag("name", "description", description),
    // Out of search engines until the switch is on: products and stores still run on test data.
    ...(page && indexed
      ? [tag("name", "robots", "index, follow, max-image-preview:large"), `<link rel="canonical" href="${escapeHtml(canonical(page.path))}" />`, ...(page.product ? [productData(page.product, canonical(page.path))] : [])]
      : [tag("name", "robots", "noindex")]),
    tag("property", "og:type", "website"),
    tag("property", "og:site_name", "JassimAI"),
    tag("property", "og:locale", "ar_AR"),
    tag("property", "og:title", title),
    tag("property", "og:description", description),
    tag("property", "og:url", `${publicOrigin()}${pathname}`),
    ...(page?.imagePath ? [tag("property", "og:image", `${publicOrigin()}${page.imagePath}`), tag("property", "og:image:alt", page.title)] : []),
    tag("name", "twitter:card", page?.imagePath ? "summary_large_image" : "summary"),
  ].join("\n    ");
  const body = `<main dir="rtl" lang="ar"><h1>${escapeHtml(page?.title ?? "هذا الرابط غير متاح")}</h1><p>${escapeHtml(description)}</p><p><a href="/">الصفحة الرئيسية</a></p></main>`;
  return shellHtml
    .replace(/<title>[^<]*<\/title>\s*/u, "")
    .replace(/<meta (?:name="(?:description|robots|twitter:[a-z]+)"|property="og:[a-z:_]+")[^>]*>\s*/gu, "")
    .replace("</head>", () => `${head}\n  </head>`)
    .replace('<div id="root"></div>', () => `<div id="root">${body}</div>`);
}

const canonical = (pathname: string) => `https://${CANONICAL_HOST}${pathname}`;

/** schema.org Product and its Offer: only what the page itself shows. No rating is ever claimed. */
function productData(item: ProductFacts, url: string): string {
  const data = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: item.name,
    sku: item.id,
    url,
    ...(item.description ? { description: item.description.slice(0, 5_000) } : {}),
    ...(item.imagePaths.length ? { image: item.imagePaths.map(canonical) } : {}),
    ...(item.brand ? { brand: { "@type": "Brand", name: item.brand } } : {}),
    offers: {
      "@type": "Offer",
      url,
      price: item.price,
      priceCurrency: item.currency,
      availability: `https://schema.org/${item.inStock ? "InStock" : "OutOfStock"}`,
      ...(item.condition ? { itemCondition: `https://schema.org/${item.condition === "NEW" ? "NewCondition" : "UsedCondition"}` } : {}),
      seller: { "@type": item.seller.business ? "Organization" : "Person", name: item.seller.name },
    },
  };
  // Seller text cannot close the script element.
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</gu, "\\u003c")}</script>`;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/gu, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

const LEGAL_LINKS = '<nav aria-label="روابط قانونية"><a href="/privacy">سياسة الخصوصية</a> · <a href="/terms">شروط الاستخدام</a> · <a href="/policies">كل السياسات</a></nav>';

/** Server-rendered text for the public pages; only fixed copy and the published policy registry. */
export function publicPage(pathname: string): { title: string; body: string } | undefined {
  if (pathname === "/") {
    return {
      title: "JassimAI — جاسم، مساعدك الذكي",
      body: [
        '<main dir="rtl" lang="ar">',
        "<h1>JassimAI — جاسم، مساعدك الذكي</h1>",
        "<p>جاسم مساعد ذكي بالعربية يجيب عن أسئلتك العامة، ويساعدك في البيع والشراء داخل سوق JassimAI: تصف ما تريد بيعه فيجهّز لك إعلانًا تراجعه قبل نشره، وتبحث عمّا تريد شراءه فيعرض لك العروض المنشورة ويقارن بينها.</p>",
        "<ul>",
        "<li>محادثة عامة بالعربية الفصحى واللهجات.</li>",
        "<li>البيع: مسودة إعلان من كلامك، لا تُنشر إلا بعد تأكيدك.</li>",
        "<li>الشراء: بحث ومقارنة وسلة، ولا يُنشأ طلب إلا بعد مراجعتك.</li>",
        "<li>للتجار: إدارة المنتجات والطلبات وأرقام المبيعات من سجلاتك.</li>",
        "</ul>",
        "<p>في النسخة الحالية يتم الدفع مباشرة بين المشتري والبائع، ولا يجمع JassimAI المدفوعات.</p>",
        '<p><a href="/login">تسجيل الدخول</a> · <a href="/register">إنشاء حساب</a></p>',
        LEGAL_LINKS,
        "</main>",
      ].join(""),
    };
  }
  const key = pathname === "/privacy" ? "privacy" : pathname === "/terms" ? "terms" : undefined;
  const current = key ? currentPolicy(key) : undefined;
  if (!current) return undefined;
  const policy = withPolicyContact(current);
  return {
    title: `${policy.titleAr} — JassimAI`,
    body: [
      '<main dir="rtl" lang="ar">',
      `<h1>${escapeHtml(policy.titleAr)}</h1>`,
      `<p>${escapeHtml(policy.summaryAr)}</p>`,
      `<p>النسخة ${escapeHtml(policy.version)} — سارية من ${escapeHtml(policy.effectiveDate)}</p>`,
      ...policy.sections.map((section) => `<section><h2>${escapeHtml(section.heading)}</h2><p>${escapeHtml(section.body).replaceAll("\n", "<br>")}</p></section>`),
      '<p><a href="/">الصفحة الرئيسية</a></p>',
      LEGAL_LINKS,
      "</main>",
    ].join(""),
  };
}
