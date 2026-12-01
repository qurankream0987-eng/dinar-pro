/**
 * The bounded JSON-Schema subset Connect understands.
 *
 * Provider schemas are untrusted. We keep only what we can enforce, drop the rest (never "trust"
 * an unknown keyword), and validate arguments against exactly the subset we kept.
 */
import { ConnectError } from "../core/errors";
import type { JsonSchema } from "../core/types";

const MAX_DEPTH = 6;
const PROPERTY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function simplifySchema(raw: unknown, refs: Record<string, unknown>, depth = 0): JsonSchema {
  if (depth > MAX_DEPTH || !raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  let node = raw as Record<string, unknown>;
  if (typeof node.$ref === "string") {
    const match = /^#\/(?:components\/schemas|definitions)\/([A-Za-z0-9_.-]{1,80})$/.exec(node.$ref);
    if (!match) throw new ConnectError("SPEC_INVALID", "مرجع مخطط غير محلي في وصف الواجهة");
    const resolved = refs[match[1]!];
    if (!resolved) throw new ConnectError("SPEC_INVALID", "مرجع مخطط مفقود في وصف الواجهة");
    node = resolved as Record<string, unknown>;
  }
  const output: JsonSchema = {};
  const type = node.type;
  if (typeof type === "string" && ["object", "string", "number", "integer", "boolean", "array"].includes(type)) {
    output.type = type as JsonSchema["type"];
  }
  if (typeof node.description === "string") output.description = node.description.slice(0, 300);
  if (Array.isArray(node.enum)) {
    output.enum = node.enum.filter((value): value is string | number | boolean =>
      ["string", "number", "boolean"].includes(typeof value),
    ).slice(0, 50);
  }
  if (typeof node.maxLength === "number") output.maxLength = Math.min(node.maxLength, 4000);
  if (typeof node.minimum === "number") output.minimum = node.minimum;
  if (typeof node.maximum === "number") output.maximum = node.maximum;
  if (output.type === "array") {
    output.items = simplifySchema(node.items, refs, depth + 1);
    output.maxItems = Math.min(typeof node.maxItems === "number" ? node.maxItems : 50, 50);
  }
  if (node.properties && typeof node.properties === "object" && !Array.isArray(node.properties)) {
    const properties: Record<string, JsonSchema> = {};
    for (const [key, value] of Object.entries(node.properties as Record<string, unknown>).slice(0, 50)) {
      if (!PROPERTY_NAME.test(key)) continue;
      properties[key] = simplifySchema(value, refs, depth + 1);
    }
    output.type = "object";
    output.properties = properties;
    if (Array.isArray(node.required)) {
      output.required = (node.required as unknown[]).filter(
        (key): key is string => typeof key === "string" && key in properties,
      );
    }
  }
  return output;
}

export function validateArguments(schema: JsonSchema, value: unknown, path = "arguments", depth = 0): void {
  const fail = () => new ConnectError("INVALID_REQUEST", `قيمة غير صالحة في ${path.slice(0, 80)}`);
  if (depth > 8) throw fail();
  if (schema.enum && !schema.enum.includes(value as never)) throw fail();
  switch (schema.type) {
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
      const properties = schema.properties ?? {};
      for (const key of Object.keys(value)) if (!(key in properties)) throw fail();
      for (const key of schema.required ?? []) {
        if ((value as Record<string, unknown>)[key] === undefined) throw fail();
      }
      for (const [key, child] of Object.entries(properties)) {
        const item = (value as Record<string, unknown>)[key];
        if (item !== undefined) validateArguments(child, item, `${path}.${key}`, depth + 1);
      }
      return;
    }
    case "string":
      if (typeof value !== "string" || value.length > (schema.maxLength ?? 2000)) throw fail();
      return;
    case "integer":
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw fail();
      if (schema.type === "integer" && !Number.isInteger(value)) throw fail();
      if (schema.minimum !== undefined && value < schema.minimum) throw fail();
      if (schema.maximum !== undefined && value > schema.maximum) throw fail();
      return;
    case "boolean":
      if (typeof value !== "boolean") throw fail();
      return;
    case "array":
      if (!Array.isArray(value) || value.length > (schema.maxItems ?? 50)) throw fail();
      value.forEach((item, index) => validateArguments(schema.items ?? {}, item, `${path}[${index}]`, depth + 1));
      return;
    default:
      // Untyped: plain scalars only, never nested provider-shaped objects.
      if (value !== null && typeof value === "object") throw fail();
  }
}

/** Cheap structural check of a provider response against the schema we recorded. */
export function conforms(schema: JsonSchema | undefined, value: unknown, depth = 0): boolean {
  if (!schema || depth > 8) return true;
  switch (schema.type) {
    case "object":
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      for (const key of schema.required ?? []) {
        if ((value as Record<string, unknown>)[key] === undefined) return false;
      }
      return Object.entries((value as Record<string, unknown>)).every(([key, item]) => {
        const child = schema.properties?.[key];
        return child ? conforms(child, item, depth + 1) : true;
      });
    case "array":
      return Array.isArray(value) && value.every((item) => conforms(schema.items, item, depth + 1));
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    default:
      return true;
  }
}
