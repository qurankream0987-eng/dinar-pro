/**
 * OAuth discovery — RFC 8414 (authorization server metadata) and RFC 9728 (protected resource
 * metadata). We only *describe* what the provider publishes; registering a client stays the
 * owner's act, and tokens live in the vault.
 */
import { ConnectError } from "../core/errors";
import type { Evidence } from "../core/types";
import type { SafeHttpClient } from "../net/client";
import { assertUrlAllowed, type NetworkPolicy } from "../net/guard";

export interface OAuthServerMetadata {
  issuer: string | null;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  /** Dynamic Client Registration endpoint (RFC 7591), when published. */
  registrationEndpoint: string | null;
  /** The server accepts a Client ID Metadata Document as `client_id` (MCP authorization draft). */
  clientIdMetadataDocument: boolean;
  scopesSupported: string[];
  pkceMethods: string[];
  source: string;
}

export interface ResourceMetadata {
  resource: string | null;
  authorizationServers: string[];
  scopesSupported: string[];
  source: string;
}

export interface OAuthDiscovery {
  server: OAuthServerMetadata | null;
  resource: ResourceMetadata | null;
  evidence: Evidence[];
  notes: string[];
}

const JSON_ACCEPT = [/^application\/(?:[a-z0-9.-]+\/+)?json(?:\s*;|$)/i];

function stringList(value: unknown, max = 40): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length <= 200).slice(0, max);
}

async function getJson(client: SafeHttpClient, url: string): Promise<{ value: Record<string, unknown>; status: number } | null> {
  try {
    const response = await client.request(url, { accept: JSON_ACCEPT, maxBytes: 256 * 1024 });
    if (response.status !== 200) return null;
    const parsed = JSON.parse(response.text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return { value: parsed as Record<string, unknown>, status: response.status };
  } catch (error) {
    if (error instanceof ConnectError && /BLOCKED|UNSAFE|INVALID_URL/.test(error.code)) throw error;
    return null;
  }
}

export async function discoverOAuthMetadata(
  client: SafeHttpClient,
  origin: string,
  policy: NetworkPolicy,
): Promise<OAuthDiscovery> {
  const evidence: Evidence[] = [];
  const notes: string[] = [];
  const now = new Date().toISOString();
  const base = origin.replace(/\/$/, "");

  let resource: ResourceMetadata | null = null;
  const resourceDoc = await getJson(client, `${base}/.well-known/oauth-protected-resource`);
  if (resourceDoc) {
    const value = resourceDoc.value;
    resource = {
      resource: typeof value.resource === "string" ? value.resource : null,
      authorizationServers: stringList(value.authorization_servers, 10),
      scopesSupported: stringList(value.scopes_supported, 40),
      source: `${base}/.well-known/oauth-protected-resource`,
    };
    evidence.push({
      kind: "OBSERVED",
      source: resource!.source,
      fetchedAt: now,
      digest: "",
      note: "protected resource metadata (RFC 9728)",
    });
  }

  const asCandidates = [
    `${base}/.well-known/oauth-authorization-server`,
    `${base}/.well-known/openid-configuration`,
    ...(resource?.authorizationServers ?? []).map((server) => `${server.replace(/\/$/, "")}/.well-known/oauth-authorization-server`),
  ];

  for (const candidate of [...new Set(asCandidates)].slice(0, 4)) {
    try {
      assertUrlAllowed(candidate, policy);
    } catch {
      notes.push("عنوان خادم تفويض غير مقبول تم تجاهله");
      continue;
    }
    const document = await getJson(client, candidate);
    if (!document) continue;
    const value = document.value;
    if (typeof value.authorization_endpoint !== "string" || typeof value.token_endpoint !== "string") continue;
    try {
      assertUrlAllowed(value.authorization_endpoint, policy);
      assertUrlAllowed(value.token_endpoint, policy);
    } catch {
      notes.push("خادم تفويض يعلن نقاط نهاية غير مقبولة؛ تم تجاهله");
      continue;
    }
    let registrationEndpoint: string | null = null;
    if (typeof value.registration_endpoint === "string") {
      try {
        assertUrlAllowed(value.registration_endpoint, policy);
        registrationEndpoint = value.registration_endpoint;
      } catch {
        notes.push("نقطة تسجيل عميل غير مقبولة؛ تم تجاهلها");
      }
    }
    const server: OAuthServerMetadata = {
      issuer: typeof value.issuer === "string" ? value.issuer : null,
      authorizationEndpoint: value.authorization_endpoint,
      tokenEndpoint: value.token_endpoint,
      revocationEndpoint: typeof value.revocation_endpoint === "string" ? value.revocation_endpoint : null,
      registrationEndpoint,
      clientIdMetadataDocument:
        value.client_id_metadata_document_supported === true || value.client_id_metadata_documents_supported === true,
      scopesSupported: stringList(value.scopes_supported),
      pkceMethods: stringList(value.code_challenge_methods_supported, 4),
      source: candidate,
    };
    if (server.clientIdMetadataDocument) notes.push("الخادم يدعم مستند تعريف العميل (Client ID Metadata Document)");
    else if (registrationEndpoint) notes.push("الخادم يدعم تسجيل عميل ديناميكي (RFC 7591)");
    else notes.push("الخادم لا يعلن تسجيلًا ديناميكيًا؛ يلزم client_id مسجّل مسبقًا");
    evidence.push({
      kind: "OBSERVED",
      source: candidate,
      fetchedAt: now,
      digest: "",
      note: "authorization server metadata",
    });
    return { server, resource, evidence, notes };
  }

  return { server: null, resource, evidence, notes };
}
