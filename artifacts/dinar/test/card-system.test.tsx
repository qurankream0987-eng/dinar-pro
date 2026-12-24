/** The card system: every engine marks its card, the font is ours, and the ordinary look ships none of it. */
import { test } from "node:test";
import React from "react";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { SurfaceCard } from "../src/features/ai/surface/primitives";
import { UnifiedCardShell } from "../src/features/ai/surface/UnifiedCardShell";
import { Card } from "../src/ui/Layout";
import { Switch } from "../src/ui/Field";

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("a card from any engine carries the shared marker", () => {
  assert.match(renderToStaticMarkup(<SurfaceCard label="س">س</SurfaceCard>), /class="[^"]*\bjc-card\b/u);
  assert.match(renderToStaticMarkup(<UnifiedCardShell label="س">س</UnifiedCardShell>), /class="[^"]*\bjc-card\b/u);
  assert.match(renderToStaticMarkup(<Card>س</Card>), /class="[^"]*\bjc-card\b/u);
  for (const engine of ["features/ai/infinite-cards/UniversalCardEngine.tsx", "features/ai/smart-store/SmartStoreCardView.tsx"]) assert.match(read(engine), /["`]jc-card /u, engine);
});

test("the font is served by the site itself, and every rule waits for the neon look", () => {
  const css = read("cards.css");
  assert.doesNotMatch(css, /https?:/u);
  for (const [, file] of css.matchAll(/url\(\.\/([^)]+)\)/gu)) assert.ok(statSync(new URL(`../src/${file}`, import.meta.url)).size > 10_000, file);
  const rules = css.replace(/\/\*[\s\S]*?\*\//gu, "").match(/^[^\s@}&][^{]*\{/gmu) ?? [];
  assert.ok(rules.length > 5);
  for (const rule of rules) assert.match(rule, /^:root\[data-look="neon"\]/u, rule);
  assert.match(read("lib/look.ts"), /if \(!neonLook\) return;[\s\S]*cards\.css/u);
});

test("the settings switch states its value and cannot be pressed while saving", () => {
  const html = renderToStaticMarkup(<Switch checked label="الإعلان الجانبي: ظاهر" onChange={() => undefined} disabled testId="s" />);
  assert.match(html, /role="switch"[^>]*aria-checked="true"/u);
  assert.match(html, /disabled=""/u);
  assert.match(html, /dinar-switch/u);
});
