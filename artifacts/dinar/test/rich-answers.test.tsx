// Drawn formulas and the bundle card: money is never mistaken for a formula, and the page adds up the total.
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerCard, detectAnswerCardLanguage, type Form, formMessage, parseAnswerCard } from "../src/features/ai/AnswerCards";
import { parseMath, speakableMath } from "../src/features/ai/math-text";
import { RichText } from "../src/features/ai/RichText";
import { parseInline, parseRichText } from "../src/features/ai/rich-text";

(globalThis as any).React = React;
const html = (body: string) => renderToStaticMarkup(<RichText body={body} />);

test("fractions, powers and roots are drawn, in plain notation and in LaTeX", () => {
  assert.match(html("الناتج $3/4$ من الخزان"), /<mfrac><mn>3<\/mn><mn>4<\/mn><\/mfrac>/);
  assert.match(html("$(a+b)/(c)$"), /<mfrac><mrow>.*<mi>a<\/mi><mo>\+<\/mo><mi>b<\/mi><\/mrow><mi>c<\/mi><\/mfrac>/);
  assert.equal(html("$\\frac{1}{2} + x^2$"), html("$1/2 + x^2$"));
  assert.match(html("$sqrt(16) = 4$"), /<msqrt><mn>16<\/mn><\/msqrt><mo>=<\/mo><mn>4<\/mn>/);
  assert.match(html("$x^-1 = 1/x$"), /<msup><mi>x<\/mi><mrow><mo>−<\/mo><mn>1<\/mn><\/mrow><\/msup>/);
  assert.match(html("\\(\\frac{a}{\\text{عدد الساعات}}\\)"), /<mtext>عدد الساعات<\/mtext>/);
  for (const block of ["$$1/6 + 1/4 = 5/12$$", "$$\n1/6 + 1/4 = 5/12\n$$", "\\[1/6 + 1/4 = 5/12\\]"]) assert.match(html(block), /ai-math-block/);
});

test("prices and code are never read as formulas", () => {
  for (const text of ["السعر $10 أو $20 للشهر", "بين $5-$10", "من $0.34/ساعة إلى $5", "$5/month and $9/year", "costs $5 and x=2 $", "$10/$20", "$20/month$"])
    assert.ok(parseInline(text).every((part) => part.kind !== "math"), text);
  for (const text of ["السعر $10 أو $20", "بين $5-$10"]) assert.equal(parseInline(text).map((part) => part.text).join(""), text);
  assert.deepEqual(parseInline("`$a/b$`"), [{ kind: "code", text: "$a/b$" }]);
  assert.equal(parseRichText("```bash\n$$\necho $A/$B\n$$\n```")[0]!.kind, "code");
});

test("broken or hostile formulas never throw and never become HTML", () => {
  for (const source of ["", "^", "/", "}", "{", "((((", "\\frac", "\\frac{1}", "x^", "a/", "\\", "sqrt", "[", "\\unknown{x}", "{".repeat(300), "x^".repeat(150), "9".repeat(900)])
    assert.doesNotThrow(() => { parseMath(source); html(`$$${source}$$`); }, source.slice(0, 20));
  assert.doesNotMatch(html("$$<img src=x onerror=1>$$"), /<img/);
  assert.match(html("نص $$\n1/2 +"), /1\/2/, "an unfinished formula stays readable while it streams");
});

test("a formula is read aloud as words", () => {
  assert.equal(speakableMath("3/4 + x^2 = 5"), "3 على 4 زائد x تربيع يساوي 5");
});

const bundle = (over = {}) => JSON.stringify({ title: "تجميعة", currency: "د.أ", budget: 500, total: 1, items: [{ name: "معالج", price: 120.1 }, { name: "رام", price: 30.2, quantity: 2, note: "16GB" }], ...over });
test("the bundle card adds up its own total and says what is left", () => {
  assert.equal((parseAnswerCard("dinar-bundle", bundle()) as any).total, 180.5);
  const shown = renderToStaticMarkup(<AnswerCard language="dinar-bundle" code={bundle()} />);
  assert.match(shown, /المجموع التقريبي<\/span><strong><bdi>180\.5 د\.أ/);
  assert.match(shown, /يبقى من الميزانية<\/span><span><bdi>319\.5 د\.أ/);
  assert.match(shown, /ليست عرضًا في جاسم/);
  assert.doesNotMatch(shown, /<button|<a /);
  assert.match(renderToStaticMarkup(<AnswerCard language="dinar-bundle" code={bundle({ budget: 100 })} />), /فوق الميزانية<\/span><span><bdi>80\.5/);
});
test("a bundle with an unreadable price is not drawn, so its total can't be wrong", () => {
  for (const price of ["120", -1, null, 1e999]) assert.equal(parseAnswerCard("dinar-bundle", bundle({ items: [{ name: "أ", price: 1 }, { name: "ب", price: 2 }, { name: "ج", price }] })), undefined);
  assert.equal(parseAnswerCard("dinar-bundle", bundle({ currency: undefined })), undefined);
});

