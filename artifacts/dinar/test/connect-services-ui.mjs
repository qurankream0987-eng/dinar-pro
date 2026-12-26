import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/** The owner's own taps, all in the conversation: a company with a system, then an office without one. */
const env = process.env;
const [webBase, apiOrigin] = [env.CS_WEB_BASE, env.CS_API_ORIGIN];
const recorder = createRecorder(webBase, apiOrigin);
const steps = [];
const pages = {};
let failure = null;
let browser;

async function approve(cookie) {
  const call = async (path, body) => {
    const response = await fetch(`${apiOrigin}/api${path}`, { method: body ? "POST" : "GET", headers: { cookie, origin: apiOrigin, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.ok(response.ok, `${path}: ${response.status}`);
    return response.json();
  };
  const queue = (await call("/admin/connect/review")).integrations.filter((item) => item.status === "PENDING_REVIEW");
  assert.equal(queue.length, 1, JSON.stringify(queue));
  assert.equal(queue[0].mode, "LIVE");
  await call(`/admin/connect/integrations/${queue[0].id}/review`, { decision: "APPROVE", expectedRevision: queue[0].revision, reason: "Reviewed in the disposable journey" });
}

try {
  browser = await chromium.launch({ executablePath: env.DINAR_CHROMIUM || env.CHROMIUM_PATH || undefined });
  const owner = await openUser(browser, { webBase, apiOrigin, cookie: env.CS_OWNER, label: "company", recorder });
  const page = (pages.company = owner.page);
  const shot = (target, name) => target.screenshot({ path: `${env.CS_SHOTS}/${name}.png` });

  // Before a site is proven, the first step is its link, here in the chat and not on a page.
  const starter = await openUser(browser, { webBase, apiOrigin, cookie: env.CS_STARTER, label: "starter", recorder });
  pages.starter = starter.page;
  await starter.newConversation();
  await starter.say("عندي شركة توصيل وأريد أربطها بجاسم");
  const intro = starter.page.getByTestId("connect-service-intro").last();
  await intro.waitFor();
  await intro.getByTestId("connect-service-link").waitFor();
  assert.equal(await starter.page.locator('a[href*="/connect"]').count(), 0, "no way out to a page");
  await starter.widths("the company's first step", intro, [320, 390]);
  await shot(starter.page, "1-chat");

  // A company with a proven site gets its services card with the same words.
  await owner.newConversation();
  await owner.say("عندي شركة توصيل وأريد أربطها بجاسم");
  const add = page.getByTestId("connect-services");
  await add.waitFor({ timeout: 45_000 });
  await owner.widths("add a service", add, [320, 390, 1280]);
  await page.getByTestId("connect-service-name").fill("توصيل الطرود");
  await page.getByTestId("connect-service-endpoint").fill(`https://${env.CS_HOST}/v1`);
  await shot(add, "2-add-service");
  await page.getByTestId("connect-service-submit").click();
  await page.getByText("بانتظار مراجعة جاسم.").waitFor();
  steps.push("the company sent its service for review");
  await approve(env.CS_ADMIN);
  await page.getByTestId("connect-services-refresh").click();
  const panel = page.getByTestId("connect-service-tools");
  await panel.waitFor({ timeout: 45_000 });
  const ready = () => panel.getByTestId("connect-service-state").getAttribute("data-ready");
  assert.equal(await ready(), "false");
  await page.getByTestId("connect-service-key").fill("wrong-key");
  await page.getByTestId("connect-service-key-save").click();
  await panel.getByText("حُفظ المفتاح مشفّرًا.").waitFor();
  assert.equal(await page.getByTestId("connect-service-key").inputValue(), "", "the key does not stay on the page");
  await page.getByTestId("connect-service-discover").click();
  await panel.getByText("الجديد: 3.").waitFor();
  assert.equal(await panel.locator('[data-testid="connect-service-tool"][data-open="true"]').count(), 0, "reading opens nothing");
  for (const name of ["deliveryQuote", "trackShipment", "createShipment"]) {
    await page.getByTestId(`connect-service-open-${name}`).click();
    await panel.locator('[data-testid="connect-service-tool"][data-open="true"]').filter({ hasText: name }).waitFor();
  }
  assert.match(await panel.locator('[data-testid="connect-service-tool"]').filter({ hasText: "createShipment" }).innerText(), /(?=.*deliveryAddress)(?=.*customerPhone)/u, "the consent names what is sent");
  await owner.widths("the company's services", panel, [320, 390, 1280]);
  await page.getByTestId("connect-service-kind").selectOption("DELIVERY");
  await panel.getByText("حُفظ نوع الخدمة.").waitFor();
  const probe = async () => {
    await panel.locator('[data-testid^="connect-service-probe-"]').first().fill("عمان");
    await page.getByTestId("connect-service-verify").click();
  };
  await probe();
  await panel.getByText("لم يقبل نظامك الاتصال.").waitFor();
  assert.equal(await ready(), "false", "a refused key never counts");
  await page.getByTestId("connect-service-key").fill("sahm-key-1");
  await page.getByTestId("connect-service-key-save").click();
  await panel.getByText("حُفظ المفتاح مشفّرًا.").waitFor();
  await shot(panel, "3-services");
  await probe();
  await panel.getByText("نجح الاتصال بنظامك.").waitFor();
  assert.equal(await ready(), "true");
  await shot(panel, "4-ready");
  assert.equal(new URL(page.url()).pathname.includes("connect"), false, "the company never left the conversation");
  steps.push("the company connected its system, consented and tried it");

  // No system: requests arrive by link.
  const office = await openUser(browser, { webBase, apiOrigin, cookie: env.CS_KIOSK, label: "office", recorder });
  const desk = (pages.office = office.page);
  await office.newConversation();
  await office.say("خدمات شركتي");
  await desk.getByTestId("connect-service-no-system").check();
  await desk.getByTestId("connect-service-name").fill("توصيل بالدراجة");
  await desk.getByTestId("connect-service-submit").click();
  await desk.getByText("بانتظار مراجعة جاسم.").waitFor();
  await approve(env.CS_ADMIN);
  await desk.reload();
  await desk.getByTestId("connect-service-manual").click();
  const href = await desk.getByTestId("connect-service-manual-link").getAttribute("href");
  const trial = (pages.trial = await office.context.newPage());
  await trial.goto(href);
  await trial.getByRole("button", { name: "قبول" }).click();
  await trial.getByText("قبل النشاط طلبك").first().waitFor().catch(() => undefined);
  await desk.getByTestId("connect-service-refresh").click();
  await desk.getByText("الاستقبال بالرابط مفعّل.").waitFor();
  await desk.getByTestId("connect-service-open-placeRequest").click();
  await desk.locator('[data-testid="connect-service-tool"][data-open="true"]').waitFor();
  await desk.getByTestId("connect-service-kind").selectOption("DELIVERY");
  await desk.getByText("حُفظ نوع الخدمة.").waitFor();
  assert.equal(await desk.getByTestId("connect-service-state").getAttribute("data-ready"), "true");
  await office.widths("an office without a system", desk.getByTestId("connect-service-tools"), [320, 390]);
  await shot(desk.getByTestId("connect-service-tools"), "5-office");
  steps.push("an office without a system takes requests by link");
  // The old page only points back to the conversation.
  await desk.goto("/connect");
  await desk.getByTestId("connect-services-in-chat").waitFor({ timeout: 45_000 });
  assert.equal(await desk.getByTestId("connect-service-submit").count() + await desk.getByTestId("connect-service-tools").count(), 0);
} catch (error) {
  failure = String(error?.stack ?? error).slice(0, 2000);
  for (const [label, target] of Object.entries(pages)) await target.screenshot({ path: `${env.CS_SHOTS}/failure-${label}.png` }).catch(() => {});
} finally {
  await browser?.close();
  writeFileSync(`${env.CS_SHOTS}/result.json`, JSON.stringify({ steps, failure, said: recorder.steps, checks: recorder.checks, pageErrors: recorder.pageErrors, externalRequests: recorder.externalRequests, modelFallbacks: recorder.modelFallbacks, consoleErrors: recorder.consoleErrors }, null, 2));
}
process.exit(failure ? 1 : 0);
