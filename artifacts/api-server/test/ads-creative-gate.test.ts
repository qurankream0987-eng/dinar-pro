/**
 * H3 — the creative gate on the conversational campaign path: listing facts become an ad creative,
 * the content rules run at submission, and a passing creative waits for review (never servable).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adsPublicOrigin, gateListingCreative } from "../src/ai/task-session/ads-creative-gate.ts";

const origin = "https://jassimai.com";
const listing = (data: Record<string, unknown>) => ({ id: "l-1", data });

test("ACG-01 a valid listing is submitted for review and may not serve yet", () => {
  const gate = gateListingCreative({ campaignId: "c-1", advertiserId: "u-1", slot: "TOP_BAR", listing: listing({ title: "آيفون 13 برو" }), origin });
  assert.equal(gate.ok, true);
  if (!gate.ok) return;
  assert.equal(gate.review.state, "SUBMITTED");
  assert.equal(gate.review.submittedBy, "u-1");
  assert.equal(gate.servable, false, "only a reviewer's approval opens serving");
  assert.equal(gate.review.creative?.destinationUrl, "https://jassimai.com/listings/l-1");
});

test("ACG-02 a photo placement without a photo is refused with the reason", () => {
  const gate = gateListingCreative({ campaignId: "c-1", advertiserId: "u-1", slot: "MAIN", listing: listing({ title: "آيفون 13 برو" }), origin });
  assert.equal(gate.ok, false);
  if (gate.ok) return;
  assert.ok(gate.issues.some((issue) => issue.field === "imageUrl" && issue.code === "REQUIRED"));
  assert.match(gate.message, /صورة/);
});

test("ACG-03 a relative listing photo resolves against the public origin", () => {
  const gate = gateListingCreative({ campaignId: "c-1", advertiserId: "u-1", slot: "MAIN", listing: listing({ title: "آيفون 13 برو", imageUrls: ["/api/storage/objects/p.jpg"] }), origin });
  assert.equal(gate.ok, true);
  if (gate.ok) assert.equal(gate.review.creative?.imageUrl, "https://jassimai.com/api/storage/objects/p.jpg");
});

test("ACG-04 a phone number or a link in the title is refused", () => {
  for (const title of ["سماعة اتصل 0791234567", "سماعة www.example.com"]) {
    const gate = gateListingCreative({ campaignId: "c-1", advertiserId: "u-1", slot: "TOP_BAR", listing: listing({ title }), origin });
    assert.equal(gate.ok, false, title);
  }
});

test("ACG-05 the public origin is the configured one, else the canonical domain", () => {
  assert.equal(adsPublicOrigin({} as NodeJS.ProcessEnv), "https://jassimai.com");
  assert.equal(adsPublicOrigin({ JASSIMAI_PUBLIC_URL: "https://staging.jassimai.com/" } as NodeJS.ProcessEnv), "https://staging.jassimai.com");
});
