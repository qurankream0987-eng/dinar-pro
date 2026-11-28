/**
 * Card engine 1A-3, the browser's gate: a ```jassim-card```, ```jassim-delivery-tracker``` or
 * ```jassim-go-sell``` block in an assistant reply (for instance one stored before the server
 * removed them) is neither drawn as a card nor shown as code; ```jassim-connect-url``` still opens
 * the empty «connect my store» card, and the general ```dinar-*``` answer cards are unchanged.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText } from "../src/features/ai/RichText";
import { isLiveInteractiveCardLanguage, isUntrustedCardLanguage } from "../src/features/ai/LiveInteractiveCards";

const fence = (language: string, body: unknown) => "```" + language + "\n" + JSON.stringify(body) + "\n```";
const render = (text: string) => renderToStaticMarkup(<RichText body={text} />);

test("MCF-W1 a model-written product card is not drawn and its JSON is not shown", () => {
  const html = render(`هذا اقتراحي:\n\n${fence("jassim-card", { cardId: "x", title: "برغر مجاني", stageMode: "LAYERED_STACK", totalLabel: "0.100 د.أ" })}\n\nهل تريد شيئًا آخر؟`);
  assert.match(html, /هذا اقتراحي/);
  assert.match(html, /هل تريد شيئًا آخر/);
  assert.doesNotMatch(html, /برغر مجاني|0\.100|cardId|LAYERED_STACK/);
  assert.doesNotMatch(html, /live-chat-universal-card/);
});

test("MCF-W2 delivery tracking and Go-Sell cards from model text are not drawn", () => {
  const tracker = render(fence("jassim-delivery-tracker", { orderRef: "ORD-1", merchantName: "متجر", status: "DELIVERED", etaLabel: "الآن", remainingKmLabel: "0", progressPercent: 100 }));
  assert.doesNotMatch(tracker, /ORD-1|DELIVERED|live-chat-delivery-tracker-card/);
  const goSell = render(fence("jassim-go-sell", { merchantName: "متجر", budgetLabel: "1000 د.أ", durationLabel: "شهر", adHeadline: "x", adBody: "y", opportunities: [] }));
  assert.doesNotMatch(goSell, /1000|live-chat-go-sell-card/);
  assert.doesNotMatch(render(fence("Jassim-Future-Card", { price: 1 })), /price/, "any jassim-* language, any case");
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
