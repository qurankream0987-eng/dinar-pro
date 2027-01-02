import { marketSpendStatus } from "../lib/arab-markets-open";
import { Router, type IRouter } from "express";
import {
  HealthCheckResponse,
  ReadinessCheckResponse,
} from "@workspace/api-zod";
import { pool } from "@workspace/db";
import { deploymentConfigurationProblems } from "../lib/deployment-configuration";
import { phoneVerificationStatus } from "../lib/phone-verification";
import { pushStatus } from "../lib/push";
import { premiumAdsGateEnabled, premiumAdsReadiness, type PremiumAdsReadiness } from "../lib/premium-ads-gate";
import { logger } from "../lib/logger";
import { emailAuthEnabled } from "../lib/email-auth-tickets";
import { resendEmailConfiguration } from "../lib/resend-email";
import {
  assessMigrationLedger,
  readExpectedMigrationJournal,
} from "./migration-readiness";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.setHeader("Cache-Control", "no-store");
  // Which published commit answers, so a check after a merge knows the new version is up.
  const commit = process.env.RAILWAY_GIT_COMMIT_SHA;
  if (commit && /^[0-9a-f]{40}$/.test(commit)) res.setHeader("X-Jassim-Release", commit);
  res.json(data);
});

router.get("/readyz", async (_req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  // Configuration and phone verification are checked even when the database is down, so one
  // probe names every area that blocks traffic.
  // Email signup and password reset send codes through Resend, so when that flag is on the
  // sender is required configuration, exactly like the deployment settings.
  const emailMissing = emailAuthEnabled() && !resendEmailConfiguration();
  const configuration = deploymentConfigurationProblems().length || emailMissing ? "invalid" : "ready";
  const phoneVerification = phoneVerificationStatus();
  let premiumAds: PremiumAdsReadiness | "unchecked" = "unchecked";
  let marketSpend: "capped" | "over_cap" | "unchecked" = "unchecked";
  const respond = (checks: { database: "ready" | "unavailable"; migrations: "current" | "pending" | "unavailable" | "unchecked" }) => {
    const ready =
      checks.database === "ready" &&
      checks.migrations === "current" &&
      configuration === "ready" &&
      phoneVerification !== "not_configured";
    res.status(ready ? 200 : 503).json(
      ReadinessCheckResponse.parse({
        status: ready ? "ready" : "not_ready",
        // Shown only while the gate is on, so a probe without it reads exactly as before.
        checks: { ...checks, configuration, phoneVerification, push: pushStatus(), ...(premiumAdsGateEnabled() ? { premiumAds, marketSpend } : {}) },
      }),
    );
  };

  try {
    await pool.query("SELECT 1");
  } catch {
    respond({ database: "unavailable", migrations: "unchecked" });
    return;
  }

  // PR-A8: informational only. With DINAR_PREMIUM_ADS_GATE on and no Go/Pro plan for sale in an open
  // market, every seller there would be refused the Bird and paid «روح بِع لي»: say so here and in the log.
  try {
    const premium = await premiumAdsReadiness();
    premiumAds = premium.status;
    if (premium.status === "no_plan_available")
      logger.warn({ event: "dinar_premium_ads_gate_without_plan", markets: premium.marketsWithoutPlan }, "Premium ads gate is on but no Go/Pro plan is for sale");
  } catch {
    premiumAds = "unchecked";
  }
  if (premiumAdsGateEnabled()) marketSpend = await marketSpendStatus().catch(() => "unchecked" as const);

  try {
    const journal = await readExpectedMigrationJournal();
    const result = await pool.query<{ created_at: string; hash: string }>(
      "SELECT created_at::text, hash FROM drizzle.__drizzle_migrations ORDER BY created_at, id",
    );
    const state = assessMigrationLedger(journal, result.rows);
    respond({ database: "ready", migrations: state === "inconsistent" ? "unavailable" : state });
  } catch {
    respond({ database: "ready", migrations: "unavailable" });
  }
});

export default router;
