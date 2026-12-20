/**
 * Server-side Railway writer for the owner secret-intake workspace. Acceptance ONLY.
 *
 * Defence in depth (all must hold before any write):
 *  1. The process runs inside the Acceptance service itself (Railway-injected RAILWAY_* ids
 *     equal the hard-coded ACCEPTANCE_TARGET), and DINAR_DEPLOYMENT_ENV is not "production".
 *  2. The management credential is a Railway PROJECT token (scoped by Railway to one environment);
 *     before writing, the token's own scope is read back and must be exactly the Acceptance
 *     project + environment. A token for any other environment is refused.
 *  3. Only variable names in the catalog's WRITABLE_FIELDS can be written.
 * Values pass through memory only: never logged, never stored, never returned.
 */
export const ACCEPTANCE_TARGET = Object.freeze({
  projectId: "3810e583-cc70-434c-b6fa-9ea15779f3c1",
  environmentId: "02ff44f4-9b4c-44ab-aaef-9c5917564db0",
  serviceId: "d8821c8e-7ddd-41ba-8c30-8f132584ba16",
  serviceName: "jassimai-acceptance-app",
  environmentName: "acceptance",
});
const ENDPOINT = "https://backboard.railway.com/graphql/v2";

export type TargetCheck = { ok: true } | { ok: false; reason: string };
export function checkRuntimeTarget(env: NodeJS.ProcessEnv = process.env): TargetCheck {
  if (env.DINAR_SECRETS_SETUP_ENABLED !== "true") return { ok: false, reason: "WORKSPACE_DISABLED" };
  if (env.DINAR_DEPLOYMENT_ENV === "production") return { ok: false, reason: "PRODUCTION_REFUSED" };
  if (env.RAILWAY_PROJECT_ID !== ACCEPTANCE_TARGET.projectId) return { ok: false, reason: "NOT_ACCEPTANCE_PROJECT" };
  if (env.RAILWAY_ENVIRONMENT_ID !== ACCEPTANCE_TARGET.environmentId) return { ok: false, reason: "NOT_ACCEPTANCE_ENVIRONMENT" };
  if (env.RAILWAY_SERVICE_ID !== ACCEPTANCE_TARGET.serviceId) return { ok: false, reason: "NOT_ACCEPTANCE_SERVICE" };
  if (!env.DINAR_SECRETS_SETUP_RAILWAY_TOKEN?.trim()) return { ok: false, reason: "RAILWAY_TOKEN_MISSING" };
  return { ok: true };
}

export class RailwayError extends Error {
  constructor(public code: string) { super(code); }
}

type Fetch = typeof fetch;
async function gql<T>(query: string, variables: Record<string, unknown>, env: NodeJS.ProcessEnv, fetchImpl: Fetch): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Project-Access-Token": env.DINAR_SECRETS_SETUP_RAILWAY_TOKEN!.trim() },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new RailwayError("RAILWAY_UNREACHABLE");
  }
  if (res.status === 401 || res.status === 403) throw new RailwayError("RAILWAY_TOKEN_REJECTED");
  if (!res.ok) throw new RailwayError(`RAILWAY_HTTP_${res.status}`);
  const body = (await res.json().catch(() => null)) as { data?: T; errors?: unknown[] } | null;
  // Railway error messages may echo input; never forward them.
  if (!body || body.errors?.length || !body.data) throw new RailwayError("RAILWAY_API_ERROR");
  return body.data;
}

/** The token must be scoped to exactly the Acceptance project and environment. */
export async function assertTokenScope(env: NodeJS.ProcessEnv = process.env, fetchImpl: Fetch = fetch): Promise<void> {
  const data = await gql<{ projectToken: { projectId: string; environmentId: string } | null }>(
    "query { projectToken { projectId environmentId } }", {}, env, fetchImpl,
  );
  const scope = data.projectToken;
  if (!scope || scope.projectId !== ACCEPTANCE_TARGET.projectId || scope.environmentId !== ACCEPTANCE_TARGET.environmentId)
    throw new RailwayError("TOKEN_SCOPE_NOT_ACCEPTANCE");
}

/** Names (and whether non-empty) of the Acceptance service variables. Values are discarded here. */
export async function readInstalledNames(env: NodeJS.ProcessEnv = process.env, fetchImpl: Fetch = fetch): Promise<Map<string, boolean>> {
  const t = ACCEPTANCE_TARGET;
  const data = await gql<{ variables: Record<string, string> }>(
    "query($p: String!, $e: String!, $s: String) { variables(projectId: $p, environmentId: $e, serviceId: $s, unrendered: true) }",
    { p: t.projectId, e: t.environmentId, s: t.serviceId }, env, fetchImpl,
  );
  const out = new Map<string, boolean>();
  for (const [name, value] of Object.entries(data.variables ?? {})) out.set(name, typeof value === "string" && value.length > 0);
  return out;
}

export async function installVariables(values: Record<string, string>, env: NodeJS.ProcessEnv = process.env, fetchImpl: Fetch = fetch): Promise<void> {
  const t = ACCEPTANCE_TARGET;
  await assertTokenScope(env, fetchImpl);
  await gql<{ variableCollectionUpsert: boolean }>(
    "mutation($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }",
    { input: { projectId: t.projectId, environmentId: t.environmentId, serviceId: t.serviceId, variables: values, replace: false, skipDeploys: true } },
    env, fetchImpl,
  );
}

export async function redeployAcceptance(env: NodeJS.ProcessEnv = process.env, fetchImpl: Fetch = fetch): Promise<void> {
  const t = ACCEPTANCE_TARGET;
  await assertTokenScope(env, fetchImpl);
  await gql<{ serviceInstanceRedeploy: boolean }>(
    "mutation($e: String!, $s: String!) { serviceInstanceRedeploy(environmentId: $e, serviceId: $s) }",
    { e: t.environmentId, s: t.serviceId }, env, fetchImpl,
  );
}
