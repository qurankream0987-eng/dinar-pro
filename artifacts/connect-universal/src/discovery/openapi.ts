/**
 * OpenAPI 3.x → operations.
 *
 * A spec is a *proposal*. Parsing never registers anything runnable: it produces a description of
 * what the provider says it can do. Access class comes from the HTTP method (a provider cannot
 * label a POST as a read); header and cookie parameters are refused because credentials must never
 * be tool arguments.
 */
import { ConnectError } from "../core/errors";
import { digestOf } from "../core/digest";
import type { AccessClass, CapabilityInput, JsonSchema, RiskLevel } from "../core/types";
import { simplifySchema } from "./schema";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ParsedOperation {
  key: string;
  method: HttpMethod;
  path: string;
  operationId: string;
  summary: string;
  description: string;
  access: AccessClass;
  risk: RiskLevel;
  scopes: string[];
  pathParams: string[];
  queryParams: string[];
  bodyParams: string[];
  hasBody: boolean;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  digest: string;
}

export interface ParsedSpec {
  title: string;
  version: string;
  operations: ParsedOperation[];
  warnings: string[];
}

const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const PARAM = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_OPERATIONS = 120;
const MAX_PATHS = 200;

/** Money-shaped names force a higher risk even when the method looks harmless. */
const MONEY = /(amount|price|total|charge|payment|refund|payout|wallet|balance|currency)/i;
const EXECUTE_PATH = /\/(?:check-?out|pay(?:ment)?s?|charges?|refunds?|capture|execute|transfer|payouts?|cancel|confirm|authori[sz]e|book|reserve)(?:\/|$)/i;

function accessFor(method: HttpMethod, path: string): { access: AccessClass; risk: RiskLevel } {
  const execute = EXECUTE_PATH.test(path);
  if (method === "GET") return { access: "READ", risk: "LOW" };
  if (method === "DELETE") return { access: "WRITE", risk: "HIGH" };
  if (execute) return { access: "EXECUTE", risk: "HIGH" };
  return { access: "WRITE", risk: "MEDIUM" };
}

function keyFor(method: HttpMethod, path: string): { key: string; operationId: string } {
  const segments = path.split("/").filter(Boolean);
  const staticSegments = segments.filter((segment) => !segment.startsWith("{"));
  const resource = (staticSegments.at(-1) ?? "root").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase().slice(0, 40);
  const hasId = segments.some((segment) => segment.startsWith("{"));
  const last = segments.at(-1) ?? "";
  let verb: string;
  if (last.startsWith("{")) {
    verb = method === "GET" ? "get" : method === "DELETE" ? "delete" : method === "PATCH" || method === "PUT" ? "update" : "act";
  } else if (method === "GET") {
    verb = segments.length > 0 && !hasId ? "list" : "get";
  } else if (method === "POST") {
    verb = /\b(?:search|query)\b/i.test(last) ? "search" : "create";
  } else if (method === "DELETE") {
    verb = "delete";
  } else {
    verb = "update";
  }
  const base = `${resource || "root"}.${verb}`;
  return { key: base.slice(0, 64), operationId: NAME.test(base) ? base : `op_${method.toLowerCase()}` };
}

function refsOf(root: Record<string, unknown>): Record<string, unknown> {
  const components = root.components as Record<string, unknown> | undefined;
  const schemas = (components?.schemas ?? root.definitions ?? {}) as Record<string, unknown>;
  return schemas && typeof schemas === "object" ? schemas : {};
}

function scopesOf(security: unknown): string[] {
  if (!Array.isArray(security)) return [];
  const scopes = new Set<string>();
  for (const requirement of security) {
    if (!requirement || typeof requirement !== "object") continue;
    for (const [scheme, values] of Object.entries(requirement as Record<string, unknown>)) {
      if (typeof scheme === "string" && /^[A-Za-z0-9_.:-]{1,60}$/.test(scheme)) scopes.add(scheme);
      if (Array.isArray(values)) {
        for (const value of values) {
          if (typeof value === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(value)) scopes.add(value);
        }
      }
    }
  }
  return [...scopes].slice(0, 20);
}

