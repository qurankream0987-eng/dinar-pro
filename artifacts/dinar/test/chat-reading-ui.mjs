// Run by api-server/test/chat-reading-browser-journey.test.ts.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const { READ_WEB: web, READ_COOKIE: cookie, READ_WORD: word } = process.env;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const checks = [];
const open = async (signedIn) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, locale: "ar" });
  if (signedIn) {
    const [name, ...value] = cookie.split("=");
    await context.addCookies([{ name, value: value.join("="), url: web }]);
  }
  const page = await context.newPage();
  await page.goto(web, { waitUntil: "domcontentloaded" });
  await page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
  return page;
};
const send = async (page, text) => {
  await page.getByTestId("input-ai-composer").fill(text);
  await page.getByTestId("button-send-ai-message").click();
};
const answer = (page) => page.locator('[data-testid^="message-assistant-"]').last();
const finished = (page) => page.waitForFunction(() => { const all = document.querySelectorAll('[data-testid^="message-assistant-"]'); const last = all[all.length - 1]; return last?.getAttribute("data-stream-state") === "complete" && last.textContent.includes("الفقرة 14"); }, undefined, { timeout: 60_000 });

try {
  const member = await open(true);
  await send(member, `شو بتنصحني أشتري كاميرا ${word}؟`);
  const card = answer(member).locator(".dinar-action-group").first();
  await card.waitFor({ timeout: 30_000 });
  assert.equal(await answer(member).getAttribute("data-stream-state"), "streaming", "the offer is on the screen while the advice is written");
  await answer(member).getByText("الفقرة 1:").waitFor();
  const order = () => answer(member).evaluate((turn) => {
    const words = turn.querySelector(".ai-assistant-text");
    const group = turn.querySelector(".dinar-action-group");
    return Boolean(group.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert.equal(await order(), true, "the words are written under the offer");
  await finished(member);
  assert.equal(await order(), true, "the finished answer keeps its order");
  await member.reload(); await finished(member);
  assert.equal(await order(), true, "and so does the reloaded one");
  checks.push("member: offer first, advice written under it, same after reload");

  const visitor = await open(false);
  await send(visitor, "كيف أختار كاميرا للسفر؟");
  await answer(visitor).getByText("الفقرة 1:").waitFor({ timeout: 30_000 });
  assert.equal(await answer(visitor).getAttribute("data-stream-state"), "streaming", "a visitor reads the first words before the last");
  await finished(visitor);
  assert.equal(await visitor.locator('[data-testid^="message-assistant-"]').count(), 1, "one answer, not a draft and an answer");
  checks.push("visitor: words appear while they are written, then one final answer");
  console.log(JSON.stringify(checks));
} finally { await browser.close(); }
