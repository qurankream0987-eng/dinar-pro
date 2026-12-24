import assert from "node:assert/strict";
import test from "node:test";
import { currentPolicy, withPrivacyContact } from "../src/lib/policies";
import { publicPage } from "../src/lib/web-frontend";

test("PP-1 the published privacy text names the owner and every voice provider, with no blank left", () => {
  const privacy = currentPolicy("privacy")!;
  assert.equal(privacy.version, "2026-12-24");
  assert.equal(privacy.requiresAcceptance, true);
  assert.equal(privacy.legalReviewStatus, "PENDING_LEGAL_APPROVAL", "counsel has not signed it off");
  const text = privacy.sections.map((section) => section.body).join("\n");
  for (const name of ["Jassim Ghalia", "Google (Gemini)", "Deepgram", "LiveKit", "ElevenLabs", "Groq"]) assert.ok(text.includes(name), name);
  assert.doesNotMatch(text, /[[\]]|\*\*/u);
  assert.doesNotMatch(text, /@|\+\d{6,}/u, "no contact detail in the public repository");
});

test("PP-2 the contact details come from the deployment and appear only in the contact section", () => {
  const privacy = currentPolicy("privacy")!;
  assert.equal(withPrivacyContact(privacy, {}), privacy);
  const shown = withPrivacyContact(privacy, { DINAR_PRIVACY_EMAIL: "privacy@example.test", DINAR_PRIVACY_WHATSAPP: "+000000000" });
  const changed = shown.sections.filter((section, index) => section.body !== privacy.sections[index]!.body);
  assert.deepEqual(changed.map((section) => section.heading), ["التواصل"]);
  assert.match(changed[0]!.body, /privacy@example\.test\nواتساب فقط، لا للاتصال: \+000000000$/u);
  const terms = currentPolicy("terms")!;
  assert.equal(withPrivacyContact(terms, { DINAR_PRIVACY_EMAIL: "privacy@example.test" }), terms);
});

test("PP-3 the public page keeps the line breaks", () => {
  assert.match(publicPage("/privacy")!.body, /<br>• /u);
});
