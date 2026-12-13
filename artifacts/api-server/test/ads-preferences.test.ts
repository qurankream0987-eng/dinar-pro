/**
 * Jassim Ads — the viewer's per-placement switch (owner decision 2026-12-13).
 *
 * Pure and offline. It proves the defaults, the one-change rule, the card, the natural sentence and
 * the serving answer. It does not touch a database and changes no campaign.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AD_PREFERENCE_PLACEMENTS,
  adPreferencesFromRows,
  defaultAdPreferences,
  hiddenPlacements,
  parsePreferenceCommand,
  placementVisible,
  preferenceCard,
  setAdPreference,
} from "../src/lib/ads/ad-preferences.ts";
import { SERVED_PLACEMENTS } from "../src/lib/ads/catalog-cells.ts";

test("PREF-01: a viewer who never chose sees every served placement", () => {
  const prefs = defaultAdPreferences();
  assert.deepEqual([...AD_PREFERENCE_PLACEMENTS], [...SERVED_PLACEMENTS]);
  for (const placement of AD_PREFERENCE_PLACEMENTS) assert.equal(placementVisible(prefs, placement), true);
  assert.deepEqual(hiddenPlacements(prefs), []);
});

test("PREF-02: hiding one placement keeps every other choice", () => {
  const prefs = setAdPreference(defaultAdPreferences(), "SIDEBAR", false);
  assert.equal(placementVisible(prefs, "SIDEBAR"), false);
  for (const placement of AD_PREFERENCE_PLACEMENTS.filter((item) => item !== "SIDEBAR"))
    assert.equal(placementVisible(prefs, placement), true);
  assert.deepEqual(hiddenPlacements(prefs), ["SIDEBAR"]);
});

test("PREF-03: showing it again restores it, and nothing else changes", () => {
  const hidden = setAdPreference(defaultAdPreferences(), "TOP_BAR", false);
  const shown = setAdPreference(hidden, "TOP_BAR", true);
  assert.equal(placementVisible(shown, "TOP_BAR"), true);
  assert.deepEqual(hiddenPlacements(shown), []);
});

test("PREF-04: stored rows build the same state, and an unknown placement is ignored", () => {
  const prefs = adPreferencesFromRows([
    { placement: "HERO", visible: false },
    { placement: "RETIRED_PLACEMENT", visible: false },
  ]);
  assert.equal(placementVisible(prefs, "HERO"), false);
  assert.equal(placementVisible(prefs, "SIDEBAR"), true);
  assert.deepEqual(hiddenPlacements(prefs), ["HERO"]);
});

test("PREF-05: an unknown placement cannot be set", () => {
  const prefs = defaultAdPreferences();
  assert.equal(setAdPreference(prefs, "NOPE", false), prefs);
  assert.equal(placementVisible(prefs, "NOPE"), false); // not shown by this rule, never granted
});

test("PREF-06: the card lists every served placement with its user-facing name", () => {
  const card = preferenceCard(defaultAdPreferences());
  assert.equal(card.title, "إعدادات إعلاناتي");
  assert.equal(card.items.length, SERVED_PLACEMENTS.length);
  assert.ok(card.items.every((item) => item.label.length > 0 && item.visible === true));
  assert.ok(card.note.includes("لا يوقف حملة"));
});

test("PREF-07: a natural sentence hides and shows one placement", () => {
  assert.deepEqual(parsePreferenceCommand("أخفِ الإعلان الجانبي"), { placement: "SIDEBAR", visible: false });
  assert.deepEqual(parsePreferenceCommand("أظهر شريط المنتجات"), { placement: "TOP_BAR", visible: true });
  assert.deepEqual(parsePreferenceCommand("أوقف إعلان البحث"), { placement: "SPONSORED_SEARCH", visible: false });
  assert.deepEqual(parsePreferenceCommand("شغّل الإعلان الرئيسي"), { placement: "HERO", visible: true });
});

test("PREF-08: a sentence with no placement or no direction is not a preference command", () => {
  assert.equal(parsePreferenceCommand("كم سعر الإعلان الرئيسي؟"), null);
  assert.equal(parsePreferenceCommand("أخفِ الإعلان"), null);
  assert.equal(parsePreferenceCommand("أظهر وأخفِ الإعلان الجانبي"), null);
  assert.equal(parsePreferenceCommand("روّج منتجي"), null);
});

test("PREF-09: the settings sentence is not mistaken for a campaign command", () => {
  // The switch names no subject, no slot and no duration, so the campaign builder has nothing to do.
  const command = parsePreferenceCommand("أريد التحكم بإعلاناتي");
  assert.equal(command, null);
});
