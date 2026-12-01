import { randomBytes } from "node:crypto";
import { silentLogger } from "../src/core/logger";
import { defaultPolicy } from "../src/net/guard";
import { ConnectService } from "../src/service/connect-service";
import { openTestDatabase } from "../src/store/db";
import { Vault } from "../src/vault/vault";

export function policyFor(origin: string, overrides: Partial<ReturnType<typeof defaultPolicy>> = {}) {
  return defaultPolicy({
    allowHttp: true,
    allowLoopback: true,
    allowedOrigins: [origin],
    timeoutMs: 4_000,
    ...overrides,
  });
}

export function newService(origin: string, overrides: Partial<ReturnType<typeof defaultPolicy>> = {}) {
  const db = openTestDatabase();
  const vault = Vault.fromKey(randomBytes(32));
  const service = new ConnectService({ db, vault, policy: policyFor(origin, overrides), logger: silentLogger });
  const tenant = service.store.createTenant("متجر الاختبار");
  return { service, db, vault, tenantId: tenant.id, actorId: "owner-1" };
}

export function errorCode(error: unknown): string {
  return (error as { code?: string })?.code ?? "NO_CODE";
}
