/**
 * Quick sell (owner request 2026-12-24, DINAR_QUICK_SELL): «أريد أن أبيع» asks for a photo, the photo fills
 * the card, and the account's area is on it. The model is a stub: no provider is ever called.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { businessProfiles, db, markets, pool, users } from "@workspace/db";
import { eq } from "drizzle-orm";
import type OpenAI from "openai";
import app from "../src/app";
import { onlyPointsAtPhoto, createSlotListingPhotoSuggestionProvider } from "../src/ai/quick-sell";
import { savePlace } from "../src/lib/my-place";
import { areaChoices } from "../src/ai/places";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.6.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function turn(cookie: string, conv: string, message: string, imageObjectPaths?: string[]) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID(), ...(imageObjectPaths ? { imageObjectPaths } : {}) }) });
  const raw = await r.text();
  const done = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => {
      try {
        return JSON.parse(l.slice(5));
      } catch {
        return {};
      }
    })
    .find((e: any) => e.type === "complete");
  const payloads = (done?.assistantMessage?.blocks ?? []).map((x: any) => x.payload);
  return { payloads, payload: payloads.find((p: any) => p?.managementPreview) ?? payloads.find((p: any) => p?.draft) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}



const newChat = async (cookie: string) => {
  const created = (await req("/ai/conversations", "POST", {}, cookie)).data;
  return (created.id ?? created.conversation?.id) as string;
};
const SLOT = {
  DINAR_QUICK_SELL: "true",
  NODE_ENV: "development",
  DINAR_AI_PROVIDER: "OPENAI_COMPATIBLE",
  DINAR_AI_BASE_URL: "https://models.example.test/v1",
  DINAR_AI_API_KEY: "test-only",
  DINAR_AI_MODEL: "@cf/google/gemma-4-26b-a4b-it",
  DINAR_AI_THINKING: "disabled",
  DINAR_AI_IMAGE_INPUT: "true",
};
type Candidate = { field: string; value: string | number; confidence: number; imageIndex: number };
/** The model's answer for the next photo; every request it receives is kept. */
let seen: Candidate[] | undefined;
const requests: any[] = [];
const client = {
  chat: { completions: { create: async (request: any) => {
    requests.push(request);
    if (!seen) throw new Error("model down");
    return { usage: { prompt_tokens: 3000, completion_tokens: 200 }, choices: [{ message: { tool_calls: [{ type: "function", function: { name: "fillListingCard", arguments: JSON.stringify({ suggestions: seen, uncertainties: [] }) } }] } }] };
  } } },
} as unknown as OpenAI;
const phone = (extra: Candidate[] = []): Candidate[] => [
  { field: "category", value: "electronics", confidence: 0.9, imageIndex: 0 },
  { field: "title", value: "هاتف Samsung Galaxy S23 أسود", confidence: 0.9, imageIndex: 0 },
  { field: "description", value: "هاتف سامسونج أسود بثلاث كاميرات خلفية، والشاشة ظاهرة في الصورة.", confidence: 0.8, imageIndex: 0 },
  ...extra,
];
function on() {
  process.env.DINAR_QUICK_SELL = "true";
  process.env.DINAR_MY_PLACE = "true";
  app.locals.listingPhotoSuggestionProvider = createSlotListingPhotoSuggestionProvider(SLOT, client);
  assert.ok(app.locals.listingPhotoSuggestionProvider);
}

test("QS-1 the photo reader exists only with the switch and an image-capable model", () => {
  assert.equal(createSlotListingPhotoSuggestionProvider({ ...SLOT, DINAR_QUICK_SELL: "false" }, client), undefined);
  assert.equal(createSlotListingPhotoSuggestionProvider({ ...SLOT, DINAR_AI_IMAGE_INPUT: "false" }, client), undefined);
  assert.equal(createSlotListingPhotoSuggestionProvider({ ...SLOT, BDINAR_BLOCK_MODEL_CALLS: "1" }, client), undefined);
});

