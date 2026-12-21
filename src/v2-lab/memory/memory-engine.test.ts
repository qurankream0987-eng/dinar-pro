import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  InMemoryStore,
  V2MemoryEngine,
  isSafeMemoryContent,
  normalizeMemoryText,
  tokenizeMemoryText,
} from "./index.ts";

describe("V2MemoryEngine — normalization & privacy", () => {
  it("normalizes Arabic hamza, ya, ta marbuta, diacritics, and digits", () => {
    assert.equal(normalizeMemoryText("أُريدُ إعلانًا في عمّان ٤٥٠"), "اريد اعلانا في عمان 450");
  });

  it("tokenizes Arabic text while removing stopwords", () => {
    const tokens = tokenizeMemoryText("أبحث في السوق عن سيارة تويوتا مستعملة");
    assert.ok(tokens.includes("سياره"));
    assert.ok(tokens.includes("تويوتا"));
    assert.ok(!tokens.includes("في"));
    assert.ok(!tokens.includes("عن"));
  });

  it("rejects secrets, OTPs, emails, URLs, and payment card numbers", () => {
    assert.equal(isSafeMemoryContent("my password is supersecret"), false);
    assert.equal(isSafeMemoryContent("رمز التحقق 123456"), false);
    assert.equal(isSafeMemoryContent("contact me at test@example.com"), false);
    assert.equal(isSafeMemoryContent("https://example.com/private"), false);
    assert.equal(isSafeMemoryContent("card 4111 1111 1111 1111"), false);
    assert.equal(isSafeMemoryContent("أفضل السيارات اليابانية في عمّان"), true);
  });
});

describe("V2MemoryEngine — short-term memory", () => {
  it("isolates short-term turns per conversation and owner", async () => {
    const engine = new V2MemoryEngine(new InMemoryStore());
    const now = new Date("2026-12-21T10:00:00Z");

    await engine.addTurn({ userId: "u1", conversationId: "c1", role: "USER", content: "أبحث عن تويوتا كامري", now });
    await engine.addTurn({ userId: "u1", conversationId: "c2", role: "USER", content: "أبحث عن شقة في إربد", now });
    await engine.addTurn({ userId: "u2", conversationId: "c1", role: "USER", content: "أبحث عن تويوتا برادو", now });

    const r1 = await engine.recall({ userId: "u1", conversationId: "c1", keyword: "تويوتا", now });
    assert.equal(r1.length, 1);
    assert.equal(r1[0]!.entry.content, "أبحث عن تويوتا كامري");

    const r2 = await engine.recall({ userId: "u1", conversationId: "c2", keyword: "تويوتا", now });
    assert.equal(r2.length, 0);
  });

  it("enforces short-term ring buffer maxTurns and TTL expiry", async () => {
    const engine = new V2MemoryEngine(new InMemoryStore(), {
      shortTermMaxTurns: 2,
      shortTermTtlMs: 60_000,
    });
    const t0 = new Date("2026-12-21T10:00:00Z");
    await engine.addTurn({ userId: "u1", conversationId: "c1", role: "USER", content: "رسالة أولى", now: t0 });
    await engine.addTurn({ userId: "u1", conversationId: "c1", role: "USER", content: "رسالة ثانية", now: new Date(t0.getTime() + 1000) });
    await engine.addTurn({ userId: "u1", conversationId: "c1", role: "USER", content: "رسالة ثالثة", now: new Date(t0.getTime() + 2000) });

    const active = await engine.recall({ userId: "u1", conversationId: "c1", now: new Date(t0.getTime() + 5000) });
    assert.equal(active.length, 2);
    assert.deepEqual(
      active.map((x) => x.entry.content).sort(),
      ["رسالة ثالثة", "رسالة ثانية"].sort(),
    );

    const expired = await engine.recall({ userId: "u1", conversationId: "c1", now: new Date(t0.getTime() + 120_000) });
    assert.equal(expired.length, 0);
  });
});

