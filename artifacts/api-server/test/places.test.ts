/** Places from the open data file: no network, no provider, no money; scripted model. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { asksForPlace, findPlaces, placesEnabled, placesFeedback, shopsOnMap, withoutPlacesFence } from "../src/ai/places";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
after(async () => { server.close(); await pool.end(); });
const names = (args: unknown) => findPlaces("JO", args).places.map((place) => place.name);

test("finds by kind, by name and by area, each place once", () => {
  const started = performance.now();
  const electronics = findPlaces("JO", { kinds: ["electronics_store"], area: "عبدون|Abdoun" });
  console.log("first search ms", Math.round(performance.now() - started));
  assert.equal(electronics.places.length, 6);
  assert.equal(electronics.areaKnown, true);
  assert.ok(electronics.places.every((place) => Math.abs(place.lat - 31.95) < 0.09 && Math.abs(place.lng - 35.88) < 0.09), JSON.stringify(electronics.places));
  assert.match(names({ words: ["Smart Buy"] })[0]!, /smart ?buy/iu);
  assert.ok(findPlaces("JO", { kinds: ["pharmacies", "pharmacy"], area: "إربد|Irbid" }).places.every((place) => /اربد|إربد|irbid/iu.test(place.address)));
  const phones = findPlaces("JO", { kinds: ["restaurant"] }).places.map((place) => place.phone);
  assert.equal(new Set(phones).size, phones.length);
  const again = performance.now();
  names({ kinds: ["restaurant"], words: ["منسف"], area: "الصويفية" });
  assert.ok(performance.now() - again < 400);
});

test("an unknown area or thing is said, never filled in", () => {
  assert.equal(findPlaces("JO", { kinds: ["pharmacy"], area: "زقزوقستان" }).areaKnown, false);
  const none = findPlaces("JO", { words: ["زقزوقزق"] });
  assert.deepEqual(none.places, []);
  assert.match(placesFeedback(none).rule, /never name a place/u);
  for (const args of [undefined, null, {}, { kinds: "x" }, { kinds: [1], words: [null], area: 5 }, { kinds: [""], words: ["ا"] }]) assert.deepEqual(names(args), []);
});

test("offered only with the switch, where there is data, and for a message that may want a place", () => {
  assert.equal(placesEnabled("JO", {}), false);
  assert.equal(placesEnabled("JO", { DINAR_PLACES: "true" } as NodeJS.ProcessEnv), true);
  assert.equal(placesEnabled("KW", { DINAR_PLACES: "true" } as NodeJS.ProcessEnv), false);
  for (const text of ["وين أشتري لابتوب في عمان؟", "أقرب صيدلية", "بدي مطعم منسف بعبدون", "where can I buy flowers"]) assert.ok(asksForPlace(text), text);
  for (const text of ["كم نصف ثلاثة أرباع", "اكتب لي رسالة اعتذار", "مرحبا"]) assert.ok(!asksForPlace(text), text);
});

test("shops on the map are not an order to track, and an order still is", () => {
  const on = { DINAR_PLACES: "true" } as NodeJS.ProcessEnv;
  assert.ok(shopsOnMap("وين محلات ورد قريبة في عمان على الخريطة؟", on));
  for (const text of ["اعرض الخريطة", "وين المندوب على الخريطة", "طلبي من المطعم على الخريطة"]) assert.ok(!shopsOnMap(text, on), text);
  assert.ok(!shopsOnMap("محلات ورد على الخريطة", {}));
});

test("a card written by the model is removed; the server's own is added after the answer", async () => {
  assert.equal(withoutPlacesFence('قبل\n```dinar-places\n{"items":[{"phone":"+962700000000"}]}\n```'), "قبل");
  assert.doesNotMatch(withoutPlacesFence('```dinar-places {"items":['), /dinar-places/u);
  const tools: string[][] = [];
  app.locals.conversationModelGateway = {
    providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/places" },
    async proposeToolCall(messages: unknown, offered: any[]) {
      tools.push((offered ?? []).map((tool) => String(tool?.name ?? tool?.function?.name)));
      const next = JSON.stringify(messages).includes("UNTRUSTED_EVIDENCE_ONLY") || !tools.at(-1)!.includes("findPlaces")
        ? { name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: 'هذه أماكن قريبة، اتصل أولًا.\n```dinar-places\n{"items":[{"name":"مزيف","lat":1,"lng":1,"phone":"+962700000000"}]}\n```' }) }
        : { name: "findPlaces", arguments: JSON.stringify({ kinds: ["flowers_and_gifts_store"], area: "عمان|Amman" }) };
      return { id: `c${tools.length}`, ...next, usage: { inputTokens: 1, outputTokens: 1 } } as any;
    },
  } as unknown as ConversationModelGateway;
  const post = (path: string, body: unknown, cookie = "", method = "POST") => fetch(base + path, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const phoneNumber = String(51_420_000 + ((Date.now() + process.pid) % 9_000));
  const start = (await (await post("/auth/phone-verification/challenges", { phoneCountryCode: "+965", phoneNumber })).json()) as any;
  const verified = (await (await post("/auth/phone-verification/challenges/verify", { challengeId: start.challengeId, code: start.developmentCode })).json()) as any;
  const password = `Rs-${randomUUID().slice(0, 12)}!`;
  const made = await post("/auth/register", { displayName: "Places", accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.verificationToken });
  assert.equal(made.status, 201);
  const cookie = made.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await post("/account/market", { marketId: "JO" }, cookie, "PATCH")).status, 200);
  const { id } = (await (await post("/ai/conversations", {}, cookie)).json()) as { id: string };
  const ask = async () => {
    const raw = await (await fetch(`${base}/ai/conversations/${id}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ message: "وين محلات ورد قريبة في عمان على الخريطة؟" }) })).text();
    const done = raw.split(/\r?\n/u).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
    return String(done?.assistantMessage?.body ?? raw);
  };
  delete process.env.DINAR_PLACES;
  assert.doesNotMatch(await ask(), /dinar-places|962700000000/u);
  assert.ok(tools.every((names) => !names.includes("findPlaces")));
  process.env.DINAR_PLACES = "true";
  try {
    const reply = await ask();
    assert.equal(reply.match(/```dinar-places/gu)?.length, 1, reply);
    assert.doesNotMatch(reply, /مزيف|962700000000/u);
    assert.equal(JSON.parse(reply.match(/dinar-places\n([\s\S]*?)\n```/u)![1]!).items.length, 6);
    assert.deepEqual(tools.at(-1)!.filter((name) => name !== "dinarConversationTurn"), [], "no tool follows open data");
  } finally { delete process.env.DINAR_PLACES; }
});
