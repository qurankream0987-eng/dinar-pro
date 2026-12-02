/**
 * Commerce HTTP surface. Mounted under /api/v1/commerce/ behind the same host token and tenant
 * headers as the rest of Connect. Identity comes from the host; no route accepts a tenant id.
 */
import { ConnectError } from "../core/errors";
import type { CommerceEngine } from "../commerce/engine";
import type { BuyerInfo } from "../commerce/checkout";
import type { CanonicalCapabilityId, ProductSource } from "../commerce/types";

interface Context {
  tenantId: string;
  actorId: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function body(request: Request): Promise<Record<string, unknown>> {
  if (!/application\/json/i.test(request.headers.get("content-type") ?? "")) {
    throw new ConnectError("INVALID_REQUEST", "المطلوب JSON");
  }
  const text = await request.text();
  if (text.length > 256 * 1024) throw new ConnectError("INVALID_REQUEST", "حجم الطلب كبير");
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    return parsed as Record<string, unknown>;
  } catch {
    throw new ConnectError("INVALID_REQUEST", "JSON غير صالح");
  }
}

const str = (value: unknown, field: string, max = 200): string => {
  if (typeof value !== "string" || !value.trim()) throw new ConnectError("INVALID_REQUEST", `${field} مطلوب`);
  return value.slice(0, max);
};

