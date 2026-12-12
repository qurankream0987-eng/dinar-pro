/**
 * H7 — smart complements: the model proposes, the server validates, the fixed rules stay as the
 * fallback. Includes the silence cases: opt-out, failing/slow/empty proposer, and rejected proposals.
 * The proposer is a deterministic test double; no provider is called.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  complementItemsFor,
  complementRulesFor,
  setComplementProposer,
  smartComplementsEnabled,
  validateComplementProposals,
  withTurnText,
} from "../src/lib/complements";

const on = { DINAR_SMART_COMPLEMENTS: "true" } as NodeJS.ProcessEnv;
const off = {} as NodeJS.ProcessEnv;
const searches = (items: { search: string }[]) => items.map((item) => item.search);

test("SC-01 off by default: without the switch or a proposer the fixed rules are used unchanged", async () => {
  setComplementProposer(async () => [{ search: "حامل جوال", label: "حامل", reason: "يثبت الجوال في السيارة" }]);
  assert.equal(smartComplementsEnabled(off), false);
  assert.deepEqual(searches(await complementItemsFor("جوال", undefined, off)), searches(complementRulesFor("جوال")));
  setComplementProposer(undefined);
  assert.equal(smartComplementsEnabled(on), false);
  assert.deepEqual(searches(await complementItemsFor("جوال", undefined, on)), searches(complementRulesFor("جوال")));
});

test("SC-02 a valid proposal extends beyond the five fixed categories", async () => {
  setComplementProposer(async () => [
    { search: "مطحنة قهوة", label: "مطحنة", reason: "لطحن البن طازجًا قبل التحضير" },
    { search: "فلاتر قهوة", label: "فلاتر", reason: "تحتاجها آلات التقطير" },
  ]);
  assert.deepEqual(complementRulesFor("آلة قهوة"), [], "no fixed rule covers coffee machines");
  const items = await complementItemsFor("آلة قهوة", undefined, on);
  assert.deepEqual(searches(items), ["مطحنة قهوة", "فلاتر قهوة"]);
  assert.ok(items.every((item) => item.excludePrimary instanceof RegExp));
  setComplementProposer(undefined);
});

test("SC-03 the server rejects unsafe or unfounded proposals", () => {
  const accepted = validateComplementProposals([
    { search: "كفر جوال", label: "كفر", reason: "يحمي الجوال من الخدوش" },
    { search: "شاحن", label: "شاحن", reason: "سعره 5 دنانير فقط" }, // a figure: invented price/spec
    { search: "جوال", label: "جوال ثاني", reason: "بديل أرخص للجوال" }, // the requested item itself
    { search: "رابط", label: "رابط", reason: "اشترِ من https://example.com" }, // a link
    { search: "x", label: "y", reason: "short" }, // out of bounds
    "not an object",
    { search: "كفر شفاف", label: "كفر", reason: "تكرار لنفس النوع" }, // duplicate head
    { search: "سماعات", label: "سماعات", reason: "للاستماع دون إزعاج من حولك" },
    { search: "حامل", label: "حامل", reason: "يثبت الجوال على المكتب" },
    { search: "قلم", label: "قلم", reason: "رابع اقتراح يتجاوز الحد" },
  ], "جوال");
  assert.deepEqual(searches(accepted), ["كفر جوال", "سماعات", "حامل"]);
  assert.deepEqual(validateComplementProposals({ search: "x" }, "جوال"), []);
});

test("SC-04 silence: the buyer's opt-out wins over any proposal", async () => {
  setComplementProposer(async () => [{ search: "مطحنة قهوة", label: "مطحنة", reason: "لطحن البن طازجًا" }]);
  for (const phrase of ["آلة قهوة فقط", "آلة قهوة بدون اقتراحات", "coffee machine only"]) {
    assert.deepEqual(await withTurnText(phrase, () => complementItemsFor("آلة قهوة", undefined, on)), [], phrase);
  }
  setComplementProposer(undefined);
});

test("SC-05 silence: a failing, slow or empty proposer falls back to the rules and invents nothing", async () => {
  setComplementProposer(async () => { throw new Error("provider down"); });
  assert.deepEqual(searches(await complementItemsFor("جوال", undefined, on)), searches(complementRulesFor("جوال")));
  assert.deepEqual(await complementItemsFor("آلة قهوة", undefined, on), [], "no rule and no proposal: silence");

  setComplementProposer(() => new Promise(() => undefined));
  const started = Date.now();
  assert.deepEqual(await complementItemsFor("آلة قهوة", undefined, on), []);
  assert.ok(Date.now() - started < 3000, "a slow proposer does not hold the turn");

  setComplementProposer(async () => [{ search: "شاحن", label: "شاحن", reason: "بسعر 3 دنانير" }]);
  assert.deepEqual(searches(await complementItemsFor("جوال", undefined, on)), searches(complementRulesFor("جوال")), "all rejected → rules");
  setComplementProposer(undefined);
});

test("SC-06 a proposed complement is never the primary product type", async () => {
  setComplementProposer(async () => [{ search: "مطحنة قهوة", label: "مطحنة", reason: "لطحن البن طازجًا" }]);
  const [item] = await complementItemsFor("آلة قهوة", undefined, on);
  assert.ok(item);
  assert.ok(item.excludePrimary.test(" آلة قهوة اسبريسو "), "the primary words are excluded");
  setComplementProposer(undefined);
});
