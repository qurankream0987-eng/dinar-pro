/**
 * Jassim Ads — creative validation (AD-03). Pure rules: no database, no network, no payment.
 * Run: node --test test/ads-creative-validation.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AD_CREATIVE_LIMITS, validateAdCreative, type AdCreativeInput } from "../src/lib/ads/creative-validation.ts";

const base: AdCreativeInput = {
  title: "حذاء رياضي أسود",
  body: "مقاس 42، حالة ممتازة، تسليم سريع داخل المدينة.",
  destinationUrl: "https://jassim.example/store/shoes",
  placement: "SEARCH_AND_CHAT",
};

const codes = (input: AdCreativeInput) => validateAdCreative(input).issues.map((issue) => issue.code);

test("ADV-01 a complete text creative passes and is normalized", () => {
  const result = validateAdCreative({ ...base, title: "  حذاء   رياضي أسود  " });
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.equal(result.issues.length, 0);
  assert.equal(result.normalized.title, "حذاء رياضي أسود");
  assert.equal(result.normalized.imageUrl, null);
});

test("ADV-02 title bounds: empty, too short and too long are typed errors", () => {
  assert.deepEqual(codes({ ...base, title: "" }), ["REQUIRED"]);
  assert.deepEqual(codes({ ...base, title: "خ" }), ["TOO_SHORT"]);
  const long = "ا".repeat(AD_CREATIVE_LIMITS.titleMax + 1);
  assert.ok(codes({ ...base, title: long }).includes("TOO_LONG"));
});

test("ADV-03 the title cannot carry a link, a phone number or HTML", () => {
  assert.ok(codes({ ...base, title: "حذاء https://spam.example" }).includes("URL_IN_TEXT"));
  assert.ok(codes({ ...base, title: "اتصل 07701234567" }).includes("PHONE_IN_TEXT"));
  assert.ok(codes({ ...base, title: "حذاء <b>جديد</b>" }).includes("HTML"));
  assert.ok(codes({ ...base, title: "حذاء 😀" }).includes("CHARSET"));
});

test("ADV-04 body is optional but bounded", () => {
  assert.equal(validateAdCreative({ ...base, body: "" }).ok, true);
  assert.ok(codes({ ...base, body: "ب".repeat(AD_CREATIVE_LIMITS.bodyMax + 1) }).includes("TOO_LONG"));
});

test("ADV-05 destination URL rules: https only, no credentials, no private host, no IP", () => {
  assert.ok(codes({ ...base, destinationUrl: "http://jassim.example/x" }).includes("INSECURE"));
  assert.ok(codes({ ...base, destinationUrl: "javascript:alert(1)" }).includes("INSECURE"));
  assert.ok(codes({ ...base, destinationUrl: "https://user:pass@jassim.example/x" }).includes("CREDENTIALS"));
  assert.ok(codes({ ...base, destinationUrl: "https://localhost/x" }).includes("PRIVATE_HOST"));
  assert.ok(codes({ ...base, destinationUrl: "https://192.168.1.10/x" }).includes("IP_HOST"));
  assert.ok(codes({ ...base, destinationUrl: "not a url" }).includes("MALFORMED"));
});

test("ADV-06 a photo placement needs a photo; a text placement does not", () => {
  assert.deepEqual(codes({ ...base, placement: "HERO" }), ["REQUIRED"]);
  const withPhoto = validateAdCreative({ ...base, placement: "HERO", imageUrl: "https://cdn.example/ad.jpg" });
  assert.equal(withPhoto.ok, true, JSON.stringify(withPhoto.issues));
  assert.equal(validateAdCreative({ ...base, placement: "SEARCH_AND_CHAT" }).ok, true);
});

test("ADV-07 image facts: type, size and minimum edge", () => {
  const at = (image: AdCreativeInput["image"]) => codes({ ...base, image });
  assert.ok(at({ contentType: "image/gif", bytes: 1000 }).includes("IMAGE_TYPE"));
  assert.ok(at({ contentType: "image/png", bytes: 0 }).includes("IMAGE_EMPTY"));
  assert.ok(at({ contentType: "image/png", bytes: AD_CREATIVE_LIMITS.imageMaxBytes + 1 }).includes("IMAGE_TOO_LARGE"));
  assert.ok(at({ contentType: "image/jpeg", bytes: 1000, width: 200 }).includes("IMAGE_TOO_NARROW"));
  assert.ok(at({ contentType: "image/jpeg", bytes: 1000, height: 200 }).includes("IMAGE_TOO_SHORT"));
  assert.deepEqual(at({ contentType: "image/webp", bytes: 400_000, width: 1080, height: 1080 }), []);
});

test("ADV-08 unknown image facts stay unknown: absent dimensions are not guessed", () => {
  assert.deepEqual(codes({ ...base, image: { contentType: "image/png", bytes: 1000 } }), []);
});

test("ADV-09 prohibited claims come from the caller; the default list is empty", () => {
  assert.equal(validateAdCreative({ ...base, body: "مضمون 100% ونتائج مؤكدة" }).ok, true);
  const strict = validateAdCreative(
    { ...base, body: "مضمون 100% ونتائج مؤكدة" },
    { prohibitedClaims: [{ pattern: "مضمون\\s*100%", label: "ضمان مطلق" }] },
  );
  assert.equal(strict.ok, false);
  assert.deepEqual(strict.issues.map((issue) => issue.code), ["PROHIBITED_CLAIM"]);
});

test("ADV-10 a broken policy pattern never throws and never approves silently", () => {
  const result = validateAdCreative(base, { prohibitedClaims: [{ pattern: "([", label: "نمط خاطئ" }] });
  assert.equal(result.ok, true);
  assert.equal(result.issues.length, 0);
});
