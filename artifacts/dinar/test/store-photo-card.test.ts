/** A connected store's search card: it is drawable for every kind of provider name, and shows the store's photo. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { UniversalCardSchema } from "@workspace/api-zod/connect";
import { parseComposedSurface } from "@workspace/api-zod/surface-composition";
import { universalCardSurface } from "../src/features/ai/universal-card-surface";

const provider = "public:00f1692c-b0c5-41e5-b96d-8aa4f2fe4463";
const photo = `/api/connect/store-photo/public/00f1692c-b0c5-41e5-b96d-8aa4f2fe4463/${"a".repeat(24)}`;
const card = (more: object) => UniversalCardSchema.parse({
  version: 1, id: `${provider}:1`, kind: "EXTERNAL_PRODUCT", commerceMode: "EXTERNAL_REFERRAL", title: "شال كشميري", providerId: provider,
  facts: [{ label: "التوثيق", value: "متجر غير موثّق", source: "PROVIDER_RECORD" }], price: null, availability: "AVAILABLE", checkedAt: "2026-12-28T17:42:18.730Z",
  sourceLabel: "shop.example — غير موثّق", externalActions: [{ kind: "EXTERNAL_LINK", providerId: provider, targetId: `${provider}:1`, intent: "VIEW_ON_PROVIDER", label: "اشترِ من موقع المتجر" }], disclosure: "متجر غير موثّق: الشراء على موقعه.", ...more,
});
const resultSet = "684675e2-3ded-420f-8501-5ce7f24402cd";

test("an unverified store's card is drawn, not refused for its provider's name", () => {
  const view = parseComposedSurface(universalCardSurface(card({}), resultSet, 1));
  assert.ok(view);
  assert.equal(view.sections.some((section) => section.type === "gallery"), false);
  const long = "p".repeat(80);
  assert.ok(parseComposedSurface(universalCardSurface(card({ providerId: long, externalActions: [{ kind: "EXTERNAL_LINK", providerId: long, targetId: `${provider}:1`, intent: "VIEW_ON_PROVIDER", label: "شراء" }] }), resultSet)));
});

test("the store's photo is shown through Jassim's own address only", () => {
  const gallery = parseComposedSurface(universalCardSurface(card({ photo, title: "ش".repeat(170) }), resultSet))?.sections.find((section) => section.type === "gallery");
  assert.equal(gallery?.type === "gallery" && gallery.items[0]?.src, photo);
  assert.throws(() => card({ photo: "https://shop.example/a.jpg" }));
});

test("store card (DINAR_CONNECT_STORE_CARD): «اشترِ من الموقع» first asks for the store's own card in the chat", () => {
  const view = parseComposedSurface(universalCardSurface(card({}), resultSet, undefined, 3));
  assert.ok(view);
  const actions = view.sections.flatMap((section) => (section.type === "actions" ? section.items : []));
  assert.equal(actions.some((action) => action.kind === "EXTERNAL_LINK"), false, "the store card opens the page, not the result");
  const send = actions.find((action) => action.kind === "SEND");
  assert.equal(send?.kind === "SEND" && send.message, "اشترِ من الموقع رقم 3");
  assert.match(String(send?.testId), /^connect-external-/u, "a tap on the card presses it, as before");
  // Without the flag (no position), the card keeps its own link.
  const plain = parseComposedSurface(universalCardSurface(card({}), resultSet));
  assert.equal(plain?.sections.flatMap((section) => (section.type === "actions" ? section.items : [])).some((action) => action.kind === "EXTERNAL_LINK"), true);
});
