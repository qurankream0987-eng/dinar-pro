/**
 * Acceptance password gate inside the app (owner roadmap 2026-12-21). The Caddy gate in front of
 * acceptance protects only traffic that goes through it; the app's own *.up.railway.app domain
 * reached Express directly. With ACCEPTANCE_GATE_PASSWORD set, every request needs the same Basic
 * credentials, except health probes and the two signature-verified Whop webhooks. Unset: nothing
 * changes. Never active in a production deployment.
 *
 * A browser forgets Basic credentials as soon as the app itself answers 401 (a wrong account password),
 * and then asks for the gate's password again. Passing once therefore leaves a cookie that opens this
 * gate only: a keyed digest of the gate's own user and password, void when either changes.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const CONNECT_WEBHOOK_PATH = /^\/api\/connect\/integrations\/[A-Za-z0-9-]{1,80}\/webhooks$/u;
const EXEMPT = new Set(["/api/healthz", "/api/readyz", "/api/whop/webhooks", "/api/billing/whop/webhook"]);
const COOKIE = "jassim_acceptance_gate";
const COOKIE_HOURS = 12;
/** Signed with its own expiry, so a copied value does not outlive the browser's. */
const pass = (user: string, password: string, expires: number) =>
  `${expires}.${createHmac("sha256", `acceptance-gate:${password}`).update(`${user}:${expires}`, "utf8").digest("base64url")}`;
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

export function acceptanceGate(env: NodeJS.ProcessEnv = process.env) {
  return (req: Request, res: Response, next: NextFunction) => {
    const password = env.ACCEPTANCE_GATE_PASSWORD;
    if (!password || env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase() === "production") return next();
    // Signed provider webhooks authenticate by signature; a provider cannot send the gate password.
    if (EXEMPT.has(req.path) || CONNECT_WEBHOOK_PATH.test(req.path)) return next();
    const user = env.ACCEPTANCE_GATE_USER?.trim() || "acceptance";
    const held = new RegExp(`(?:^|;\\s*)${COOKIE}=((\\d{13})\\.[A-Za-z0-9_-]{43})(?:;|$)`, "u").exec(req.headers.cookie ?? "");
    if (held && Number(held[2]) > Date.now() && timingSafeEqual(digest(held[1]!), digest(pass(user, password, Number(held[2]))))) return next();
    const match = /^Basic\s+([A-Za-z0-9+/=]{1,1024})$/u.exec(req.headers.authorization ?? "");
    if (match) {
      const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
      const separator = decoded.indexOf(":");
      if (separator >= 0) {
        const userOk = timingSafeEqual(digest(decoded.slice(0, separator)), digest(user));
        const passOk = timingSafeEqual(digest(decoded.slice(separator + 1)), digest(password));
        if (userOk && passOk) {
          const secure = (req.headers["x-forwarded-proto"] ?? "").toString().startsWith("https") ? "; Secure" : "";
          res.append("Set-Cookie", `${COOKIE}=${pass(user, password, Date.now() + COOKIE_HOURS * 3_600_000)}; Path=/; Max-Age=${COOKIE_HOURS * 3600}; HttpOnly; SameSite=Lax${secure}`);
          return next();
        }
      }
    }
    res.setHeader("WWW-Authenticate", 'Basic realm="JassimAI Acceptance", charset="UTF-8"');
    res.setHeader("Cache-Control", "no-store");
    res.status(401).send("Authentication required");
  };
}
