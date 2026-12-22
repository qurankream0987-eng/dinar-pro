/**
 * Acceptance password gate inside the app (owner roadmap 2026-12-21). The Caddy gate in front of
 * acceptance protects only traffic that goes through it; the app's own *.up.railway.app domain
 * reached Express directly. With ACCEPTANCE_GATE_PASSWORD set, every request needs the same Basic
 * credentials, except health probes and the two signature-verified Whop webhooks. Unset: nothing
 * changes. Never active in a production deployment.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const CONNECT_WEBHOOK_PATH = /^\/api\/connect\/integrations\/[A-Za-z0-9-]{1,80}\/webhooks$/u;
const EXEMPT = new Set(["/api/healthz", "/api/readyz", "/api/whop/webhooks", "/api/billing/whop/webhook"]);
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

export function acceptanceGate(env: NodeJS.ProcessEnv = process.env) {
  return (req: Request, res: Response, next: NextFunction) => {
    const password = env.ACCEPTANCE_GATE_PASSWORD;
    if (!password || env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase() === "production") return next();
    // Signed provider webhooks authenticate by signature; a provider cannot send the gate password.
    if (EXEMPT.has(req.path) || CONNECT_WEBHOOK_PATH.test(req.path)) return next();
    const match = /^Basic\s+([A-Za-z0-9+/=]{1,1024})$/u.exec(req.headers.authorization ?? "");
    if (match) {
      const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
      const separator = decoded.indexOf(":");
      if (separator >= 0) {
        const userOk = timingSafeEqual(digest(decoded.slice(0, separator)), digest(env.ACCEPTANCE_GATE_USER?.trim() || "acceptance"));
        const passOk = timingSafeEqual(digest(decoded.slice(separator + 1)), digest(password));
        if (userOk && passOk) return next();
      }
    }
    res.setHeader("WWW-Authenticate", 'Basic realm="JassimAI Acceptance", charset="UTF-8"');
    res.setHeader("Cache-Control", "no-store");
    res.status(401).send("Authentication required");
  };
}
