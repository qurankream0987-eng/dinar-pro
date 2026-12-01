import { createHash, timingSafeEqual } from "node:crypto";

/** Deterministic JSON: sorted object keys, arrays in order. Digests never depend on key order. */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (node: unknown): string => {
    if (node === null) return "null";
    switch (typeof node) {
      case "number":
        return Number.isFinite(node) ? String(node) : "null";
      case "boolean":
        return node ? "true" : "false";
      case "string":
        return JSON.stringify(node);
      case "bigint":
        return JSON.stringify(node.toString());
      case "undefined":
        return "null";
      case "object": {
        if (Array.isArray(node)) return `[${node.map(walk).join(",")}]`;
        const object = node as Record<string, unknown>;
        if (seen.has(object)) return "null";
        seen.add(object);
        const keys = Object.keys(object).filter((key) => object[key] !== undefined).sort();
        const body = keys.map((key) => `${JSON.stringify(key)}:${walk(object[key])}`).join(",");
        seen.delete(object);
        return `{${body}}`;
      }
      default:
        return "null";
    }
  };
  return walk(value);
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Digest of a structured value; identical meaning → identical digest. */
export function digestOf(value: unknown): string {
  return sha256Hex(stableStringify(value));
}

export function shortDigest(value: unknown, length = 12): string {
  return digestOf(value).slice(0, length);
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** A secret's public fingerprint, safe to show the owner and to log. */
export function fingerprint(secret: string): string {
  return sha256Hex(secret).slice(0, 12);
}