test("QS-2 «أريد أن أبيع» asks for a photo; the photo fills the card; one message finishes it", async () => {
  on();
  const cookie = await seller("quick sell");
  const conv = await newChat(cookie);
  const first = await turn(cookie, conv, "أريد أن أبيع شيئًا");
  assert.match(first.body, /أرسل صورة منتجك/u);
  assert.doesNotMatch(first.body, /اختر تصنيف/u);
  assert.equal(first.payload.draftReview.awaitingPhoto, true, "no card before the photo");
  const image = await uploadListingPhoto(`${origin}/api`, cookie);
  seen = phone();
  const card = await turn(cookie, conv, "أريد انشر إعلان", [image]);
  assert.equal(card.payload.draftReview.awaitingPhoto, undefined, "the photo brings the card");
  const draft = card.payload.draft;
  assert.equal(draft.title, "هاتف Samsung Galaxy S23 أسود");
  assert.equal(draft.categoryId, "electronics");
  assert.match(draft.description, /بثلاث كاميرات/u);
  assert.equal(draft.sources.title, "IMAGE_INFERRED");
  assert.equal(draft.sources.fulfilmentType, "DINAR_DERIVED");
  assert.equal(draft.contactPreference, "ACCOUNT_PHONE");
  assert.equal(draft.unitPrice, undefined, "the price is the seller's");
  assert.equal(card.payload.photoSuggestionStatus, undefined, "nothing left to approve one by one");
  assert.match(card.body, /بقي: السعر، الحالة \(جديد أو مستعمل\)/u);
  assert.match(card.body, /شارك موقعي/u);
  const request = requests.at(-1);
  assert.equal(request.model, "@cf/google/gemma-4-26b-a4b-it");
  assert.deepEqual(request.chat_template_kwargs, { enable_thinking: false });
  assert.match(request.messages[1].content[1].image_url.url, /^data:image\/png;base64,/u);
  assert.doesNotMatch(JSON.stringify(request), /\+962|quick sell/u, "no phone or name goes to the model");
  const asked = await turn(cookie, conv, "مستعمل، 120 دينار");
  assert.equal(asked.payload.draft.unitPrice, "120");
  assert.equal(asked.payload.draft.attributes.condition, "مستعمل");
  assert.equal(asked.payload.draftStep, "area");
  const done = await turn(cookie, conv, "عمان");
  assert.equal(done.payload.draftStep, "review");
  assert.deepEqual(done.payload.draftReview.missingFields, []);
});

test("QS-7 «هذه هي» with the photo describes nothing: the photo fills the card and only the price is left", async () => {
  on();
  const cookie = await seller("pointing seller");
  const conv = await newChat(cookie);
  await turn(cookie, conv, "بدي أبيع");
  seen = phone();
  const card = await turn(cookie, conv, "هذه هي", [await uploadListingPhoto(`${origin}/api`, cookie)]);
  assert.match(card.payload.draft.description, /بثلاث كاميرات/u, card.body);
  assert.equal(card.payload.draft.sources.description, "IMAGE_INFERRED");
  assert.doesNotMatch(card.body, /الوصف/u);
  const priced = await turn(cookie, conv, "بـ30");
  assert.equal(priced.payload.draft.unitPrice, "30", priced.body);
  assert.doesNotMatch(priced.body, /صف العرض/u);
  // Without a description in the reading, the item's name stands in for it.
  const plain = await newChat(cookie);
  await turn(cookie, plain, "بدي أبيع");
  seen = phone().filter((item) => item.field !== "description");
  const named = await turn(cookie, plain, "تفضل هاي صورته", [await uploadListingPhoto(`${origin}/api`, cookie)]);
  assert.equal(named.payload.draft.description, "معروض للبيع: هاتف Samsung Galaxy S23 أسود.", named.body);
  assert.equal(named.payload.draft.sources.description, "DINAR_DERIVED");
  for (const words of ["هذه هي", "هاي صورتها يا جاسم", "تفضل"]) assert.equal(onlyPointsAtPhoto(words), true, words);
  for (const words of ["طاولة خشب", "هذه طاولة", "بـ30", "مستعمل"]) assert.equal(onlyPointsAtPhoto(words), false, words);
});

