/**
 * Jassim Ads — which of the seller's own listings a sentence points at (scenarios A, B and C).
 *
 * Pure and offline. It proves that the seller never has to re-enter a product they already
 * published: «المنتج الذي نشرته قبل يومين», «المنتج الأخير», «هالمنتج», «نفس المنتج السابق» and
 * English or mixed sentences resolve to one of the seller's own listings, and that two equally
 * plausible listings are never guessed: the resolver answers AMBIGUOUS so the seller chooses.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  namesListingToPromote,
  parseListingReference,
  resolveListingReference,
  stripListingReferenceText,
  normalizeReferenceText,
  type ListingCandidate,
} from "../src/lib/ads/listing-reference.ts";
import { adsCampaignAction } from "../src/ai/task-session/ads-conversation-intent.ts";

// 2026-12-16 12:00 in Amman/Riyadh (UTC+3).
const NOW = new Date("2026-12-16T09:00:00Z");
const daysBefore = (days: number, hour = 9) => new Date(Date.UTC(2026, 11, 16 - days, hour, 0, 0));

const sofa: ListingCandidate = { id: "L-sofa", title: "كنبة رمادية ثلاث مقاعد", publishedAt: daysBefore(2) };
const phone: ListingCandidate = { id: "L-phone", title: "iPhone 14 Pro مستعمل", publishedAt: daysBefore(9) };
const bike: ListingCandidate = { id: "L-bike", title: "دراجة هوائية للأطفال", publishedAt: daysBefore(0) };
const lamp: ListingCandidate = { id: "L-lamp", title: "مصباح مكتب LED", publishedAt: daysBefore(10) };

test("REF-01 (scenario A): «المنتج الذي نشرته قبل يومين» resolves to the listing published two days ago", () => {
  const message = "أريد ترويج المنتج الذي نشرته قبل يومين";
  const reference = parseListingReference(message);
  assert.equal(reference?.kind, "WINDOW");
  const resolved = resolveListingReference({ message, candidates: [bike, sofa, phone], now: NOW });
  assert.deepEqual(resolved, { status: "UNIQUE", id: "L-sofa", via: "WINDOW" });
});

test("REF-02: «قبل يومين» is when the product was published, never a two-day campaign", () => {
  const action = adsCampaignAction("روج المنتج اللي نزلته قبل يومين");
  assert.equal(action?.kind, "OPEN");
  assert.equal(adsCampaignAction("خليها يومين")?.kind, "DAYS");
  assert.equal(stripListingReferenceText(normalizeReferenceText("روج المنتج اللي نزلته قبل يومين لمده اسبوع")).includes("يومين"), false);
});

test("REF-03: dialect, English and mixed sentences resolve the same listing", () => {
  for (const message of [
    "بدي روج الشي اللي نزلته من يومين",
    "ابي اسوق المنتج اللي حطيته قبل يومين",
    "promote the product I posted 2 days ago",
    "promote the منتج اللي نزلته two days ago",
  ]) {
    const resolved = resolveListingReference({ message, candidates: [bike, sofa, phone], now: NOW });
    assert.deepEqual(resolved, { status: "UNIQUE", id: "L-sofa", via: "WINDOW" }, message);
  }
});

test("REF-04 (scenario B): «الأسبوع الماضي» with two listings that week is the seller's choice", () => {
  const message = "روّج المنتجات التي نشرتها الأسبوع الماضي";
  const resolved = resolveListingReference({ message, candidates: [bike, sofa, phone, lamp], now: NOW });
  assert.equal(resolved.status, "AMBIGUOUS");
  assert.deepEqual(resolved.status === "AMBIGUOUS" ? [...resolved.ids].sort() : [], ["L-lamp", "L-phone"]);
});

test("REF-05 (scenario C): two listings published the same day are never guessed", () => {
  const twin: ListingCandidate = { id: "L-chair", title: "كرسي خشب", publishedAt: daysBefore(2, 14) };
  const resolved = resolveListingReference({ message: "روج المنتج اللي نشرته قبل يومين", candidates: [sofa, twin, phone], now: NOW });
  assert.equal(resolved.status, "AMBIGUOUS");
});

test("REF-06: a title word narrows an ambiguous window to one listing", () => {
  const twin: ListingCandidate = { id: "L-chair", title: "كرسي خشب", publishedAt: daysBefore(2, 14) };
  const resolved = resolveListingReference({ message: "روج الكنبة اللي نزلتها قبل يومين", candidates: [sofa, twin, phone], now: NOW });
  assert.deepEqual(resolved, { status: "UNIQUE", id: "L-sofa", via: "WINDOW" });
});

test("REF-07: «قبل يومين» tolerates a day either side only when one listing fits", () => {
  const three: ListingCandidate = { ...sofa, publishedAt: daysBefore(3) };
  assert.deepEqual(resolveListingReference({ message: "روج المنتج اللي نشرته قبل يومين", candidates: [three, phone], now: NOW }), {
    status: "UNIQUE",
    id: "L-sofa",
    via: "WINDOW",
  });
  const one: ListingCandidate = { id: "L-one", title: "طاولة", publishedAt: daysBefore(1) };
  assert.equal(resolveListingReference({ message: "روج المنتج اللي نشرته قبل يومين", candidates: [three, one], now: NOW }).status, "AMBIGUOUS");
});

test("REF-08: no listing in the window is said, not guessed", () => {
  const resolved = resolveListingReference({ message: "روج المنتج اللي نشرته امس", candidates: [phone, lamp], now: NOW });
  assert.deepEqual(resolved, { status: "NONE", via: "WINDOW", reason: "NO_MATCH" });
});

test("REF-09: «المنتج الأخير» / «آخر منتج» / «my latest product» is the newest listing", () => {
  for (const message of ["روج المنتج الأخير", "روج آخر منتج نزلته", "promote my latest product", "روج منتجي الجديد"]) {
    assert.equal(parseListingReference(message)?.kind, "LATEST", message);
    assert.deepEqual(resolveListingReference({ message, candidates: [sofa, bike, phone], now: NOW }), { status: "UNIQUE", id: "L-bike", via: "LATEST" }, message);
  }
});

test("REF-10: «هالمنتج» / «هذا المنتج» is the listing in view, and nothing when none is", () => {
  for (const message of ["روّج هالمنتج", "روج هذا المنتج", "promote this product"]) {
    assert.equal(parseListingReference(message)?.kind, "IN_VIEW", message);
    assert.deepEqual(resolveListingReference({ message, candidates: [sofa, phone], now: NOW, inViewId: "L-phone" }), { status: "UNIQUE", id: "L-phone", via: "IN_VIEW" });
    assert.deepEqual(resolveListingReference({ message, candidates: [sofa, phone], now: NOW }), { status: "NONE", via: "IN_VIEW", reason: "NO_CONTEXT" });
  }
  // A listing in view that is not the seller's own is not a candidate.
  assert.equal(resolveListingReference({ message: "روج هذا المنتج", candidates: [sofa, phone], now: NOW, inViewId: "L-other" }).status, "NONE");
});

test("REF-11: «نفس المنتج السابق» / «الحملة السابقة» is the previous campaign's listing", () => {
  for (const message of ["روج نفس المنتج السابق", "أعد الحملة السابقة", "promote the same product again"]) {
    assert.equal(parseListingReference(message)?.kind, "PREVIOUS_CAMPAIGN", message);
    assert.deepEqual(
      resolveListingReference({ message, candidates: [sofa, phone], now: NOW, previousCampaignListingId: "L-phone" }),
      { status: "UNIQUE", id: "L-phone", via: "PREVIOUS_CAMPAIGN" },
    );
  }
  assert.equal(resolveListingReference({ message: "روج نفس المنتج السابق", candidates: [sofa], now: NOW }).status, "NONE");
});

test("REF-12: an ordinal answers only the list the conversation showed", () => {
  assert.deepEqual(resolveListingReference({ message: "الثاني", candidates: [sofa, phone, bike], now: NOW, pendingPickIds: ["L-bike", "L-phone"] }), {
    status: "UNIQUE",
    id: "L-phone",
    via: "ORDINAL",
  });
  assert.equal(resolveListingReference({ message: "الثاني", candidates: [sofa, phone], now: NOW }).status, "NONE");
});

test("REF-13: no reference with several listings is unspecified (ask), with one listing is that listing", () => {
  assert.deepEqual(resolveListingReference({ message: "أريد أن أروج بضاعتي", candidates: [sofa, phone], now: NOW }), { status: "UNSPECIFIED" });
  assert.deepEqual(resolveListingReference({ message: "أريد أن أروج بضاعتي", candidates: [sofa], now: NOW }), { status: "UNIQUE", id: "L-sofa", via: "ONLY_ONE" });
});

test("REF-14: a title alone names the listing", () => {
  assert.deepEqual(resolveListingReference({ message: "روج iphone", candidates: [sofa, phone], now: NOW }), { status: "UNIQUE", id: "L-phone", via: "TITLE" });
  assert.deepEqual(resolveListingReference({ message: "بدي اروج الكنبة", candidates: [sofa, phone], now: NOW }), { status: "UNIQUE", id: "L-sofa", via: "TITLE" });
});

test("REF-15: a reference sentence opens a campaign; a store sentence does not name a listing", () => {
  assert.equal(namesListingToPromote("روج المنتج الأخير"), true);
  assert.equal(namesListingToPromote("روّج هالمنتج"), true);
  assert.equal(namesListingToPromote("روج متجري"), false);
  assert.equal(namesListingToPromote("كم مرة ظهر إعلاني؟"), false);
  assert.equal(adsCampaignAction("روج المنتج الأخير")?.kind, "OPEN");
  assert.equal(adsCampaignAction("روج نفس المنتج السابق")?.kind, "OPEN");
});

test("REF-16: a title and a time that point at different listings are the seller's choice, never one of them silently", () => {
  // «الكنبة اللي نزلتها امس»: yesterday's listing is the bike, the sofa is two days old.
  const yesterday: ListingCandidate = { ...bike, publishedAt: daysBefore(1) };
  const window = resolveListingReference({ message: "روج الكنبة اللي نزلتها امس", candidates: [sofa, yesterday, phone], now: NOW });
  assert.equal(window.status, "AMBIGUOUS", JSON.stringify(window));
  assert.deepEqual(window.status === "AMBIGUOUS" ? [...window.ids].sort() : [], ["L-bike", "L-sofa"]);
  // «آخر منتج، الآيفون»: the newest listing is the bike, the title names the phone.
  const latest = resolveListingReference({ message: "روج آخر منتج iphone", candidates: [sofa, bike, phone], now: NOW });
  assert.equal(latest.status, "AMBIGUOUS", JSON.stringify(latest));
  assert.deepEqual(latest.status === "AMBIGUOUS" ? [...latest.ids].sort() : [], ["L-bike", "L-phone"]);
});

test("REF-17: an ordinal counts the list as shown, even when an earlier listing is gone since", () => {
  // The seller was shown [bike, phone, sofa]; the bike was removed before «الثالث».
  assert.deepEqual(resolveListingReference({ message: "الثالث", candidates: [sofa, phone], now: NOW, pendingPickIds: ["L-bike", "L-phone", "L-sofa"] }), {
    status: "UNIQUE",
    id: "L-sofa",
    via: "ORDINAL",
  });
  // «الأول» was the bike, which no longer exists: nothing is picked in its place.
  assert.equal(resolveListingReference({ message: "الأول", candidates: [sofa, phone], now: NOW, pendingPickIds: ["L-bike", "L-phone", "L-sofa"] }).status, "NONE");
});

test("REF-18: a count of three digits before «days ago» is read whole, never as its last two digits", () => {
  assert.deepEqual(parseListingReference("promote the product I posted 120 days ago"), {
    kind: "WINDOW",
    fromDaysAgo: 120,
    toDaysAgo: 120,
    wide: [119, 121],
    plural: false,
  });
  assert.equal((parseListingReference("promote the product I posted 20 days ago") as { fromDaysAgo: number }).fromDaysAgo, 20);
  // A count glued to a word is no count at all.
  assert.equal(parseListingReference("promote item120 days ago"), null);
});

test("REF-19: an ordinal whose listing is gone since the list was shown says so, apart from having no list", () => {
  // «الأول» was the bike, which is no longer published: named as gone, and nothing is picked in its place.
  assert.deepEqual(resolveListingReference({ message: "الأول", candidates: [sofa, phone], now: NOW, pendingPickIds: ["L-bike", "L-phone", "L-sofa"] }), {
    status: "NONE",
    via: "ORDINAL",
    reason: "GONE",
  });
  // No list was shown: there is nothing to count.
  assert.deepEqual(resolveListingReference({ message: "الثاني", candidates: [sofa, phone], now: NOW, pendingPickIds: null }), {
    status: "NONE",
    via: "ORDINAL",
    reason: "NO_CONTEXT",
  });
  // A number past the end of the shown list is no listing of it either.
  assert.equal((resolveListingReference({ message: "الخامس", candidates: [sofa, phone], now: NOW, pendingPickIds: ["L-phone", "L-sofa"] }) as { reason?: string }).reason, "NO_CONTEXT");
});

test("REF-20: «أول مرة» and «first time» are not a pick from the list; «الأول» and «first one» still are", () => {
  const pick = ["L-bike", "L-phone", "L-sofa"];
  for (const message of ["هذه أول مرة أروّج فيها", "اول مرة استخدم الاعلانات", "it is my first time promoting", "ثاني مرة اجرب"])
    assert.equal(parseListingReference(message), null, message);
  assert.deepEqual(resolveListingReference({ message: "الأول", candidates: [sofa, phone], now: NOW, pendingPickIds: ["L-phone", "L-sofa"] }), { status: "UNIQUE", id: "L-phone", via: "ORDINAL" });
  assert.deepEqual(parseListingReference("first one"), { kind: "ORDINAL", index: 0 });
  // The sentence names no listing at all, so nothing is picked from the shown list.
  assert.equal(resolveListingReference({ message: "هذه أول مرة أروّج فيها", candidates: [sofa, phone], now: NOW, pendingPickIds: pick }).status, "UNSPECIFIED");
});

test("REF-21: «days ago» in an extend request is when it was published, never the extension; «one day» is one day", () => {
  assert.deepEqual(adsCampaignAction("extend the campaign I started 3 days ago by a week"), { kind: "EXTEND", days: 7 });
  assert.deepEqual(adsCampaignAction("مدد الحملة التي بدأتها قبل 3 ايام اسبوعا"), { kind: "EXTEND", days: 7 });
  assert.deepEqual(adsCampaignAction("extend my campaign"), { kind: "EXTEND" });
  assert.deepEqual(adsCampaignAction("for one day"), { kind: "DAYS", days: 1 });
  assert.deepEqual(adsCampaignAction("extend the campaign by a day"), { kind: "EXTEND", days: 1 });
});

