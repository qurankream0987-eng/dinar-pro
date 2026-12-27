import assert from "node:assert/strict";
import test from "node:test";
import { currentPolicy, registrationAcceptancePolicies, withPolicyContact } from "../src/lib/policies";
import { publicPage } from "../src/lib/web-frontend";

test("PP-1 the published privacy text names the owner and every voice provider, with no blank left", () => {
  const privacy = currentPolicy("privacy")!;
  assert.equal(privacy.version, "2026-12-27");
  assert.equal(privacy.requiresAcceptance, true);
  assert.equal(privacy.legalReviewStatus, "PENDING_LEGAL_APPROVAL", "counsel has not signed it off");
  const text = privacy.sections.map((section) => section.body).join("\n");
  for (const name of ["Jassim Ghalia", "Google (Gemini)", "Deepgram", "LiveKit", "ElevenLabs", "Groq", "Cloudflare", "DeepSeek", "Tavily", "Whop", "Railway"]) assert.ok(text.includes(name), name);
  assert.doesNotMatch(text, /[[\]]|\*\*/u);
  assert.doesNotMatch(text, /@|\+\d{6,}/u, "no contact detail in the public repository");
});

test("PP-2 the contact details come from the deployment and appear only in the contact section", () => {
  const privacy = currentPolicy("privacy")!;
  assert.equal(withPolicyContact(privacy, {}), privacy);
  const shown = withPolicyContact(privacy, { DINAR_PRIVACY_EMAIL: "privacy@example.test", DINAR_PRIVACY_WHATSAPP: "+000000000" });
  const changed = shown.sections.filter((section, index) => section.body !== privacy.sections[index]!.body);
  assert.deepEqual(changed.map((section) => section.heading), ["التواصل"]);
  assert.match(changed[0]!.body, /privacy@example\.test\nواتساب فقط، لا للاتصال: \+000000000$/u);
  const terms = currentPolicy("terms")!;
  for (const document of [terms, currentPolicy("disputes-refunds")!]) {
    const own = withPolicyContact(document, { DINAR_PRIVACY_EMAIL: "privacy@example.test", DINAR_PRIVACY_WHATSAPP: "+000000000" });
    const differs = own.sections.filter((section, index) => section.body !== document.sections[index]!.body);
    assert.deepEqual(differs.map((section) => section.heading), ["التواصل"]);
    assert.match(differs[0]!.body, /privacy@example\.test$/u);
  }
  const fees = currentPolicy("fees")!;
  assert.equal(withPolicyContact(fees, { DINAR_PRIVACY_EMAIL: "privacy@example.test" }), fees);
});

test("PP-4 sign-up accepts the terms, the refund policy and the privacy notice, with no draft note left", () => {
  const required = registrationAcceptancePolicies();
  assert.deepEqual(required.map((policy) => `${policy.key}@${policy.version}`).sort(), ["disputes-refunds@2026-12-27", "privacy@2026-12-27", "terms@2026-12-27"]);
  for (const policy of [...required, currentPolicy("fees")!, currentPolicy("sponsored-listings")!]) {
    const text = policy.sections.map((section) => section.body).join("\n");
    assert.doesNotMatch(text, /[[\]]|للمراجعة|للتأكيد|@|\*\*/u, policy.key);
    assert.equal(new Set(policy.sections.map((section) => section.heading)).size, policy.sections.length);
  }
  // Owner decisions 2026-12-27: no refund as a rule, conversations improve the models, a month's notice at most.
  const body = (key: string, heading: string) => currentPolicy(key)!.sections.find((section) => section.heading === heading)!.body;
  assert.match(body("disputes-refunds", "القاعدة العامة"), /لا يُسترد، إلا[\s\S]*قواعد مزوّد الدفع[\s\S]*بالخطأ/u);
  assert.doesNotMatch(required.flatMap((policy) => policy.sections.map((section) => section.body)).join(" "), /48 ساعة|7 أيام عمل/u);
  assert.match(body("privacy", "محادثات الذكاء الاصطناعي"), /لتحسين ردود جاسم والنماذج/u);
  for (const [key, heading] of [["terms", "من نحن وقبول الشروط"], ["privacy", "التعديل"]] as const) assert.match(body(key, heading), /أقصاها شهر/u);
  assert.match(currentPolicy("fees")!.sections[0]!.body, /0%/u);
});

test("PP-3 the public page keeps the line breaks", () => {
  assert.match(publicPage("/privacy")!.body, /<br>• /u);
});