const form = { title: "هدية لأمك", submit: "ابحث", fields: [{ label: "الميزانية", options: ["أقل من 20", "20-50", "20-50"] }, { label: "تحب", multiple: true, options: ["عطور", "مطبخ", "<b>x</b>"] }, { label: "ناقص", options: ["واحد"] }] };
test("the question form: bounded, plain text, and one message from the answers", () => {
  const card = parseAnswerCard("dinar-form", JSON.stringify(form)) as Form;
  assert.deepEqual(card.fields.map((field) => [field.label, field.options.length, field.multiple]), [["الميزانية", 2, false], ["تحب", 3, true]]);
  assert.equal(formMessage(card, [["20-50"], ["عطور", "مطبخ"]], " بدون  زجاج\n"), "الميزانية: 20-50\nتحب: عطور، مطبخ\nتفاصيل: بدون زجاج");
  assert.equal(formMessage(card, [[], []], " "), "");
  const shown = renderToStaticMarkup(<AnswerCard language="dinar-form" code={JSON.stringify(form)} />);
  assert.match(shown, /<button type="submit"[^>]*disabled=""[^>]*>ابحث/, "nothing chosen, nothing to send");
  assert.doesNotMatch(shown, /<b>x/);
  assert.equal(parseAnswerCard("dinar-form", '{"fields":[]}'), undefined);
  assert.equal(detectAnswerCardLanguage("json", JSON.stringify(form)), undefined, "only its own fence makes a card that sends");
  const wordy = (count: number, size: number) => Array.from({ length: count }, (_, at) => `${at}${"ص".repeat(size)}`);
  const longest = parseAnswerCard("dinar-form", JSON.stringify({ fields: wordy(9, 90).map((label) => ({ label, multiple: true, options: wordy(9, 90) })) })) as Form;
  assert.ok(formMessage(longest, longest.fields.map((field) => field.options), "ت".repeat(400)).length < 1_800, "never cut when it is sent");
});

test("ideas with pictures: only our server's signed path is loaded", () => {
  const signed = `/api/ai/answer-images/${"a".repeat(40)}.${"b".repeat(32)}`;
  const code = JSON.stringify({ title: "أفكار", items: [{ name: "ساعة", image: signed, site: "shop.example", price: "25 د.أ" }, { name: "عطر", image: "https://evil.example/x.png", site: "evil.example" }, { name: "كتاب", image: "i3" }, { name: "x", image: `${signed}?u=1` }, { name: "y", image: `//evil.example${signed}` }] });
  const shown = renderToStaticMarkup(<AnswerCard language="dinar-ideas" code={code} />);
  assert.deepEqual([...shown.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]), [signed]);
  assert.match(shown, /shop\.example/);
  assert.doesNotMatch(shown, /evil\.example|<a /);
});

test("places: phone, directions and site only in their safe shapes; the map waits for a tap", () => {
  const code = JSON.stringify({ items: [{ name: "متجر", lat: 31.95, lng: 35.91, phone: "+96265809999", site: "https://a.example/x", address: "عبدون" }, { name: "ثان", lat: 31.9, lng: 35.9, phone: "javascript:1", site: "javascript:alert(1)" }, { name: "بلا موقع", lat: 900, lng: 1 }] });
  const shown = renderToStaticMarkup(<AnswerCard language="dinar-places" code={code} />);
  assert.deepEqual([...shown.matchAll(/href="([^"]+)"/g)].map((match) => match[1]), ["tel:+96265809999", "https://www.google.com/maps/dir/?api=1&amp;destination=31.95,35.91", "https://a.example/x", "https://www.google.com/maps/dir/?api=1&amp;destination=31.9,35.9"]);
  assert.match(shown, /اعرض الخريطة/);
  assert.match(shown, /Overture/);
});
