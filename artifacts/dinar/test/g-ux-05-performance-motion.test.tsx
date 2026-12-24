import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { DinarMark } from "../src/ui/DinarMark";
import { Welcome, ConversationItem } from "../src/features/ai/ConversationHistory";

await test("G-UX-05.1 Hero DinarMark serves optimized Retina WebP source with PNG fallback and fetchPriority=high", () => {
  const priorityHtml = renderToStaticMarkup(<DinarMark size={112} priority className="ai-welcome-logo" />);
  assert.match(priorityHtml, /jassimai-mark-224\.webp/);
  assert.match(priorityHtml, /fetchpriority="high"/i);
  assert.match(priorityHtml, /loading="eager"/i);
  assert.match(priorityHtml, /decoding="sync"/i);
  assert.match(priorityHtml, /width="112"/);
  assert.match(priorityHtml, /height="112"/);

  const regularHtml = renderToStaticMarkup(<DinarMark size={28} />);
  assert.doesNotMatch(regularHtml, /fetchpriority="high"/i);
  assert.match(regularHtml, /decoding="async"/i);
});

await test("G-UX-05.2 Welcome renders synchronously at full opacity without framer-motion opacity:0 LCP gate", () => {
  const html = renderToStaticMarkup(
    <Welcome
      onStarter={() => {}}
      onCompose={() => {}}
      onImage={() => {}}
      busy={false}
    />,
  );
  assert.match(html, /كيف أساعدك اليوم؟/u);
  assert.match(html, /data-testid="welcome-logo"/);
  assert.match(html, /data-testid="welcome-buy"/);
  assert.match(html, /data-testid="welcome-sell"/);
  assert.match(html, /data-testid="welcome-compare"/);
  assert.doesNotMatch(html, /opacity:\s*0/i, "Welcome must not render hidden at opacity:0 on frame 0");
});

await test("G-UX-05.3 ConversationItem is memoized and supports stable id-keyed callbacks", () => {
  assert.equal((ConversationItem as unknown as { $$typeof?: symbol }).$$typeof, Symbol.for("react.memo"));
  assert.equal((Welcome as unknown as { $$typeof?: symbol }).$$typeof, Symbol.for("react.memo"));
  const html = renderToStaticMarkup(
    <ConversationItem
      conversation={{ id: "c-42", title: "مقارنة هواتف ذكية", updatedAt: "2026-12-02T00:00:00Z" }}
      active
      deleteDisabled={false}
      copyDisabled={false}
      onSelectId={() => {}}
      onRenameId={async () => {}}
      onCopyId={async () => {}}
      onDeleteItem={() => {}}
    />,
  );
  assert.match(html, /data-testid="conversation-c-42"/);
  assert.match(html, /مقارنة هواتف ذكية/u);
});

await test("G-UX-05.4 index.html loads Google Fonts non-blockingly so external CSS never delays FCP/LCP", () => {
  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
  const withScript = indexHtml.replace(/<noscript>[\s\S]*?<\/noscript>/u, "");
  assert.match(indexHtml, /<noscript>/);
  assert.doesNotMatch(withScript, /rel="stylesheet"/, "nothing external blocks the first paint");
  assert.doesNotMatch(indexHtml, /\sonload=/, "the Content-Security-Policy refuses inline handlers");
  assert.match(withScript, /id="jassim-font" rel="preload" as="style"/);
  assert.match(fs.readFileSync(path.resolve(process.cwd(), "src/main.tsx"), "utf8"), /getElementById\("jassim-font"\)/);
});

await test("G-UX-05.5 CSS enforces prefers-reduced-motion across global and chat surfaces", () => {
  const indexCss = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8");
  const materialsCss = fs.readFileSync(path.resolve(process.cwd(), "src/pages/PremiumMaterials.css"), "utf8");
  assert.match(indexCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(indexCss, /\.jassim-pulse-path/);
  assert.match(materialsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});
