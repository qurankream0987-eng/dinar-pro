/**
 * OAuth 2.0 / 2.1 (authorization code + PKCE), per connected system.
 *
 * The owner authorizes Jassim's client against *their* system; we never share one grant between
 * connections and never read a token outside the vault. State + PKCE verifier are single-use and
 * bound to the connection id, so a callback for connection A cannot complete connection B.
 *
 *   STARTED != COMPLETED != USABLE
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ConnectError } from "../core/errors";
import type { SafeHttpClient } from "../net/client";
import type { NetworkPolicy } from "../net/guard";
import { assertUrlAllowed } from "../net/guard";
import { aadFor, Vault } from "../vault/vault";
import type { Store } from "../store/store";

const STATE_KIND = "OAUTH_STATE";
const CLIENT_KIND = "OAUTH_CLIENT";
const GRANT_KIND = "OAUTH_GRANT";
const STATE_TTL_MS = 10 * 60_000;

export interface OAuthClientConfig {
  clientId: string;
  clientSecret?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  scopes: string[];
  redirectUri: string;
}

interface StoredClient {
  clientId: string;
  clientSecret: string | null;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  scopes: string[];
  redirectUri: string;
}

interface StoredState {
  state: string;
  verifier: string;
  redirectUri: string;
  connectionId: string;
  createdAt: string;
}

interface StoredGrant {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  scope: string;
  expiresAt: string;
}

const TOKEN_JSON = /^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i;

export class OAuthManager {
  constructor(
    private readonly store: Store,
    private readonly vault: Vault,
    private readonly client: SafeHttpClient,
    private readonly policy: NetworkPolicy,
  ) {}

  async start(tenantId: string, connectionId: string, actorId: string, input: OAuthClientConfig) {
    const connection = this.store.requireConnection(tenantId, connectionId);
    if (connection.status !== "ACTIVE") throw new ConnectError("CONNECTION_REVOKED", "هذا الاتصال ملغى");
    assertUrlAllowed(input.authorizationEndpoint, this.policy);
    assertUrlAllowed(input.tokenEndpoint, this.policy);
    if (!/^[A-Za-z0-9._~-]{6,200}$/.test(input.clientId)) throw new ConnectError("INVALID_REQUEST", "client_id غير صالح");
    if (!/^https?:\/\//.test(input.redirectUri)) throw new ConnectError("INVALID_REQUEST", "عنوان العودة غير صالح");
    if (input.clientSecret && !/^[\x21-\x7e]{4,4096}$/.test(input.clientSecret)) {
      throw new ConnectError("INVALID_REQUEST", "client_secret غير صالح");
    }

    const client: StoredClient = {
      clientId: input.clientId,
      clientSecret: input.clientSecret ?? null,
      tokenEndpoint: input.tokenEndpoint,
      revocationEndpoint: input.revocationEndpoint ?? null,
      scopes: input.scopes.slice(0, 20),
      redirectUri: input.redirectUri,
    };
    this.store.saveSecret(
      tenantId,
      connectionId,
      CLIENT_KIND,
      this.vault.seal(JSON.stringify(client), aadFor(connectionId, CLIENT_KIND)),
      input.clientId.slice(0, 8),
    );

    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const stored: StoredState = {
      state,
      verifier,
      redirectUri: input.redirectUri,
      connectionId,
      createdAt: new Date().toISOString(),
    };
    this.store.saveSecret(
      tenantId,
      connectionId,
      STATE_KIND,
      this.vault.seal(JSON.stringify(stored), aadFor(connectionId, STATE_KIND)),
      state.slice(0, 12),
    );

    const url = new URL(input.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", input.clientId);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    if (client.scopes.length) url.searchParams.set("scope", client.scopes.join(" "));

    this.store.audit({
      tenantId,
      actorType: "OWNER",
      actorId,
      action: "OAUTH_STARTED",
      connectionId,
      detail: { scopes: client.scopes },
      outcome: "OK",
    });
    return { authorizationUrl: url.href, state, expiresInSeconds: STATE_TTL_MS / 1000 };
  }

  async complete(tenantId: string, connectionId: string, actorId: string, input: { code: string; state: string }) {
    const stateRow = this.store.getSecretRow(tenantId, connectionId, STATE_KIND);
    if (!stateRow || !stateRow.ciphertext) throw new ConnectError("OAUTH_STATE_INVALID", "لا يوجد طلب تفويض معلّق لهذا الاتصال");
    const stored = JSON.parse(this.vault.open(stateRow.ciphertext, aadFor(connectionId, STATE_KIND))) as StoredState;
    if (stored.connectionId !== connectionId) throw new ConnectError("OAUTH_STATE_INVALID", "الطلب يخص اتصالًا آخر");
    const left = Buffer.from(stored.state, "utf8");
    const right = Buffer.from(input.state, "utf8");
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new ConnectError("OAUTH_STATE_INVALID", "حالة التفويض لا تطابق الطلب");
    }
    if (Date.now() - Date.parse(stored.createdAt) > STATE_TTL_MS) {
      throw new ConnectError("OAUTH_STATE_INVALID", "انتهت صلاحية طلب التفويض");
    }
    const client = this.readClient(tenantId, connectionId);
    if (!client) throw new ConnectError("OAUTH_STATE_INVALID", "بيانات العميل غير محفوظة");

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: stored.redirectUri,
      client_id: client.clientId,
      code_verifier: stored.verifier,
    });
    if (client.clientSecret) form.set("client_secret", client.clientSecret);
    const grant = await this.exchange(tenantId, connectionId, client, form, null);

    this.store.saveSecret(
      tenantId,
      connectionId,
      GRANT_KIND,
      this.vault.seal(JSON.stringify(grant), aadFor(connectionId, GRANT_KIND)),
      grant.accessToken.slice(0, 6),
    );
    // The verifier is single-use: a replayed callback finds nothing to consume.
    this.store.saveSecret(tenantId, connectionId, STATE_KIND, "", "consumed");
    this.store.audit({
      tenantId,
      actorType: "OWNER",
      actorId,
      action: "OAUTH_COMPLETED",
      connectionId,
      detail: { scope: grant.scope, expiresAt: grant.expiresAt },
      outcome: "OK",
    });
    return { connected: true, scope: grant.scope, expiresAt: grant.expiresAt };
  }

  async refresh(tenantId: string, connectionId: string, actorId: string) {
    const current = this.readGrant(tenantId, connectionId);
    if (!current) throw new ConnectError("OAUTH_NOT_SUPPORTED", "لا يوجد تفويض محفوظ لهذا الاتصال");
    if (!current.refreshToken) throw new ConnectError("OAUTH_NOT_SUPPORTED", "المزوّد لم يمنح رمز تجديد");
    const client = this.readClient(tenantId, connectionId);
    if (!client) throw new ConnectError("OAUTH_STATE_INVALID", "بيانات العميل غير محفوظة");
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: current.refreshToken,
      client_id: client.clientId,
    });
    if (client.clientSecret) form.set("client_secret", client.clientSecret);
    const grant = await this.exchange(tenantId, connectionId, client, form, current.refreshToken);
    this.store.saveSecret(
      tenantId,
      connectionId,
      GRANT_KIND,
      this.vault.seal(JSON.stringify(grant), aadFor(connectionId, GRANT_KIND)),
      grant.accessToken.slice(0, 6),
    );
    this.store.audit({
      tenantId,
      actorType: "OWNER",
      actorId,
      action: "OAUTH_COMPLETED",
      connectionId,
      detail: { refreshed: true, expiresAt: grant.expiresAt },
      outcome: "OK",
    });
    return { connected: true, scope: grant.scope, expiresAt: grant.expiresAt };
  }

  disconnect(tenantId: string, connectionId: string, actorId: string) {
    const current = this.readGrant(tenantId, connectionId);
    this.store.saveSecret(tenantId, connectionId, GRANT_KIND, "", "revoked");
    this.store.audit({
      tenantId,
      actorType: "OWNER",
      actorId,
      action: "CREDENTIAL_REVOKED",
      connectionId,
      detail: { kind: GRANT_KIND, providerRevoked: false },
      outcome: "OK",
    });
    return { disconnected: true, providerRevoked: false, hadGrant: Boolean(current) };
  }

  status(tenantId: string, connectionId: string) {
    const grant = this.readGrant(tenantId, connectionId);
    if (!grant) return { connected: false, expiresAt: null, canRefresh: false, expired: false };
    return {
      connected: Date.parse(grant.expiresAt) > Date.now(),
      expiresAt: grant.expiresAt,
      canRefresh: Boolean(grant.refreshToken),
      expired: Date.parse(grant.expiresAt) <= Date.now(),
    };
  }

  /** Server-side only. Refreshes an access token that is about to expire. */
  async accessToken(tenantId: string, connectionId: string): Promise<string | null> {
    const grant = this.readGrant(tenantId, connectionId);
    if (!grant) return null;
    if (Date.parse(grant.expiresAt) > Date.now() + 30_000) return grant.accessToken;
    if (!grant.refreshToken) return null;
    try {
      await this.refresh(tenantId, connectionId, "system");
      return this.readGrant(tenantId, connectionId)?.accessToken ?? null;
    } catch {
      return null;
    }
  }

  async authHeaders(tenantId: string, connectionId: string): Promise<Record<string, string>> {
    const token = await this.accessToken(tenantId, connectionId);
    return token ? { authorization: `Bearer ${token}` } : {};
  }

  private readClient(tenantId: string, connectionId: string): StoredClient | null {
    const row = this.store.getSecretRow(tenantId, connectionId, CLIENT_KIND);
    if (!row || !row.ciphertext) return null;
    try {
      return JSON.parse(this.vault.open(row.ciphertext, aadFor(connectionId, CLIENT_KIND))) as StoredClient;
    } catch {
      return null;
    }
  }

  private readGrant(tenantId: string, connectionId: string): StoredGrant | null {
    const row = this.store.getSecretRow(tenantId, connectionId, GRANT_KIND);
    if (!row || !row.ciphertext) return null;
    try {
      return JSON.parse(this.vault.open(row.ciphertext, aadFor(connectionId, GRANT_KIND))) as StoredGrant;
    } catch {
      return null;
    }
  }

  private async exchange(
    tenantId: string,
    connectionId: string,
    client: StoredClient,
    form: URLSearchParams,
    previousRefresh: string | null,
  ): Promise<StoredGrant> {
    assertUrlAllowed(client.tokenEndpoint, this.policy);
    const response = await this.client.request(client.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form.toString(),
      accept: [TOKEN_JSON],
    });
    if (response.status >= 400) {
      this.store.audit({
        tenantId,
        actorType: "SYSTEM",
        action: "OAUTH_FAILED",
        connectionId,
        detail: { status: response.status },
        outcome: "FAILED",
      });
      throw new ConnectError("OAUTH_EXCHANGE_FAILED", "رفض المزوّد تبادل رمز التفويض");
    }
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(response.text);
      if (!parsed || typeof parsed !== "object") throw new Error("shape");
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new ConnectError("OAUTH_EXCHANGE_FAILED", "رد المزوّد ليس JSON صالحًا");
    }
    if (typeof payload.access_token !== "string" || !/^[\x21-\x7e]{8,8192}$/.test(payload.access_token)) {
      throw new ConnectError("OAUTH_EXCHANGE_FAILED", "لم يُعد المزوّد رمز وصول صالحًا");
    }
    const expiresIn = typeof payload.expires_in === "number" && payload.expires_in > 0 ? Math.min(payload.expires_in, 86_400) : 3600;
    return {
      accessToken: payload.access_token,
      refreshToken:
        typeof payload.refresh_token === "string" && /^[\x21-\x7e]{4,8192}$/.test(payload.refresh_token)
          ? payload.refresh_token
          : previousRefresh,
      tokenType: typeof payload.token_type === "string" ? payload.token_type : "Bearer",
      scope: typeof payload.scope === "string" ? payload.scope.slice(0, 400) : "",
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }
}
