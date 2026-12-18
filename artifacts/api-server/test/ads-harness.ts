/**
 * Jassim Ads test harness: a real app on a loopback port, real signed-in sellers, real published
 * listings and real conversation turns. Disposable local database only (the caller checks).
 */
import "./listing-photo-shim";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, offers } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";

export const run = randomUUID().slice(0, 5);
export const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
export const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
export async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.20.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
export type Actor = { id: string; cookie: string };
const phoneBase = 51_770_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
export async function account(label: string): Promise<Actor> {
  // Suites that run in one chain share a database, and their number ranges can overlap: a number
  // another suite already registered is refused (409), so the next free number is taken instead.
  for (let attempt = 0; ; attempt++) {
    const phoneNumber = String(phoneBase + 3 * offset++);
    const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
    const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
    const password = `Ad-${randomUUID().slice(0, 12)}!`;
    const c = await request("/auth/register", "POST", {
      displayName: `AdsWallet ${label}`,
      accountCountry: "KW",
      phoneCountryCode: "+965",
      phoneNumber,
      password,
      confirmPassword: password,
      acceptTerms: true,
      verificationToken: v.data.verificationToken,
    });
    if (c.status === 409 && attempt < 20) continue;
    assert.equal(c.status, 201, c.raw);
    assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
    return { id: c.data.user.id, cookie: c.cookie };
  }
}
export async function publish(seller: Actor, title: string, price: string, category: { label: string; id: string } = { label: "إلكترونيات", id: "electronics" }) {
  const photo = await uploadListingPhoto(base, seller.cookie);
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} — بحالة ممتازة مع العلبة`,
      category: category.label,
      categoryId: category.id,
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "مستعمل" },
      unitPrice: price,
      inventoryMode: "LIMITED",
      availableQuantity: 2,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    seller.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}
export async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
export async function turn(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  const raw = await response.text();
  const data = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => {
      try {
        return JSON.parse(line.slice(5));
      } catch {
        return null;
      }
    })
    .find((event) => event?.type === "complete");
  const blocks = data?.assistantMessage?.blocks ?? data?.blocks ?? [];
  const payload = blocks.find((block: any) => block?.payload?.card || block?.payload?.resultSetId)?.payload ?? {};
  return { status: response.status, data, raw, payload, card: payload.adsCampaign ?? null, body: String(data?.assistantMessage?.body ?? "") };
}

