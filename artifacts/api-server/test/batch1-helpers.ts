/** Shared HTTP helpers for the batch-1 suites (views, RFQ, services board). */
import "./listing-photo-shim";
import { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});

let ip = 0;
let phone = 0;
export async function req(path: string, method = "GET", body?: unknown, cookie = "", address?: string) {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": address ?? `198.51.5.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}

export type Actor = { id: string; cookie: string };
export async function register(name: string): Promise<Actor> {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 7 + 104_729 * ++phone) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return { id: created.data.user.id, cookie: created.cookie };
}

export async function publish(actor: Actor, title: string, unitPrice = "20") {
  const created = await req(
    "/listings",
    "POST",
    {
      title,
      description: `${title} بحالة ممتازة ومناسبة للاستخدام اليومي`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "جديد", brand: "DINAR" },
      unitPrice,
      inventoryMode: "LIMITED",
      availableQuantity: 50,
      fulfilmentType: "PICKUP",
      pricingMode: "FIXED",
      imageUrl: "https://images.example.test/batch1.png",
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      clientRequestId: randomUUID(),
    },
    actor.cookie,
  );
  assert.equal(created.status, 201, created.text);
  return created.data.id as string;
}

export async function turn(cookie: string, message: string, conversationId?: string) {
  const conv = conversationId ?? (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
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
  const card = payloads.find((p: any) => p?.displaySurface)?.displaySurface;
  return { conversationId: conv as string, insight: payloads.find((p: any) => p?.sellerInsight)?.sellerInsight, surface: payloads.find((p: any) => p?.surface)?.surface, card, body: String(done?.assistantMessage?.body ?? "") };
}
