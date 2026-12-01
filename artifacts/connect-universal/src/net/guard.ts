/**
 * SSRF guard.
 *
 * Three separate checks, all required:
 *   1. URL policy   — scheme, port, credentials, fragments, hostname syntax.
 *   2. Address policy — the resolved IP is classified and must be public (unless the policy
 *      explicitly allows a class, which only tests do, per-origin).
 *   3. Connection pinning — the socket is opened to the *validated IP*, with the hostname only in
 *      the Host header / TLS SNI. A DNS answer that changes between check and connect therefore
 *      cannot redirect the request into the private network.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ConnectError } from "../core/errors";

export type AddressClass =
  | "public"
  | "loopback"
  | "private"
  | "link-local"
  | "cgnat"
  | "multicast"
  | "reserved"
  | "unspecified"
  | "documentation"
  | "metadata";

export interface NetworkPolicy {
  allowHttp: boolean;
  allowLoopback: boolean;
  allowPrivate: boolean;
  /** Extra open ports beyond the scheme default. */
  allowedPorts: number[];
  /** Origins explicitly allowed despite being non-public. Only tests populate this. */
  allowedOrigins: string[];
  maxRedirects: number;
  timeoutMs: number;
  maxBytes: number;
}

export function defaultPolicy(overrides: Partial<NetworkPolicy> = {}): NetworkPolicy {
  return {
    allowHttp: false,
    allowLoopback: false,
    allowPrivate: false,
    allowedPorts: [],
    allowedOrigins: [],
    maxRedirects: 4,
    timeoutMs: 8_000,
    maxBytes: 1_048_576,
    ...overrides,
  };
}

const METADATA_V4 = new Set(["169.254.169.254", "169.254.170.2", "100.100.100.200"]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value >>> 0;
}

const V4_RANGES: { base: string; bits: number; label: AddressClass }[] = [
  { base: "0.0.0.0", bits: 8, label: "unspecified" },
  { base: "10.0.0.0", bits: 8, label: "private" },
  { base: "100.64.0.0", bits: 10, label: "cgnat" },
  { base: "127.0.0.0", bits: 8, label: "loopback" },
  { base: "169.254.0.0", bits: 16, label: "link-local" },
  { base: "172.16.0.0", bits: 12, label: "private" },
  { base: "192.0.0.0", bits: 24, label: "reserved" },
  { base: "192.0.2.0", bits: 24, label: "documentation" },
  { base: "192.168.0.0", bits: 16, label: "private" },
  { base: "198.18.0.0", bits: 15, label: "reserved" },
  { base: "198.51.100.0", bits: 24, label: "documentation" },
  { base: "203.0.113.0", bits: 24, label: "documentation" },
  { base: "224.0.0.0", bits: 4, label: "multicast" },
  { base: "240.0.0.0", bits: 4, label: "reserved" },
];

export function classifyV4(ip: string): AddressClass | null {
  const value = ipv4ToInt(ip);
  if (value === null) return null;
  if (METADATA_V4.has(ip)) return "metadata";
  for (const range of V4_RANGES) {
    const base = ipv4ToInt(range.base)!;
    const mask = range.bits === 0 ? 0 : (0xffffffff << (32 - range.bits)) >>> 0;
    if ((value & mask) >>> 0 === (base & mask) >>> 0) return range.label;
  }
  return "public";
}

