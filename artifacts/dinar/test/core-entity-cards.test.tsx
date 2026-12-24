/**
 * Core readiness — universal entity cards in the shared renderer (no browser, no model).
 * Run with the surfaces suite: tsx --tsconfig test/tsconfig.surfaces.json --test test/core-entity-cards.test.tsx
 *
 * Every kind is drawn by the existing ComposedSurfaceView; a published phone is a real tel: link
 * with its number readable left-to-right; a card without a consented phone has no call button;
 * missing prices say «غير معلن»; empty and unavailable directory cards offer no action.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { composeEntityDirectory, composeEntitySurface, type EntityCardInput } from "@workspace/api-zod/entity-card";
import { ComposedSurfaceView } from "../src/features/ai/surface/ComposedSurface";

const render = (surface: unknown, active = true) =>
  renderToStaticMarkup(
    <Router ssrPath="/">
      <ComposedSurfaceView surface={surface} active={active} onSend={() => {}} />
    </Router>,
  );
const card = (kind: EntityCardInput["kind"], extra: Partial<EntityCardInput> = {}): EntityCardInput => ({
  version: 1, kind, id: `w-${kind.toLowerCase()}`, name: `بطاقة ${kind}`, verified: true,
  services: [{ key: "a", name: "كشف عام", price: "15.000 JOD" }, { key: "b", name: "استشارة", price: null }],
  location: { city: "عمان", area: "عبدون" }, profilePath: "/business/w-1", ...extra,
});
const PHONE = { e164: "+962791234567", display: "+962 7 9123 4567" };

test("CEW-01 a clinic card shows the published phone as a tel: link, readable LTR, as the primary action", () => {
  const html = render(composeEntitySurface(card("CLINIC", { phone: PHONE })));
  assert.match(html, /href="tel:\+962791234567"/);
  assert.match(html, /<bdi dir="ltr"[^>]*>\+962 7 9123 4567<\/bdi>/);
  assert.match(html, /data-testid="entity-call-w-clinic"/);
  assert.match(html, /dinar-button[^"]*primary|primary[^"]*dinar-button/, "the call is the primary button");
  assert.match(html, /\+962 7 9123 4567/, "the number is also a visible fact");
});

test("CEW-02 the call link is offered even on an inactive (older) card: it changes no state", () => {
  const html = render(composeEntitySurface(card("SERVICE_PROVIDER", { phone: PHONE })), false);
  assert.match(html, /href="tel:\+962791234567"/);
});

test("CEW-03 no consented phone: no call button, and every kind says the number is not published (contact-first)", () => {
  for (const kind of ["CLINIC", "STORE", "PRODUCT", "RESTAURANT", "SERVICE_PROVIDER", "COMPANY", "OTHER", "MEDICAL_SERVICE"] as const) {
    const html = render(composeEntitySurface(card(kind)));
    assert.equal(html.includes("tel:"), false, kind);
    assert.match(html, /data-testid="entity-no-phone"/, kind);
  }
});

test("CEW-04 every required kind renders with its own services label and honest prices", () => {
  const labels: Record<string, string> = { CLINIC: "الخدمات والتخصصات", MEDICAL_SERVICE: "الخدمات", STORE: "المنتجات", PRODUCT: "الخيارات", RESTAURANT: "قائمة الطعام", SERVICE_PROVIDER: "الخدمات" };
  for (const [kind, label] of Object.entries(labels)) {
    const html = render(composeEntitySurface(card(kind as EntityCardInput["kind"])));
    assert.match(html, new RegExp(label), kind);
    assert.match(html, /15\.000 JOD/, kind);
    assert.match(html, /غير معلن/, `${kind}: an undeclared price is not a number`);
    assert.match(html, /href="\/business\/w-1"/, `${kind}: a real page link`);
  }
});

test("CEW-05 English cards use English labels; untrusted names stay text", () => {
  const html = render(composeEntitySurface(card("RESTAURANT", { name: "<img src=x onerror=alert(1)>" }), "en"));
  assert.match(html, /Menu/);
  assert.match(html, /View page/);
  assert.equal(html.includes("<img src=x"), false);
  assert.match(html, /&lt;img src=x/);
});

test("CEW-06 gallery shows only stored photos; directory empty/unavailable states offer nothing", () => {
  const html = render(composeEntitySurface(card("STORE", { images: [{ src: "/objects/listing-photos/u/a.png", alt: "" }] })));
  assert.match(html, /class="ds-gallery"/);
  assert.match(html, /src="\/api\/storage\/objects\/listing-photos\/u\/a\.png"/);
  const empty = render(composeEntityDirectory([]));
  assert.match(empty, /data-testid="entity-directory-empty"/);
  assert.equal(/<a |<button/.test(empty), false, "no action on an empty result");
  const down = render(composeEntityDirectory([], "ar", { state: "UNAVAILABLE" }));
  assert.match(down, /data-testid="entity-directory-unavailable"/);
  assert.equal(/<a |<button/.test(down), false);
});

test("CEW-07 a directory of several kinds keeps each phone visible and each call separate", () => {
  const html = render(composeEntityDirectory([card("CLINIC", { id: "c1", phone: PHONE }), card("RESTAURANT", { id: "r1" }), card("SERVICE_PROVIDER", { id: "p1", phone: { e164: "+962771234567", display: "+962 7 7123 4567" } })]));
  assert.equal((html.match(/href="tel:/g) ?? []).length, 2);
  assert.match(html, /entity-call-c1/);
  assert.match(html, /entity-call-p1/);
  assert.equal(html.includes("entity-call-r1"), false);
});

// ─── Contact-first release ─────────────────────────────────────────────────────────────────────

test("CEW-10 several photos render as a carousel: main image first, thumbnails, previous/next", () => {
  const images = ["a", "b", "c"].map((name) => ({ src: `https://images.example.test/${name}.jpg`, alt: "" }));
  const html = render(composeEntitySurface(card("PRODUCT", { phone: PHONE, images })));
  assert.match(html, /aria-roledescription="carousel"/);
  assert.match(html, /data-testid="surface-gallery-main"[^>]*>|src="https:\/\/images\.example\.test\/a\.jpg"[^>]*data-testid="surface-gallery-main"/);
  const main = /<img[^>]*data-testid="surface-gallery-main"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(main, /a\.jpg/, "the first (main) image is shown first");
  assert.match(html, /data-testid="surface-gallery-thumb-3"/);
  assert.match(html, /data-testid="surface-gallery-next"/);
  assert.match(html, /1 \/ 3/);
});

test("CEW-11 one photo: no carousel controls; Arabic file names are percent-encoded, never dropped", () => {
  const html = render(composeEntitySurface(card("PRODUCT", { phone: PHONE, images: [{ src: "https://images.example.test/شامبو.jpg", alt: "" }] })));
  assert.match(html, /data-testid="surface-gallery-main"/);
  assert.equal(html.includes("surface-gallery-next"), false);
  assert.match(html, /%D8%B4/);
});

test("CEW-12 a product card offers «اتصل بالبائع» and each extra number as its own tel: link", () => {
  const html = render(composeEntitySurface(card("PRODUCT", { phone: PHONE, additionalPhones: [{ e164: "+962781112233", display: "+962 7 8111 2233" }] })));
  assert.match(html, /اتصل بالبائع/);
  assert.equal((html.match(/href="tel:/g) ?? []).length, 2);
});

test("CEW-13 directory options show their main photo", () => {
  const html = render(composeEntityDirectory([
    card("STORE", { id: "s1", phone: PHONE, images: [{ src: "https://images.example.test/s1.jpg", alt: "" }] }),
    card("RESTAURANT", { id: "r2", phone: PHONE, images: [{ src: "https://images.example.test/r2.jpg", alt: "" }] }),
  ]));
  assert.equal((html.match(/class="ds-option-image"/g) ?? []).length, 2);
});
