// Addresses in an answer can be tapped, show their real site, and never carry anything but http(s).
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationStageSteps } from "../src/features/ai/ConversationStageSteps";
import { RichText } from "../src/features/ai/RichText";
import { splitLinks } from "../src/features/ai/answer-links";

const html = (body: string) => renderToStaticMarkup(<RichText body={body} />);
const links = (text: string) => splitLinks(text).filter((part) => "href" in part);

test("the source list of a search becomes links that open outside the chat", () => {
  const out = html("السعر 91 دينارًا [1].\n\nالمصادر:\n[1] أسعار الذهب — https://www.example.jo/gold?day=1\n[2] نشرة — https://news.example.com/a");
  assert.equal(out.match(/<a /gu)?.length, 2);
  assert.match(out, /href="https:\/\/www\.example\.jo\/gold\?day=1" target="_blank" rel="noopener noreferrer nofollow"/u);
  assert.match(out, />example\.jo</u);
});

test("the end of a sentence, brackets and Arabic marks stay outside the address", () => {
  for (const [text, href] of [
    ["افتح https://a.com/x.", "https://a.com/x"],
    ["(انظر https://a.com/x)", "https://a.com/x"],
    ["https://a.com/x، ثم", "https://a.com/x"],
    ["https://a.com/Dinar_(currency)", "https://a.com/Dinar_(currency)"],
    ["[المقال](https://a.com/Dinar_(currency))", "https://a.com/Dinar_(currency)"],
  ]) assert.deepEqual(links(text!).map((part) => "href" in part && part.href), [href]);
  const two = splitLinks("[أ](https://a.com),[ب](https://b.com)");
  assert.deepEqual(two.map((part) => ("href" in part ? part.label : part.text)), ["أ", ",", "ب"]);
});

test("a name that claims another site shows the real one; bold and lists hold links too", () => {
  const out = html("- **[https://mybank.com](https://evil.example)**\n- [بنكك](https://evil.example/login)");
  assert.doesNotMatch(out, /mybank/u);
  assert.equal(out.match(/>evil\.example</gu)?.length, 2);
  assert.match(out, /بنكك/u);
  const [long] = links(`https://mybank.com.${"a".repeat(40)}.evil.example/`);
  assert.ok(long && "site" in long && long.site.endsWith(".evil.example") && !long.site.includes("mybank"));
});

test("other schemes, sign-in tricks and code are never links", () => {
  for (const body of ["[x](javascript:alert(1))", "data:text/html,hi", "https://google.com@evil.example/", "http://localhost/", "`https://a.com`", "```\nhttps://a.com\n```"])
    assert.doesNotMatch(html(body), /<a /u, body);
});

test("a web search says that Jassim is searching outside", () => {
  const out = renderToStaticMarkup(<ConversationStageSteps stage="searchingWeb" />);
  assert.match(out, /جاسم يبحث في الخارج/u);
  assert.match(out, /aria-current="step"/u);
});