export async function commerceRoute(request: Request, url: URL, ctx: Context, engine: CommerceEngine): Promise<Response> {
  const path = url.pathname;

  if (path === "/api/v1/commerce/merchants" && request.method === "GET") {
    return json({ merchants: engine.listMerchants(ctx.tenantId) });
  }

  if (path === "/api/v1/commerce/merchants" && request.method === "POST") {
    const input = await body(request);
    const source = typeof input.source === "string" ? (input.source as ProductSource) : "NATIVE";
    const registered = await engine.registerMerchant({
      tenantId: ctx.tenantId,
      name: str(input.name, "اسم التاجر", 120),
      domain: str(input.domain, "نطاق التاجر", 253),
      ...(typeof input.logoUrl === "string" ? { logoUrl: input.logoUrl } : {}),
      source,
      ...(typeof input.checkoutBaseUrl === "string" ? { checkoutBaseUrl: input.checkoutBaseUrl } : {}),
      ...(Array.isArray(input.declaredCapabilities)
        ? { declaredCapabilities: input.declaredCapabilities.filter((id): id is CanonicalCapabilityId => typeof id === "string") }
        : {}),
      ...(Array.isArray(input.products) ? { products: input.products as never } : {}),
    });
    return json(registered, 201);
  }

  if (path === "/api/v1/commerce/products" && request.method === "GET") {
    const query = (url.searchParams.get("q") ?? "").slice(0, 160);
    const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit") ?? 20)));
    return json(engine.search(ctx.tenantId, query, limit));
  }

  const productMatch = /^\/api\/v1\/commerce\/products\/([A-Za-z0-9_.:-]{1,120})\/([A-Za-z0-9_.:-]{1,120})$/.exec(path);
  if (productMatch && request.method === "GET") {
    return json({ card: engine.cardFor(ctx.tenantId, productMatch[1]!, productMatch[2]!) });
  }

  if (path === "/api/v1/commerce/cart" && request.method === "GET") {
    return json({ cart: engine.cart.getCart(ctx.tenantId, ctx.actorId) });
  }

  if (path === "/api/v1/commerce/cart/items" && request.method === "POST") {
    const input = await body(request);
    const key = request.headers.get("idempotency-key")?.slice(0, 120) ?? undefined;
    const result = engine.addToCart({
      tenantId: ctx.tenantId,
      userId: ctx.actorId,
      merchantId: str(input.merchantId, "التاجر", 120),
      productId: str(input.productId, "المنتج", 120),
      variantId: str(input.variantId, "الخيار", 120),
      quantity: typeof input.quantity === "number" ? input.quantity : 1,
      ...(key ? { idempotencyKey: key } : {}),
    });
    return json({ cart: result.cart, item: result.item, replayed: result.replayed }, result.replayed ? 200 : 201);
  }

  const itemMatch = /^\/api\/v1\/commerce\/cart\/items\/([0-9a-fA-F-]{36})$/.exec(path);
  if (itemMatch && request.method === "PATCH") {
    const input = await body(request);
    const quantity = typeof input.quantity === "number" ? input.quantity : Number.NaN;
    if (!Number.isInteger(quantity)) throw new ConnectError("INVALID_REQUEST", "الكمية يجب أن تكون عددًا صحيحًا");
    return json({ cart: engine.cart.setQuantity(ctx.tenantId, ctx.actorId, itemMatch[1]!, quantity) });
  }
  if (itemMatch && request.method === "DELETE") {
    return json({ cart: engine.cart.removeItem(ctx.tenantId, ctx.actorId, itemMatch[1]!) });
  }

  if (path === "/api/v1/commerce/cart/revalidate" && request.method === "POST") {
    return json({ cart: await engine.revalidate(ctx.tenantId, ctx.actorId) });
  }

  if (path === "/api/v1/commerce/checkout" && request.method === "POST") {
    const input = await body(request);
    const buyer = input.buyer && typeof input.buyer === "object" ? (input.buyer as BuyerInfo) : undefined;
    return json(engine.createCheckout(ctx.tenantId, ctx.actorId, buyer), 201);
  }

  const checkoutMatch = /^\/api\/v1\/commerce\/checkout\/([0-9a-fA-F-]{36})(?:\/(review|buyer|authorize|complete|cancel))?$/.exec(path);
  if (checkoutMatch) {
    const id = checkoutMatch[1]!;
    const action = checkoutMatch[2];
    if (!action && request.method === "GET") return json({ session: engine.checkout.get(ctx.tenantId, id) });
    if (action === "review" && request.method === "GET") return json({ review: engine.checkout.review(ctx.tenantId, id) });
    if (action === "buyer" && request.method === "POST") {
      const input = await body(request);
      return json({
        session: engine.checkout.provideBuyer(ctx.tenantId, id, {
          email: str(input.email, "البريد", 200),
          name: str(input.name, "الاسم", 120),
          ...(typeof input.address === "string" ? { address: input.address.slice(0, 500) } : {}),
        }),
      });
    }
    if (action === "authorize" && request.method === "POST") {
      const input = await body(request);
      return json({
        session: await engine.authorize(ctx.tenantId, ctx.actorId, id, {
          confirm: input.confirm === true,
          ...(typeof input.handoffUrl === "string" ? { handoffUrl: input.handoffUrl } : {}),
        }),
      });
    }
    if (action === "complete" && request.method === "POST") {
      const input = await body(request);
      const fact = {
        providerOrderId: str(input.providerOrderId, "معرّف الطلب", 120),
        state: typeof input.state === "string" ? input.state : "confirmed",
        ...(typeof input.trackingUrl === "string" ? { trackingUrl: input.trackingUrl.slice(0, 500) } : {}),
      };
      return json(engine.complete(ctx.tenantId, id, fact, input.verified === true), 201);
    }
    if (action === "cancel" && request.method === "POST") {
      const input = await body(request);
      return json({ session: engine.checkout.cancel(ctx.tenantId, id, typeof input.reason === "string" ? input.reason : "USER_CANCELLED") });
    }
  }

  if (path === "/api/v1/commerce/orders" && request.method === "GET") {
    return json({ orders: engine.orders(ctx.tenantId, ctx.actorId) });
  }

  const orderMatch = /^\/api\/v1\/commerce\/orders\/([0-9a-fA-F-]{36})$/.exec(path);
  if (orderMatch && request.method === "GET") return json({ order: engine.order(ctx.tenantId, orderMatch[1]!) });

  return json({ error: { code: "NOT_FOUND", message: "مسار تجاري غير موجود" } }, 404);
}
