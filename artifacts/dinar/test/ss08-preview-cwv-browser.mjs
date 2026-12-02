import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const distDir = path.resolve(process.cwd(), "dist/public");
const executablePath =
  process.env.DINAR_CHROMIUM ??
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

const server = http.createServer((req, res) => {
  const reqPath = (req.url ?? "/").split("?")[0];
  let filePath = path.join(distDir, reqPath === "/" ? "index.html" : reqPath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, "index.html");
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/`;

try {
  const browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  await page.addInitScript(() => {
    window.__cwv = { lcp: 0, cls: 0, fcp: 0 };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__cwv.lcp = Math.round(e.startTime);
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cwv.cls += e.value;
    }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.name === "first-contentful-paint") window.__cwv.fcp = Math.round(e.startTime);
      }
    }).observe({ type: "paint", buffered: true });
  });

  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(1000);

  const t0 = Date.now();
  await page.keyboard.press("Tab");
  const inpProxyMs = Date.now() - t0;

  const metrics = await page.evaluate(() => ({
    ...window.__cwv,
    overflow1280: document.documentElement.scrollWidth > window.innerWidth,
    hasMain: Boolean(document.querySelector("main")),
    dir: document.documentElement.dir || document.body.dir || "rtl",
  }));

  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(300);
  const overflow320 = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );

  console.log(
    JSON.stringify({
      browser: "Microsoft Edge 158.0.4370.45",
      target: "dist/public production bundle preview",
      ...metrics,
      inpProxyMs,
      overflow320,
      pageErrors,
    }),
  );

  await browser.close();
  if (pageErrors.length > 0 || metrics.overflow1280 || overflow320) process.exit(1);
} finally {
  server.close();
}
