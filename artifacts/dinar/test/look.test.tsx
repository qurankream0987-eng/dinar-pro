import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { homeConnectCard, neonLook } from "@/lib/look";
import { OptionList } from "@/features/ai/surface/primitives";
import { Welcome } from "@/features/ai/ConversationHistory";

test("LOOK-1: the neon look is off unless the build asks for it, and the default markup is unchanged", () => {
  assert.equal(neonLook, false);
  assert.equal(homeConnectCard, false, "Connect stays hidden before launch");
  const plans = renderToStaticMarkup(<OptionList label="الباقات" layout="GRID" items={[{ key: "free", title: "المجاني", testId: "ai-plan" }]} />);
  assert.doesNotMatch(plans, /data-tint|ds-plan-icon/);
  const home = renderToStaticMarkup(<Welcome onStarter={() => {}} onCompose={() => {}} onImage={() => {}} />);
  assert.doesNotMatch(home, /Jassim Connect|premium-action-go/);
  assert.equal(home.match(/class="premium-action-card/g)?.length, 3);
});

test("LOOK-2: the stylesheet is loaded only by the switch and every rule of an existing class is scoped to it", () => {
  assert.doesNotMatch(readFileSync("src/main.tsx", "utf8"), /neon\.css/);
  const css = readFileSync("src/neon.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const own = /^(\.premium-action-(go|badge)|\.ds-option\[data-tint|\.ds-plan-icon|\.ai-result-(card-note|rating)|\.draft-card-heading|\.connect-intro)/;
  for (const [, selector] of css.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g))
    assert.ok(selector!.startsWith(':root[data-look="neon"]') || own.test(selector!), selector);
});