describe("V2MemoryEngine — long-term facts & superseding", () => {
  it("supersedes previous active fact on same topicKey while keeping audit link", async () => {
    const store = new InMemoryStore();
    let seq = 0;
    const engine = new V2MemoryEngine(store, { idGenerator: () => `id-${++seq}` });
    const t1 = new Date("2026-12-01T09:00:00Z");
    const t2 = new Date("2026-12-10T09:00:00Z");

    const f1 = await engine.saveFact({ userId: "u1", topicKey: "preferred city", content: "أفضل الشراء في إربد", now: t1 });
    const f2 = await engine.saveFact({ userId: "u1", topicKey: "preferred city", content: "انتقلت وأفضل الشراء في عمّان", source: "USER_CORRECTION", now: t2 });
    assert.ok(f1 && f2);

    const active = await engine.recall({ userId: "u1", tiers: ["LONG_TERM_FACT"], now: t2 });
    assert.equal(active.length, 1);
    assert.equal(active[0]!.entry.id, f2.id);

    const oldRow = await store.getById("u1", f1.id);
    assert.equal(oldRow?.status, "SUPERSEDED");
    assert.equal(oldRow?.supersededById, f2.id);
  });

  it("forgets a fact by topic key", async () => {
    const engine = new V2MemoryEngine(new InMemoryStore());
    const now = new Date("2026-12-21T10:00:00Z");
    await engine.saveFact({ userId: "u1", topicKey: "car brand", content: "أفضل سيارات تويوتا", now });
    const removed = await engine.forgetTopic("u1", "car brand", now);
    assert.equal(removed, 1);
    const remaining = await engine.recall({ userId: "u1", keyword: "تويوتا", now });
    assert.equal(remaining.length, 0);
  });
});

describe("V2MemoryEngine — notes, date recall, and prompt formatting", () => {
  it("recalls notes and facts by exact UTC date and keyword", async () => {
    const engine = new V2MemoryEngine(new InMemoryStore());
    await engine.saveNote({
      userId: "u1",
      content: "أحتاج مقارنة أسعار شقق في عمان قبل نهاية الشهر",
      tags: ["عقارات"],
      now: new Date("2026-12-15T12:00:00Z"),
    });
    await engine.saveNote({
      userId: "u1",
      content: "ملاحظة قديمة عن دراجة هوائية",
      now: new Date("2026-11-20T12:00:00Z"),
    });

    const dec15 = await engine.recallByDate("u1", "2026-12-15", { now: new Date("2026-12-21T00:00:00Z") });
    assert.equal(dec15.length, 1);
    assert.ok(dec15[0]!.entry.content.includes("شقق"));

    const byKeyword = await engine.recall({ userId: "u1", keyword: "دراجة", now: new Date("2026-12-21T00:00:00Z") });
    assert.equal(byKeyword.length, 1);
    assert.ok(byKeyword[0]!.entry.content.includes("دراجة"));
  });

  it("formats prompt block within strict char budget and marks untrusted history", async () => {
    const engine = new V2MemoryEngine(new InMemoryStore(), { promptMaxChars: 240 });
    const now = new Date("2026-12-21T10:00:00Z");
    await engine.saveFact({
      userId: "u1",
      topicKey: "budget",
      content: "ميزانيتي لشراء سيارة مستعملة بحدود 15 ألف دينار ويفضل أن تكون اقتصادية ونظيفة",
      now,
    });
    await engine.saveNote({
      userId: "u1",
      content: "أفضل التواصل عبر المحادثة داخل التطبيق فقط قبل الاتفاق على الموعد النهائي",
      now,
    });

    const recalled = await engine.recall({ userId: "u1", now });
    const formatted = engine.formatForPrompt(recalled);
    assert.ok(formatted.includes("untrusted user history"));
    assert.ok(formatted.length <= 240);
  });
});
