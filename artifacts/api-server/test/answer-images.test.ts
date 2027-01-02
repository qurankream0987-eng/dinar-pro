/** Pictures in general answers: scripted search, scripted sites; no network, no provider, no money. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import app from "../src/app";
import { answerImagePath, answerImageUrl, imagesOf, imageType, withAnswerImages, withoutImagePaths } from "../src/ai/answer-images";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { conversationHistory } from "../src/ai/model-turn";
import { tavilySearchProvider } from "../src/ai/search-providers";
import { useWebReaderDependencies, type WebTransport } from "../src/ai/web-reader";
import { registerSearchProvider, type SearchHit } from "../src/ai/web-research";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.SESSION_SECRET ||= "answer-images-test-secret-of-forty-characters";
const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1A\n", "latin1"), Buffer.alloc(40)]);
const page = Buffer.from(`<title>Gifts</title><p>${"A wooden watch costs 25 JOD here. ".repeat(20)}</p>`);
const fetched: string[] = [];
const FILES: Record<string, { type: string; body: Buffer; location?: string }> = {
  "https://shop.example.org/gifts": { type: "text/html", body: page },
  "https://cdn.example.org/watch.png": { type: "image/png", body: PNG },
  "https://cdn.example.org/fake.png": { type: "image/png", body: Buffer.from("<html><script>1</script></html>") },
  "https://cdn.example.org/jump.png": { type: "", body: Buffer.alloc(0), location: "https://intranet.example.com/a.png" },
};
const transport: WebTransport = async (url, lookup) => {
  await new Promise<void>((resolve, reject) => lookup(url.hostname, {}, (error) => (error ? reject(error) : resolve())));
  fetched.push(url.toString());
  const file = FILES[url.toString()];
  return { status: file?.location ? 302 : file ? 200 : 404, headers: { "content-type": file?.type, location: file?.location }, body: file?.body ?? Buffer.alloc(0) };
};
const previousReader = useWebReaderDependencies({ transport, resolver: async (host) => (host === "intranet.example.com" ? ["10.0.0.9"] : ["93.184.216.34"]) });
const hit: SearchHit = { url: "https://shop.example.org/gifts", title: "Gifts", snippet: "x", images: [{ url: "https://cdn.example.org/logo.png" }, { url: "https://cdn.example.org/watch.png", description: "wooden watch" }, { url: "http://cdn.example.org/plain.png" }, { url: "https://10.0.0.1/a.png" }] };
const previousProvider = registerSearchProvider({ name: "scripted", search: async () => [hit] });
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { registerSearchProvider(previousProvider); useWebReaderDependencies(previousReader); server.close(); await pool.end(); });
const request = (path: string, method = "GET", body?: unknown, cookie = "") => fetch(base + path, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
async function account() {
  const phoneNumber = String(51_320_000 + ((Date.now() + process.pid) % 9_000));
  const start = (await (await request("/api/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber })).json()) as any;
  const verified = (await (await request("/api/auth/phone-verification/challenges/verify", "POST", { challengeId: start.challengeId, code: start.developmentCode })).json()) as any;
  const password = `Rs-${randomUUID().slice(0, 12)}!`;
  const made = await request("/api/auth/register", "POST", { displayName: "Ideas", accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.verificationToken });
  assert.equal(made.status, 201);
  const cookie = made.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await request("/api/account/market", "PATCH", { marketId: "JO" }, cookie)).status, 200);
  return cookie;
}

test("only safe https pictures of the results are kept; the site's own marks are not", () => {
  assert.deepEqual(imagesOf([hit]), [{ ref: "i1", url: "https://cdn.example.org/watch.png", site: "shop.example.org", page: "Gifts", description: "wooden watch" }]);
});

test("the server writes the path; an address or site from the model is dropped", () => {
  const block = (items: unknown[]) => `نص\n\`\`\`dinar-ideas\n${JSON.stringify({ title: "ت", items })}\n\`\`\`\nبعد`;
  const out = withAnswerImages(block([{ name: "ساعة", image: "i1" }, { name: "ب", image: "https://evil.example/a.png", site: "bank.example" }, { name: "ج", image: "i9" }]), imagesOf([hit]));
  const items = JSON.parse(out.match(/dinar-ideas\n([\s\S]*?)\n```/u)![1]!).items;
  assert.deepEqual(items, [{ name: "ساعة", image: answerImagePath("https://cdn.example.org/watch.png"), site: "shop.example.org" }, { name: "ب" }, { name: "ج" }]);
  assert.match(out, /^نص[\s\S]*بعد$/u);
  assert.equal(withAnswerImages("```dinar-ideas\n{broken\n```", []), "```dinar-ideas\n{broken\n```");
  const history = JSON.stringify(conversationHistory({ history: [{ actor: "ASSISTANT", body: out }] } as any));
  assert.match(history, /ساعة/u);
  assert.doesNotMatch(history, /answer-images/u, "a signed path is never paid for in the history");
  assert.doesNotThrow(() => JSON.parse(withoutImagePaths(out).match(/dinar-ideas\n([\s\S]*?)\n```/u)![1]!));
});

test("a token works only when this server signed it", () => {
  const token = answerImagePath("https://cdn.example.org/watch.png").split("/").at(-1)!;
  assert.equal(answerImageUrl(token), "https://cdn.example.org/watch.png");
  const other = Buffer.from("https://evil.example/x.png").toString("base64url");
  for (const bad of [`${other}.${token.split(".")[1]}`, token.slice(0, -1), `${token}.x`, "", "."]) assert.equal(answerImageUrl(bad), undefined);
  assert.equal(imageType(Buffer.from("<svg xmlns=")), undefined);
});

test("Tavily is asked for pictures only with the switch", async () => {
  const bodies: any[] = [];
  const answer = (async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return new Response(JSON.stringify({ results: [{ url: "https://a.example.org", title: "A", content: "c", images: ["https://a.example.org/1.png", { url: "https://a.example.org/2.png", description: "two" }, 5] }] })); }) as unknown as typeof fetch;
  const off = await tavilySearchProvider("k", answer).search("q", 3, AbortSignal.timeout(500));
  const on = await tavilySearchProvider("k", answer, true).search("q", 3, AbortSignal.timeout(500));
  assert.deepEqual([bodies[0].include_images, off[0]!.images, bodies[1].include_images, bodies[1].search_depth], [undefined, undefined, true, "basic"]);
  assert.deepEqual(on[0]!.images, [{ url: "https://a.example.org/1.png" }, { url: "https://a.example.org/2.png", description: "two" }]);
});

test("from the question to the picture: signed-in only, checked by content, never an internal address", async () => {
  process.env.DINAR_WEB_SEARCH_ENABLED = "true";
  let evidence = "";
  app.locals.conversationModelGateway = {
    providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/ideas" },
    async proposeToolCall(messages: unknown) {
      const seen = JSON.stringify(messages);
      const next = seen.includes("UNTRUSTED_EVIDENCE_ONLY")
        ? { name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: `فكرتان:\n\`\`\`dinar-ideas\n${JSON.stringify({ items: [{ name: "ساعة خشبية", image: "i1" }, { name: "كتاب" }] })}\n\`\`\`` }) }
        : { name: "searchWeb", arguments: JSON.stringify({ query: "أفكار هدايا" }) };
      if (seen.includes("UNTRUSTED_EVIDENCE_ONLY")) evidence = seen;
      return { id: "c", ...next, usage: { inputTokens: 1, outputTokens: 1 } } as any;
    },
  } as unknown as ConversationModelGateway;
  const cookie = await account();
  const ask = async () => {
    evidence = "";
    const { id } = (await (await request("/api/ai/conversations", "POST", {}, cookie)).json()) as { id: string };
    const raw = await (await request(`/api/ai/conversations/${id}/turns`, "POST", { message: "ابحث لي في الإنترنت عن أفكار هدايا رجالية مع المصادر" }, cookie)).text();
    const done = raw.split(/\r?\n/u).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
    const text = String(done?.assistantMessage?.body ?? raw);
    assert.match(text, /ساعة خشبية/u);
    return text;
  };
  delete process.env.DINAR_ANSWER_IMAGES;
  assert.doesNotMatch(await ask(), /answer-images/u);
  assert.doesNotMatch(evidence, /dinar-ideas/u, "off: the model is not told");
  process.env.DINAR_ANSWER_IMAGES = "true";
  try {
    const text = await ask();
    const path = text.match(/\/api\/ai\/answer-images\/[\w-]+\.[\w-]+/u)?.[0];
    assert.ok(path, `${text.slice(0, 1500)}\n${evidence.length}`);
    assert.match(evidence, /wooden watch/u);
    assert.doesNotMatch(evidence, /watch\.png/u, "the model sees names, not addresses");
    assert.equal((await request(path)).status, 401);
    const image = await request(path, "GET", undefined, cookie);
    assert.deepEqual([image.status, image.headers.get("content-type"), image.headers.get("x-content-type-options")], [200, "image/png", "nosniff"]);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
    fetched.length = 0;
    for (const url of ["https://cdn.example.org/fake.png", "https://cdn.example.org/jump.png", "https://intranet.example.com/a.png"])
      assert.equal((await request(answerImagePath(url), "GET", undefined, cookie)).status, 404, url);
    assert.ok(fetched.every((url) => !url.includes("intranet")));
    process.env.DINAR_ANSWER_IMAGES = "false";
    assert.equal((await request(path, "GET", undefined, cookie)).status, 404);
  } finally { delete process.env.DINAR_ANSWER_IMAGES; delete process.env.DINAR_WEB_SEARCH_ENABLED; }
});
