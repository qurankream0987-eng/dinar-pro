/** A delivery company already approved in Connect, for the direct-order delivery suites. Its system is a stub. */
import { randomBytes, randomUUID } from "node:crypto";
import { businessProfiles, connectIntegrations, connectPartners, connectSites, connectTools, db } from "@workspace/db";
import { setConnectKindHint } from "../src/connect/capability-profile";
import { ConnectNetwork } from "../src/connect/network";

export type StubTool = { name: string; capability: string; properties: (string | [string, object])[]; required: string[]; operation: object };

/** Every call the company's system receives, answered by `answer`; nothing leaves the machine. */
export function stubCompanySystem(answer: (path: string) => object) {
  const sent: { path: string; body: string }[] = [];
  const dns = { async lookup() { return [{ address: "1.1.1.1", family: 4 as const }]; }, async resolveTxt() { return []; } };
  const network = new ConnectNetwork({ dns, transport: async (call: any) => {
    const url = new URL(call.url);
    sent.push({ path: decodeURIComponent(url.pathname + url.search), body: await call.text() });
    return Response.json(answer(url.pathname));
  } } as any);
  return { sent, network };
}

// Companies, written directly (the Connect review itself is covered by connect-partners).
export async function company(who: { id: string }, name: string, tools: StubTool[]) {
  const [businessId, partnerId, siteId, integrationId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.insert(businessProfiles).values({ id: businessId, ownerUserId: who.id, marketId: "JO", displayName: name, normalizedName: `${name}-${businessId}`, categoryKey: "DELIVERY", idempotencyKey: `od-${businessId}` } as any);
  await db.insert(connectPartners).values({ id: partnerId, businessId, marketId: "JO", status: "APPROVED" } as any);
  await db.insert(connectSites).values({ id: siteId, partnerId, hostname: `od-${partnerId.slice(0, 8)}.example`, status: "VERIFIED", challengeDigest: "0".repeat(64), challengeExpiresAt: new Date(Date.now() + 86_400_000), verifiedAt: new Date(Date.now() - 1000), validUntil: new Date(Date.now() + 30 * 86_400_000) } as any);
  const granted = tools.map((tool) => tool.capability);
  await db.insert(connectIntegrations).values({ id: integrationId, partnerId, siteId, name: `od-${integrationId.slice(0, 6)}`, kind: "WEBSITE", mode: "LIVE", status: "APPROVED", lifecycle: "VERIFIED", endpointUrl: `https://od-${integrationId.slice(0, 6)}.example/api`, capabilities: granted, grantedCapabilities: granted, revision: 1, approvedRevision: 1, verifiedAt: new Date(), config: { supportedCapabilities: granted } } as any);
  for (const tool of tools) {
    const write = ["CREATE", "CANCEL"].includes(tool.capability);
    const fields = { type: "object", properties: Object.fromEntries(tool.properties.map((property) => (typeof property === "string" ? [property, { type: "string" }] : property))), required: tool.required };
    await db.insert(connectTools).values({ id: randomUUID(), integrationId, name: tool.name, capability: tool.capability, access: write ? "WRITE" : "READ", status: "AUTHORIZED", inputSchemaSha256: randomBytes(32).toString("hex"), authorizedBy: who.id, authorizedAt: new Date(), ...(write ? { customerWrite: true } : { publicRead: true }), operation: { ...tool.operation, inputSchema: (tool.operation as { body?: boolean }).body ? { type: "object", properties: { body: fields }, required: ["body"] } : fields } } as any);
  }
  await setConnectKindHint(who.id, partnerId, "DELIVERY");
  return partnerId;
}
