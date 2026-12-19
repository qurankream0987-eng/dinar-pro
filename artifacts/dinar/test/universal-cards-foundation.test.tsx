/**
 * Universal cards foundation (owner directive, Dec 19): data state apart from the action
 * lifecycle, per-value provenance, the reference of the card in view, and Connect kept hidden.
 * Run: ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/universal-cards-foundation.test.tsx
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import {
  CARD_REFERENCE_TOKEN_PATTERN,
  CardEnvelopeSchema,
  ComposedSurfaceSchema,
  VALUE_UNAVAILABLE_TEXT,
  cardDataState,
  parseCardEnvelope,
  surfaceValueText,
} from "@workspace/api-zod/surface-composition";
import { ComposedSurfaceView, cardDataNotice } from "../src/features/ai/surface/ComposedSurface";
import { latestCardReference } from "../src/features/ai/card-reference";
import { CONNECT_WORKFLOW_CARD_VISIBLE, workflowCardVisible } from "../src/features/ai/connect-visibility";

const render = (surface: unknown, envelope?: unknown) =>
  renderToStaticMarkup(
    <Router ssrPath="/">
      {createElement(ComposedSurfaceView as any, { surface, envelope, active: true, onSend: () => {} }) as any}
    </Router>,
  );

const RESULT_SET = "0b0f6c3e-0c55-4b9c-9a7e-6f1b6c2d3e4f";
const legacyEnvelope = {
  schemaVersion: 1,
  surfaceType: "PRODUCT_RESULT_CARD",
  surfaceId: `${RESULT_SET}:PRODUCT_RESULT_CARD`,
  resource: { kind: "LISTING" },
  conversationId: "6f2d3c1b-8a9e-4b7c-9d0e-1f2a3b4c5d6e",
  context: { marketId: "JO", currency: "JOD" },
  status: { lifecycle: "READY" },
  refresh: { strategy: "REFETCH" },
  sourceTimestamp: "2026-12-19T10:00:00.000Z",
  accessibility: { label: "نتائج البحث" },
};
const surface = {
  version: 1,
  label: "بطاقة",
  size: "MEDIUM",
  tone: "NEUTRAL",
  sections: [{ type: "facts", rows: [{ label: "السعر", value: "10 دينار" }] }],
};

test("WP1: a stored envelope without a data state still parses and reads as UNKNOWN, never LIVE", () => {
  const parsed = parseCardEnvelope(legacyEnvelope);
  assert.ok(parsed);
  assert.equal(parsed!.data, undefined);
  assert.deepEqual(cardDataState(parsed), { freshness: "UNKNOWN" });
  // The refresh policy is not evidence: REFETCH alone does not make the data LIVE.
  assert.notEqual(cardDataState(parsed).freshness, "LIVE");
  assert.deepEqual(cardDataState(undefined), { freshness: "UNKNOWN" });
});

test("WP1: data and presentation states are optional, typed and separate from status.lifecycle", () => {
  for (const freshness of ["LIVE", "SNAPSHOT", "STALE", "UNKNOWN"])
    assert.ok(parseCardEnvelope({ ...legacyEnvelope, data: { freshness } }), freshness);
  const full = parseCardEnvelope({
    ...legacyEnvelope,
    presentation: { visibility: "HIDDEN" },
    data: { freshness: "SNAPSHOT", retrievedAt: "2026-12-19T10:00:00.000Z", sourceUpdatedAt: "2026-12-18T10:00:00.000Z", verifiedAt: "2026-12-19T09:00:00.000Z" },
  });
  assert.ok(full);
  assert.equal(full!.status.lifecycle, "READY");
  assert.equal(parseCardEnvelope({ ...legacyEnvelope, data: { freshness: "FRESH" } }), null);
  assert.equal(parseCardEnvelope({ ...legacyEnvelope, data: { freshness: "LIVE", fetchedBy: "model" } }), null);
  assert.equal(parseCardEnvelope({ ...legacyEnvelope, presentation: { visibility: "COLLAPSED" } }), null);
  assert.equal(CardEnvelopeSchema.safeParse({ ...legacyEnvelope, data: { freshness: "LIVE", retrievedAt: "yesterday" } }).success, false);
});

test("WP2: a snapshot says it is saved (with its time only when known); stale data asks for a fresh copy", () => {
  assert.equal(cardDataNotice(parseCardEnvelope(legacyEnvelope)), undefined);
  assert.equal(cardDataNotice({ data: { freshness: "LIVE", retrievedAt: "2026-12-19T10:00:00.000Z" } }), undefined);
  assert.equal(cardDataNotice({ data: { freshness: "UNKNOWN" } }), undefined);
  assert.equal(cardDataNotice({ data: { freshness: "SNAPSHOT" } }), "هذه نسخة محفوظة من البطاقة.");
  const timed = cardDataNotice({ data: { freshness: "SNAPSHOT", retrievedAt: "2026-12-19T10:00:00.000Z" } })!;
  assert.match(timed, /^هذه نسخة محفوظة من البطاقة كما عُرضت في /);
  // A snapshot is not called out of date.
  assert.doesNotMatch(timed, /قديم|لم تعد حالية/);
  assert.match(cardDataNotice({ data: { freshness: "STALE" } })!, /لم تعد حالية/);

  const legacyHtml = render(surface, legacyEnvelope);
  assert.doesNotMatch(legacyHtml, /card-data-notice/);
  const liveHtml = render(surface, { ...legacyEnvelope, data: { freshness: "LIVE" } });
  assert.doesNotMatch(liveHtml, /card-data-notice/);
  const snapshotHtml = render(surface, { ...legacyEnvelope, data: { freshness: "SNAPSHOT", retrievedAt: "2026-12-19T10:00:00.000Z" } });
  assert.match(snapshotHtml, /data-testid="card-data-notice" data-freshness="SNAPSHOT"/);
  const staleHtml = render(surface, { ...legacyEnvelope, data: { freshness: "STALE" } });
  assert.match(staleHtml, /data-freshness="STALE"/);
  // An expired card already explains itself; the data line is not repeated beside it.
  const expiredHtml = render(surface, { ...legacyEnvelope, status: { lifecycle: "EXPIRED" }, data: { freshness: "STALE" } });
  assert.doesNotMatch(expiredHtml, /card-data-notice/);
});

test("WP4: values carry an optional source; labels are truthful and a server fact needs none", () => {
  const withSources = {
    ...surface,
    sections: [
      {
        type: "facts",
        rows: [
          { label: "الميزانية", value: "200", source: "USER_DECLARED", testId: "budget" },
          { label: "اللون", value: "أزرق", source: "IMAGE_INFERRED" },
          { label: "السعر", value: "15", source: "SERVER_FACT" },
          { label: "المدينة", value: "عمّان", source: "UNKNOWN" },
        ],
      },
      { type: "money", lines: [{ label: "بند", value: "0", source: "USER_DECLARED" }], total: { label: "المجموع", value: "0", verified: false, source: "DINAR_DERIVED", testId: "total" } },
    ],
  };
  const parsed = ComposedSurfaceSchema.safeParse(withSources);
  assert.ok(parsed.success);
  const html = render(withSources);
  assert.match(html, /data-source="USER_DECLARED"[^>]*>من كلامك</);
  assert.match(html, /data-source="IMAGE_INFERRED"[^>]*>تقدير من الصورة</);
  assert.match(html, /data-source="DINAR_DERIVED"[^>]*>محسوب</);
  assert.match(html, /data-source="UNKNOWN"[^>]*>مصدر غير مؤكد</);
  assert.doesNotMatch(html, /data-source="SERVER_FACT"/);
  // The value's own test id still reads the value alone, and an image guess is never called verified.
  assert.match(html, /data-testid="budget"><bdi>200<\/bdi><\/dd>/);
  assert.doesNotMatch(html, /مؤكد من الصورة|موثق/);
  assert.doesNotMatch(html, /%/);
  // A genuine zero stays zero.
  assert.match(html, /data-testid="total">0</);
  // Unknown sources are refused; a stored card without sources still parses.
  assert.equal(ComposedSurfaceSchema.safeParse({ ...surface, sections: [{ type: "facts", rows: [{ label: "x", value: "1", source: "MODEL" }] }] }).success, false);
  assert.ok(ComposedSurfaceSchema.safeParse(surface).success);
});

test("WP4: a missing value is never written as zero; a real zero is", () => {
  assert.equal(surfaceValueText(null), VALUE_UNAVAILABLE_TEXT);
  assert.equal(surfaceValueText(undefined), VALUE_UNAVAILABLE_TEXT);
  assert.equal(surfaceValueText(Number.NaN), VALUE_UNAVAILABLE_TEXT);
  assert.equal(surfaceValueText("  "), VALUE_UNAVAILABLE_TEXT);
  assert.equal(surfaceValueText(0), "0");
  assert.equal(surfaceValueText(0, (value) => `${value.toFixed(3)} JOD`), "0.000 JOD");
  assert.equal(surfaceValueText("0"), "0");
});

test("WP5: the turn carries the newest card's opaque reference, and only when that card has one", () => {
  const token = `rs1.${RESULT_SET}.PRODUCT_RESULT_CARD`;
  assert.ok(CARD_REFERENCE_TOKEN_PATTERN.test(token));
  assert.ok(parseCardEnvelope({ ...legacyEnvelope, referenceToken: token }));
  assert.equal(parseCardEnvelope({ ...legacyEnvelope, referenceToken: `${RESULT_SET}:PRODUCT_RESULT_CARD` }), null);
  const listing = { role: "ASSISTANT", blocks: [{ payload: { card: { referenceToken: token } } }] };
  const plan = { role: "ASSISTANT", blocks: [{ payload: { displaySurface: {} } }] };
  const user = { role: "USER", blocks: [] };
  assert.equal(latestCardReference([listing, user]), token);
  assert.equal(latestCardReference([listing, { role: "ASSISTANT", blocks: [] }, user]), token);
  // A newer card without a reference (a plan, a review…) means no reference: the server's usual rule.
  assert.equal(latestCardReference([listing, plan, user]), undefined);
  assert.equal(latestCardReference([{ role: "ASSISTANT", blocks: [{ payload: { card: { referenceToken: "../x" } } }] }]), undefined);
  assert.equal(latestCardReference([]), undefined);
});

test("Decision 5: a Connect workflow payload that reaches the chat is not drawn", () => {
  assert.equal(CONNECT_WORKFLOW_CARD_VISIBLE, false);
  assert.equal(workflowCardVisible({ connectWorkflow: { workflowId: "x", steps: [] } }), false);
  assert.equal(workflowCardVisible(undefined), false);
});
