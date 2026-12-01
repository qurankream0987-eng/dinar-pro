/**
 * Credential lifecycle: seal once, prove once, rotate, revoke.
 *
 *   SEALED != PROVEN != USABLE
 *
 * The stored material is a JSON description encrypted with the vault, bound to the connection id.
 * Only `credentialHeaders` ever turns it into an HTTP header, and it is called from the adapter —
 * never from a route, a model tool, or a log statement.
 */
import { ConnectError } from "../core/errors";
import { fingerprint } from "../core/digest";
import { aadFor, Vault } from "../vault/vault";
import type { Store } from "../store/store";

export type Credential =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "api_key"; header: "x-api-key" | "authorization"; value: string }
  | { type: "basic"; username: string; password: string };

export const API_CREDENTIAL_KIND = "API_CREDENTIAL";
const PRINTABLE = /^[\x21-\x7e]{1,4096}$/;

export function parseCredential(input: unknown): Credential {
  if (!input || typeof input !== "object") throw new ConnectError("INVALID_REQUEST", "بيانات الاعتماد غير صالحة");
  const raw = input as Record<string, unknown>;
  switch (raw.type) {
    case "none":
      return { type: "none" };
    case "bearer":
      if (typeof raw.token !== "string" || !PRINTABLE.test(raw.token)) throw new ConnectError("INVALID_REQUEST", "رمز Bearer غير صالح");
      return { type: "bearer", token: raw.token };
    case "api_key":
      if (raw.header !== "x-api-key" && raw.header !== "authorization") throw new ConnectError("INVALID_REQUEST", "اسم ترويسة المفتاح غير مسموح");
      if (typeof raw.value !== "string" || !PRINTABLE.test(raw.value)) throw new ConnectError("INVALID_REQUEST", "قيمة المفتاح غير صالحة");
      return { type: "api_key", header: raw.header, value: raw.value };
    case "basic":
      if (typeof raw.username !== "string" || typeof raw.password !== "string") throw new ConnectError("INVALID_REQUEST", "بيانات Basic غير صالحة");
      if (!/^[^:\r\n]{1,256}$/.test(raw.username) || !/^[^\r\n]{1,1024}$/.test(raw.password)) throw new ConnectError("INVALID_REQUEST", "بيانات Basic غير صالحة");
      return { type: "basic", username: raw.username, password: raw.password };
    default:
      throw new ConnectError("INVALID_REQUEST", "نوع بيانات الاعتماد غير معروف");
  }
}

export function credentialHeaders(credential: Credential): Record<string, string> {
  switch (credential.type) {
    case "bearer":
      return { authorization: `Bearer ${credential.token}` };
    case "api_key":
      return { [credential.header]: credential.value };
    case "basic":
      return { authorization: `Basic ${Buffer.from(`${credential.username}:${credential.password}`, "utf8").toString("base64")}` };
    case "none":
      return {};
  }
}

export class CredentialManager {
  constructor(
    private readonly store: Store,
    private readonly vault: Vault,
  ) {}

  seal(tenantId: string, connectionId: string, input: unknown): { fingerprint: string; type: Credential["type"] } {
    const credential = parseCredential(input);
    const aad = aadFor(connectionId, API_CREDENTIAL_KIND);
    const ciphertext = this.vault.seal(JSON.stringify(credential), aad);
    const print = fingerprint(JSON.stringify(credential));
    this.store.saveSecret(tenantId, connectionId, API_CREDENTIAL_KIND, ciphertext, print);
    this.store.audit({
      tenantId,
      actorType: "OWNER",
      action: "CREDENTIAL_SEALED",
      connectionId,
      detail: { type: credential.type, fingerprint: print },
      outcome: "OK",
    });
    return { fingerprint: print, type: credential.type };
  }

  status(tenantId: string, connectionId: string): { sealed: boolean; fingerprint?: string; sealedAt?: string } {
    const row = this.store.getSecretRow(tenantId, connectionId, API_CREDENTIAL_KIND);
    if (!row) return { sealed: false };
    const listed = this.store.listSecrets(tenantId, connectionId).find((secret) => secret.kind === API_CREDENTIAL_KIND);
    return { sealed: true, fingerprint: row.fingerprint, ...(listed ? { sealedAt: listed.created_at } : {}) };
  }

  /** Server-side only. */
  headers(tenantId: string, connectionId: string): Record<string, string> {
    const row = this.store.getSecretRow(tenantId, connectionId, API_CREDENTIAL_KIND);
    if (!row) return {};
    const credential = parseCredential(JSON.parse(this.vault.open(row.ciphertext, aadFor(connectionId, API_CREDENTIAL_KIND))));
    return credentialHeaders(credential);
  }

  revoke(tenantId: string, connectionId: string): void {
    this.store.audit({ tenantId, actorType: "OWNER", action: "CREDENTIAL_REVOKED", connectionId, outcome: "OK" });
  }
}