function expandV6(ip: string): number[] | null {
  let address = ip.toLowerCase();
  const zone = address.indexOf("%");
  if (zone >= 0) address = address.slice(0, zone);
  if (address.includes(".")) {
    // IPv4-mapped / embedded notation: rewrite the tail as two hex groups.
    const lastColon = address.lastIndexOf(":");
    const v4 = address.slice(lastColon + 1);
    const value = ipv4ToInt(v4);
    if (value === null) return null;
    address = `${address.slice(0, lastColon + 1)}${((value >>> 16) & 0xffff).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0]!.split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1]!.split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  return groups.map((group) => {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return NaN;
    return Number.parseInt(group, 16);
  });
}

export function classifyAddress(ip: string): AddressClass {
  const family = isIP(ip);
  if (family === 4) return classifyV4(ip) ?? "reserved";
  if (family === 6) {
    const groups = expandV6(ip);
    if (!groups || groups.some((group) => Number.isNaN(group))) return "reserved";
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as number[] & number[];
    const allZero = groups.every((group) => group === 0);
    if (allZero) return "unspecified";
    if (allZero === false && groups.slice(0, 7).every((group) => group === 0) && g7 === 1) return "loopback";
    // IPv4-mapped ::ffff:a.b.c.d
    if (groups.slice(0, 5).every((group) => group === 0) && g5 === 0xffff) {
      const embedded = `${g6! >> 8}.${g6! & 0xff}.${g7! >> 8}.${g7! & 0xff}`;
      return classifyV4(embedded) ?? "reserved";
    }
    // NAT64 64:ff9b::/96
    if (g0 === 0x64 && g1 === 0xff9b && groups.slice(2, 6).every((group) => group === 0)) {
      const embedded = `${g6! >> 8}.${g6! & 0xff}.${g7! >> 8}.${g7! & 0xff}`;
      return classifyV4(embedded) ?? "reserved";
    }
    if (g0 === 0xfd00 || (g0! & 0xfe00) === 0xfc00) return "private"; // fc00::/7
    if ((g0! & 0xffc0) === 0xfe80) return "link-local"; // fe80::/10
    if ((g0! & 0xff00) === 0xff00) return "multicast"; // ff00::/8
    if (g0 === 0x2001 && g1 === 0x0db8) return "documentation";
    if (g0 === 0xfd00 && g1 === 0xec2) return "metadata"; // fd00:ec2::254 (AWS IMDS v6)
    return "public";
  }
  return "reserved";
}

/**
 * Whether an address may be contacted. `allowedOrigins` deliberately does NOT participate here:
 * an origin allow list relaxes URL syntax (IP literal, non-default port) for named test servers,
 * and the address class still needs its own explicit flag. Metadata is never allowed, flag or not.
 */
export function addressAllowed(ip: string, policy: NetworkPolicy): boolean {
  const classification = classifyAddress(ip);
  if (classification === "public") return true;
  if (classification === "loopback") return policy.allowLoopback;
  if (classification === "private") return policy.allowPrivate;
  return false;
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const CONTROL = /[\u0000-\u0020\u007f\\]/;

export interface ParsedTarget {
  url: URL;
  hostname: string;
  origin: string;
  port: number;
  secure: boolean;
}

/** Syntax-level checks. Address checks happen after resolution. */
export function assertUrlAllowed(raw: string, policy: NetworkPolicy): ParsedTarget {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) {
    throw new ConnectError("INVALID_URL", "الرابط غير صالح");
  }
  if (CONTROL.test(raw) || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(raw)) {
    throw new ConnectError("UNSAFE_URL", "الرابط يحتوي محارف غير مسموحة");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConnectError("INVALID_URL", "الرابط غير صالح");
  }
  const secure = url.protocol === "https:";
  if (!secure && !(policy.allowHttp && url.protocol === "http:")) {
    throw new ConnectError("BLOCKED_PROTOCOL", "يُسمح بـhttps فقط");
  }
  if (url.username || url.password) throw new ConnectError("UNSAFE_URL", "لا يُسمح ببيانات دخول داخل الرابط");
  if (url.hash) throw new ConnectError("UNSAFE_URL", "لا يُسمح بجزء مرجعي في الرابط");
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const port = url.port ? Number(url.port) : secure ? 443 : 80;
  const defaultPort = secure ? 443 : 80;
  if (port !== defaultPort && !policy.allowedPorts.includes(port) && !policy.allowedOrigins.includes(url.origin)) {
    throw new ConnectError("BLOCKED_PORT", "المنفذ غير مسموح");
  }
  if (isIP(hostname)) {
    if (!policy.allowedOrigins.includes(url.origin) && !(policy.allowLoopback && /^127\./.test(hostname))) {
      throw new ConnectError("UNSAFE_URL", "لا يُقبل عنوان IP مباشرة؛ استخدم اسم النطاق");
    }
  } else if (!HOSTNAME.test(hostname)) {
    throw new ConnectError("INVALID_URL", "اسم النطاق غير صالح");
  }
  return { url, hostname, origin: url.origin, port, secure };
}

export interface ResolvedTarget extends ParsedTarget {
  address: string;
  family: 4 | 6;
}

/**
 * Resolve, classify every answer, and return one pinned address.
 * If *any* answer is disallowed the whole name is refused: a host that resolves to both a public
 * and a private address must not be reachable by retrying.
 */
export async function resolveTarget(target: ParsedTarget, policy: NetworkPolicy): Promise<ResolvedTarget> {
  let answers: { address: string; family: number }[];
  try {
    answers = await lookup(target.hostname, { all: true, verbatim: true });
  } catch {
    throw new ConnectError("UPSTREAM_UNAVAILABLE", "تعذّر تحويل اسم النطاق");
  }
  if (!answers.length) throw new ConnectError("UPSTREAM_UNAVAILABLE", "اسم النطاق لا يشير إلى عنوان");
  for (const answer of answers) {
    if (!addressAllowed(answer.address, policy)) {
      const classification = classifyAddress(answer.address);
      throw new ConnectError(
        classification === "metadata" ? "BLOCKED_METADATA_ADDRESS" : "BLOCKED_PRIVATE_ADDRESS",
        "الوجهة تشير إلى شبكة داخلية أو محجوزة",
      );
    }
  }
  const chosen = answers[0]!;
  return { ...target, address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}