test("QS-3 the saved area and the one business name are on the card; a photo alone with the sale is enough", async () => {
  on();
  const cookie = await seller("place seller");
  const me = (await req("/auth/me", "GET", undefined, cookie)).data?.user ?? (await req("/account", "GET", undefined, cookie)).data?.user;
  const [row] = await db.select().from(users).where(eq(users.id, me.id));
  const saved = await savePlace(row!.id, "JO", { name: areaChoices("JO")[0]! });
  await db.insert(businessProfiles).values({ id: randomUUID(), ownerUserId: row!.id, marketId: "JO", displayName: "متجر النور", normalizedName: `متجر النور ${row!.id}`, categoryKey: "RETAIL", idempotencyKey: randomUUID() });
  const conv = await newChat(cookie);
  seen = phone([{ field: "condition", value: "جديد", confidence: 0.5, imageIndex: 0 }]);
  const card = await turn(cookie, conv, "أريد أن أبيع هذا", [await uploadListingPhoto(`${origin}/api`, cookie)]);
  assert.equal(card.payload.draft.area, saved.label);
  assert.equal(card.payload.draftReview.brand, "متجر النور");
  assert.equal(card.payload.draft.title, "هاتف Samsung Galaxy S23 أسود");
  assert.equal(card.payload.draft.attributes?.condition, undefined, "a photo does not prove the condition");
  const done = await turn(cookie, conv, "120 دينار");
  assert.equal(done.payload.draftStep, "review");
  assert.equal(done.payload.draftReview.brand, "متجر النور");
});

test("QS-4 a failed reading keeps the photo and asks only for the name", async () => {
  on();
  const cookie = await seller("failed photo");
  const conv = await newChat(cookie);
  await turn(cookie, conv, "أريد أن أبيع شيئًا");
  seen = undefined;
  const card = await turn(cookie, conv, "أريد انشر إعلان", [await uploadListingPhoto(`${origin}/api`, cookie)]);
  assert.ok(card.payload.draft.imageUrl);
  assert.equal(card.payload.draft.title, undefined);
  assert.match(card.body, /ما اسمه/u);
  const named = await turn(cookie, conv, "ايفون 13");
  assert.equal(named.payload.draft.title, "ايفون 13");
});

test("QS-6 a seller without a photo can still finish by words, and gets the card to review", async () => {
  on();
  const cookie = await seller("no photo");
  const conv = await newChat(cookie);
  await turn(cookie, conv, "أريد أن أبيع");
  let last = await turn(cookie, conv, "ايفون 13");
  assert.equal(last.payload.draftReview.awaitingPhoto, true);
  const answers: Record<string, string> = { category: "إلكترونيات", description: "هاتف نظيف بحالة ممتازة مع العلبة والشاحن", price: "200 دينار", area: "عمان", "attribute:condition": "مستعمل" };
  for (let i = 0; i < 6 && last.payload.draftStep !== "review"; i += 1) {
    const answer = answers[last.payload.draftStep];
    assert.ok(answer, `asked for ${last.payload.draftStep}: ${last.body}`);
    last = await turn(cookie, conv, answer);
  }
  assert.equal(last.payload.draftStep, "review");
  assert.equal(last.payload.draftReview.awaitingPhoto, undefined);
});

test("QS-5 with the switch off the first question is as before", async () => {
  on();
  process.env.DINAR_QUICK_SELL = "false";
  const cookie = await seller("switch off");
  const first = await turn(cookie, await newChat(cookie), "أريد أن أبيع شيئًا");
  assert.doesNotMatch(first.body, /أرسل صورة منتجك/u);
  assert.equal(first.payload.draftReview.brand, undefined);
  assert.equal(first.payload.draftReview.awaitingPhoto, undefined);
});
