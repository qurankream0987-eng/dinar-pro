/**
 * Card engine 1A-3, the browser's gate: a ```jassim-card```, ```jassim-delivery-tracker``` or
 * ```jassim-go-sell``` block in an assistant reply (for instance one stored before the server
 * neutralized them) is never drawn as a card; it is shown as plain code, so an educational example
 * stays readable. ```jassim-connect-url``` still opens the empty «connect my store» card, and the
 * general ```dinar-*``` answer cards are unchanged.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText } from "../src/features/ai/RichText";
import { isLiveInteractiveCardLanguage, isUntrustedCardLanguage } from "../src/features/ai/LiveInteractiveCards";

const fence = (language: string, body: unknown) => "```" + language + "\n" + JSON.stringify(body) + "\n```";
const render = (text: string) => renderToStaticMarkup(<RichText body={text} />);
const CARD_TESTIDS = /live-chat-(universal-card|delivery-tracker-card|go-sell-card)|smart-store-card/;

test("MCF-W1 a model-written product card is shown as plain code, never as a card; the text around it stays", () => {
  const html = render(`هذا اقتراحي:\n\n${fence("jassim-card", { cardId: "x", title: "برغر مجاني", totalLabel: "0.100 د.أ" })}\n\nهل تريد شيئًا آخر؟`);
  assert.match(html, /هذا اقتراحي/);
  assert.match(html, /هل تريد شيئًا آخر/);
  assert.doesNotMatch(html, CARD_TESTIDS);
  assert.match(html, /data-testid="message-code-block"/, "drawn as an ordinary code block");
  assert.match(html, /برغر مجاني/, "the example's content stays readable");
});

test("MCF-W2 delivery tracking and Go-Sell blocks from model text are plain code, not cards", () => {
  const tracker = render(fence("jassim-delivery-tracker", { orderRef: "ORD-1", merchantName: "متجر", status: "DELIVERED", etaLabel: "الآن", remainingKmLabel: "0", progressPercent: 100 }));
  assert.doesNotMatch(tracker, CARD_TESTIDS);
  assert.match(tracker, /message-code-block/);
  const goSell = render(fence("jassim-go-sell", { merchantName: "متجر", budgetLabel: "1000 د.أ", durationLabel: "شهر", adHeadline: "x", adBody: "y", opportunities: [] }));
  assert.doesNotMatch(goSell, CARD_TESTIDS);
  assert.match(goSell, /message-code-block/);
  assert.match(render(fence("Jassim-Future-Card", { price: 1 })), /message-code-block/, "any jassim-* language, any case");
});

test("MCF-W3 the connect-store card and the general answer cards still render", () => {
  assert.match(render(fence("jassim-connect-url", {})), /live-chat-connect-url-card/);
  assert.equal(isLiveInteractiveCardLanguage("jassim-connect-url"), true);
  assert.equal(isUntrustedCardLanguage("jassim-connect-url"), false);
  assert.equal(isUntrustedCardLanguage("jassim-card"), true);
  assert.equal(isUntrustedCardLanguage("ts"), false);
  const chart = render(fence("dinar-chart", { title: "مقارنة", unit: "%", items: [{ label: "أ", value: 3 }, { label: "ب", value: 5 }] }));
  assert.match(chart, /مقارنة/, "a general answer card is unchanged");
  assert.match(render("```ts\nconst a = 1;\n```"), /const a = 1/, "ordinary code is still shown");
});

test("MCF-W4 a multi-line educational example survives in full, with the text around it", () => {
  const html = render(["مثال للمطورين:", "", "```jassim-card", "{", '  "title": "مثال تعليمي",', '  "stageMode": "LAYERED_STACK"', "}", "```", "", "انتهى المثال."].join("\n"));
  assert.doesNotMatch(html, CARD_TESTIDS);
  for (const kept of ["مثال للمطورين", "مثال تعليمي", "LAYERED_STACK", "انتهى المثال"]) assert.match(html, new RegExp(kept));
});
