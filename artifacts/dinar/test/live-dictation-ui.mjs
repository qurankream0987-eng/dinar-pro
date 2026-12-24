/** Recording in the composer: words appear while speaking, stop keeps them, send while recording sends them all, and the fallback. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

const { LD_WEB_BASE: webBase, LD_API_ORIGIN: apiOrigin, LD_COOKIE: cookie, LD_RESULT_PATH: resultPath, LD_SHOT: shot } = process.env;
const recorder = createRecorder(webBase, apiOrigin);
const checks = [];
let failure;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
try {
  const user = await openUser(browser, { webBase, apiOrigin, cookie, label: "dictation", recorder });
  const page = user.page;
  await user.context.grantPermissions(["microphone"], { origin: webBase });
  const whole = [];
  await page.route("**/api/ai/voice-transcription", (route) => { whole.push(1); return route.fulfill({ json: { transcript: "الطريقة المعتادة" } }); });
  await page.goto("/");
  const box = page.locator("textarea").first();
  await box.waitFor({ state: "visible", timeout: 45_000 });
  await box.fill("مرحبا");
  const text = (wanted) => page.waitForFunction((value) => document.querySelector("textarea")?.value === value, wanted, { timeout: 15_000 });

  await page.getByLabel("بدء التسجيل الصوتي").click();
  await text("مرحبا بدي");
  await text("مرحبا بدي غسالة");
  assert.equal(await page.getByLabel("إيقاف التسجيل الصوتي").count(), 1);
  if (shot) await page.screenshot({ path: shot });
  checks.push("words appear in the box while the recording runs, after what was typed");
  await page.getByLabel("إيقاف التسجيل الصوتي").click();
  await text("مرحبا بدي غسالة مستعملة");
  await page.getByLabel("بدء التسجيل الصوتي").waitFor();
  assert.equal(whole.length, 0);
  checks.push("stopping adds the last words, for review, without a second transcription");

  await box.fill("");
  const sent = page.waitForRequest((request) => request.method() === "POST" && (request.postData() ?? "").includes("بدي غسالة مستعملة"));
  await page.getByLabel("بدء التسجيل الصوتي").click();
  await text("بدي غسالة");
  await page.getByTestId("button-send-ai-message").click();
  await sent;
  checks.push("sending while recording sends the message with its last words");

  await page.route("**/api/ai/voice-dictation*", (route) => route.fulfill({ status: 503, json: {} }));
  await page.waitForFunction(() => !document.querySelector('[aria-label="بدء التسجيل الصوتي"]')?.disabled, null, { timeout: 30_000 });
  await page.getByLabel("بدء التسجيل الصوتي").click();
  await page.waitForTimeout(1_200);
  await page.getByLabel("إيقاف التسجيل الصوتي").click();
  await text("الطريقة المعتادة");
  assert.equal(whole.length, 1);
  checks.push("when the live way fails, the whole recording is sent as before");
} catch (error) {
  failure = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
} finally {
  writeFileSync(resultPath, JSON.stringify({ checks, failure, pageErrors: recorder.pageErrors, externalRequests: recorder.externalRequests }));
  await browser.close();
}
