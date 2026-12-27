import { test } from "node:test";
import assert from "node:assert/strict";
import { privateTranscript } from "../src/features/ai/transcript-privacy";
import { orderRef } from "../src/lib/format";

test("a secret's value is hidden; a sentence that only names it stays readable", () => {
  for (const said of ["انسخ رمز التحقق وضعه في إعدادات موقعك", "انسخ رمز التحقق الخاص بموقعك", "غيّر كلمة المرور من الإعدادات"]) assert.equal(privateTranscript(said), said);
  for (const said of ["رمز التحقق 482913", "رمز التحقق: 482913", "كلمة المرور هي سري", "كلمة المرور: سري", "OTP 123456", "password is hunter"]) assert.match(privateTranscript(said), /محجوبة/u, said);
});

test("an order has one reference everywhere", () => {
  const id = "c7ff33bb-90a4-4130-9c87-ad3f126b23ca";
  assert.equal(orderRef(id).replace(/[\u2066\u2069]/gu, ""), `#${id.replace(/-/g, "").slice(0, 8).toUpperCase()}`);
});
