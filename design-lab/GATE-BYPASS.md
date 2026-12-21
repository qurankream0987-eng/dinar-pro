# Security Read — Acceptance Password Gate Bypass (`design-lab/GATE-BYPASS.md`)

Read-only analysis of `artifacts/api-server/src/app.ts`, `index.ts`, `lib/web-frontend.ts`, and `Dockerfile.railway`. Zero files modified.

---

## 1. Why the Acceptance App's Railway Domain Bypasses the Password Gate

1. **No password gate exists inside the application codebase:**
   - Inspected `artifacts/api-server/src/app.ts`, `src/index.ts`, `src/lib/web-frontend.ts`, `Dockerfile.railway`, and every `timingSafeEqual` usage in `artifacts/api-server/src/`.
   - There is **zero** HTTP Basic Auth / password-gate middleware in Express.
   - The app only sets `X-Robots-Tag: noindex, nofollow, noarchive` on `DINAR_DEPLOYMENT_ENV=staging` (`app.ts:196-197`) and returns `Disallow: /` from `/robots.txt` for non-canonical hosts (`lib/web-frontend.ts:36-41`). Neither blocks HTTP requests.
2. **Direct origin exposure via Railway's own domain:**
   - Any password gate placed in front of the app (e.g. a reverse-proxy service, Cloudflare Access, or custom domain edge rule) only protects traffic flowing through that edge.
   - Because `jassimai-acceptance-app` listens directly on `PORT` (`index.ts:161`) with no origin-side gate, its auto-generated Railway domain (`*.up.railway.app`) reaches Express directly and bypasses the gate completely.

*(Note: `app.ts:207-244` enforces Origin/CSRF checks only for non-`GET`/`HEAD`/`OPTIONS` methods, so all `GET` pages, SPA assets, and read endpoints are completely open on the Railway domain.)*

---

## 2. Smallest Safe Fix (Defense in Depth)

### Part A — Infrastructure (Do First, Zero Code Change)
In Railway → `dinar-development-canonical` → `acceptance` → `jassimai-acceptance-app` → **Settings → Networking**:
- Remove the public `*.up.railway.app` domain if the app is meant to be reachable only through the gate proxy (communicate over Railway private networking instead).

### Part B — Smallest In-App Gate Diff (Fail-Closed on `staging`)
- **File:** `artifacts/api-server/src/app.ts`
- **Where:** Immediately after `app.disable("x-powered-by");` (line 118), before `router` and `createWebFrontend`.
- **Env var:** `ACCEPTANCE_GATE_PASSWORD` (set in Railway acceptance service Variables; optional `ACCEPTANCE_GATE_USER`, defaults to `"acceptance"`).
- **Exemptions:** Only health probes (`/api/healthz`, `/api/readyz`) and signature-verified webhooks (`/api/whop/webhooks`, `/api/billing/whop/webhook`).
- **Safety:** Uses `SHA-256` + `timingSafeEqual` (constant-time, no length leak).

```diff
+import { createHash, timingSafeEqual } from "node:crypto";
```
```diff
 app.disable("x-powered-by");
+
+// Defense-in-depth Basic Auth gate for acceptance/staging environments.
+// Protects direct access via Railway's own *.up.railway.app domain.
+function acceptanceGateMiddleware(req: Request, res: express.Response, next: express.NextFunction) {
+  const env = process.env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase();
+  const configuredPassword = process.env.ACCEPTANCE_GATE_PASSWORD;
+  if (env !== "staging" && !configuredPassword) return next();
+  if (
+    req.path === "/api/healthz" ||
+    req.path === "/api/readyz" ||
+    req.path === "/api/whop/webhooks" ||
+    req.path === "/api/billing/whop/webhook"
+  ) {
+    return next();
+  }
+  if (!configuredPassword) {
+    res.status(503).send("Acceptance gate password is not configured");
+    return;
+  }
+  const header = req.headers.authorization ?? "";
+  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/u.exec(header);
+  const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();
+  const expectedUser = process.env.ACCEPTANCE_GATE_USER?.trim() || "acceptance";
+  if (match) {
+    const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
+    const sep = decoded.indexOf(":");
+    if (sep >= 0) {
+      const user = decoded.slice(0, sep);
+      const pass = decoded.slice(sep + 1);
+      const userOk = timingSafeEqual(digest(user), digest(expectedUser));
+      const passOk = timingSafeEqual(digest(pass), digest(configuredPassword));
+      if (userOk && passOk) return next();
+    }
+  }
+  res.setHeader("WWW-Authenticate", 'Basic realm="JassimAI Acceptance", charset="UTF-8"');
+  res.status(401).send("Authentication required");
+}
+app.use(acceptanceGateMiddleware);
```

### Verification Plan (After Applying)
1. `GET https://<acceptance>.up.railway.app/` without `Authorization` → returns **`401`** with `WWW-Authenticate`.
2. `GET https://<acceptance>.up.railway.app/api/healthz` → returns **`200`** (Railway healthcheck stays green).
3. `GET https://<acceptance>.up.railway.app/` with valid Basic Auth → returns **`200`**.
4. Production (`DINAR_DEPLOYMENT_ENV=production` and `ACCEPTANCE_GATE_PASSWORD` unset) → middleware is a no-op (`next()`).