/** Parses one OpenAPI 3 document. Throws SPEC_INVALID / SPEC_TOO_COMPLEX on unusable input. */
export function parseOpenApiDocument(input: unknown): ParsedSpec {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ConnectError("SPEC_INVALID", "وصف الواجهة ليس كائن JSON");
  }
  const root = input as Record<string, unknown>;
  const openapi = root.openapi;
  if (typeof openapi !== "string" || !openapi.startsWith("3.")) {
    throw new ConnectError("SPEC_INVALID", "يُقبل OpenAPI 3.x فقط (لم يُعثر على الحقل openapi)");
  }
  const paths = root.paths;
  if (!paths || typeof paths !== "object" || Array.isArray(paths)) {
    throw new ConnectError("SPEC_INVALID", "لا يحتوي الوصف على paths");
  }
  const refs = refsOf(root);
  const warnings: string[] = [];
  const operations: ParsedOperation[] = [];
  const pathEntries = Object.entries(paths as Record<string, unknown>);
  if (pathEntries.length > MAX_PATHS) throw new ConnectError("SPEC_TOO_COMPLEX", "عدد المسارات يتجاوز الحد");

  for (const [path, rawItem] of pathEntries) {
    if (!/^\/[A-Za-z0-9_.~\-/{}]*$/.test(path) || path.includes("..") || path.length > 200) {
      warnings.push(`مسار غير مقبول تم تجاهله: ${path.slice(0, 60)}`);
      continue;
    }
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as Record<string, unknown>;
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      const rawOperation = item[method.toLowerCase()];
      if (!rawOperation || typeof rawOperation !== "object") continue;
      const operation = rawOperation as Record<string, unknown>;
      if (operations.length >= MAX_OPERATIONS) {
        warnings.push("تم إيقاف التحليل عند 120 عملية");
        return { title: titleOf(root), version: versionOf(root), operations, warnings };
      }

      const parameters = [
        ...(Array.isArray(item.parameters) ? item.parameters : []),
        ...(Array.isArray(operation.parameters) ? operation.parameters : []),
      ] as Record<string, unknown>[];
      if (parameters.some((parameter) => parameter?.in === "header" || parameter?.in === "cookie")) {
        warnings.push(`عُملية تحتاج ترويسة/كوكي كمُدخل، ورُفضت: ${method} ${path}`);
        continue;
      }
      const pathParams = parameters.filter((p) => p.in === "path").map((p) => String(p.name));
      const queryParams = parameters.filter((p) => p.in === "query").map((p) => String(p.name));
      if (![...pathParams, ...queryParams].every((name) => PARAM.test(name))) {
        warnings.push(`اسم معامل غير صالح في ${method} ${path}`);
        continue;
      }
      const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
      if (placeholders.slice().sort().join(",") !== pathParams.slice().sort().join(",")) {
        warnings.push(`معاملات المسار لا تطابق القالب في ${method} ${path}`);
        continue;
      }

      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      const inputs: CapabilityInput[] = [];
      for (const parameter of parameters) {
        const name = String(parameter.name);
        const schema = simplifySchema(parameter.schema, refs);
        properties[name] = schema;
        const isRequired = Boolean(parameter.required) || parameter.in === "path";
        if (isRequired) required.push(name);
        inputs.push({
          name,
          in: parameter.in === "body" ? "body" : (parameter.in as "path" | "query"),
          required: isRequired,
          schema,
          ...(typeof parameter.description === "string" ? { description: parameter.description.slice(0, 200) } : {}),
        });
      }

      const requestBody = operation.requestBody as Record<string, unknown> | undefined;
      const media = (requestBody?.content as Record<string, unknown> | undefined)?.["application/json"] as
        | Record<string, unknown>
        | undefined;
      let hasBody = false;
      const bodyParams: string[] = [];
      if (requestBody && media?.schema && method !== "GET" && method !== "DELETE") {
        const bodySchema = simplifySchema(media.schema, refs);
        const bodyProperties = bodySchema.properties ?? {};
        // A body field that collides with a path/query name would be ambiguous: refuse the operation.
        const collision = Object.keys(bodyProperties).find((key) => key in properties);
        if (collision) {
          warnings.push(`تعارض اسم الحقل ${collision} بين الجسم والمسارات في ${method} ${path}`);
          continue;
        }
        for (const [name, schema] of Object.entries(bodyProperties)) {
          const isRequired = (bodySchema.required ?? []).includes(name);
          properties[name] = schema;
          bodyParams.push(name);
          if (isRequired && !required.includes(name)) required.push(name);
          inputs.push({ name, in: "body", required: isRequired, schema });
        }
        hasBody = Object.keys(bodyProperties).length > 0;
      }

      const inputSchema: JsonSchema = { type: "object", properties, required };
      const responses = (operation.responses ?? {}) as Record<string, unknown>;
      const okResponse = (responses["200"] ?? responses["201"] ?? responses["202"]) as Record<string, unknown> | undefined;
      const okMedia = (okResponse?.content as Record<string, unknown> | undefined)?.["application/json"] as
        | Record<string, unknown>
        | undefined;
      const outputSchema = okMedia?.schema ? simplifySchema(okMedia.schema, refs) : undefined;

      const { access, risk } = accessFor(method, path);
      const explicit = typeof operation["x-jassim-access"] === "string" ? operation["x-jassim-access"] : undefined;
      // An extension may only *raise* the class implied by the method.
      const ranked: AccessClass[] = ["READ", "WRITE", "EXECUTE"];
      const declared = explicit && ranked.includes(explicit as AccessClass) ? (explicit as AccessClass) : undefined;
      const finalAccess = declared && ranked.indexOf(declared) > ranked.indexOf(access) ? declared : access;
      const moneyTouched = MONEY.test(path) || (hasBody && MONEY.test(JSON.stringify(inputSchema).slice(0, 4000)));
      const finalRisk: RiskLevel =
        finalAccess === "EXECUTE" || (moneyTouched && finalAccess !== "READ")
          ? moneyTouched
            ? "CRITICAL"
            : "HIGH"
          : risk;

      const { key, operationId } = keyFor(method, path);
      const summary = typeof operation.summary === "string" ? operation.summary.slice(0, 160) : "";
      const description = typeof operation.description === "string" ? operation.description.slice(0, 500) : summary;
      operations.push({
        key: `${method} ${path}`,
        method,
        path,
        operationId: typeof operation.operationId === "string" && NAME.test(operation.operationId) ? operation.operationId : operationId,
        summary,
        description,
        access: finalAccess,
        risk: finalRisk,
        scopes: scopesOf(operation.security ?? root.security),
        pathParams,
        queryParams,
        bodyParams,
        hasBody,
        inputSchema,
        ...(outputSchema ? { outputSchema } : {}),
        digest: digestOf({ method, path, inputSchema, outputSchema, bodyParams, access: finalAccess }),
      });
      void key;
    }
  }

  const seen = new Set<string>();
  for (const operation of operations) {
    if (seen.has(operation.operationId)) operation.operationId = `${operation.operationId}.${operation.method.toLowerCase()}`;
    seen.add(operation.operationId);
  }
  return { title: titleOf(root), version: versionOf(root), operations, warnings };
}

function titleOf(root: Record<string, unknown>): string {
  const info = root.info as Record<string, unknown> | undefined;
  return typeof info?.title === "string" ? info.title.slice(0, 120) : "API";
}

function versionOf(root: Record<string, unknown>): string {
  const info = root.info as Record<string, unknown> | undefined;
  return typeof info?.version === "string" ? info.version.slice(0, 40) : "unknown";
}

/** The stable, searchable capability key for an operation (protocol independent). */
export function capabilityKeyFor(operation: ParsedOperation): string {
  return keyFor(operation.method, operation.path).key;
}
