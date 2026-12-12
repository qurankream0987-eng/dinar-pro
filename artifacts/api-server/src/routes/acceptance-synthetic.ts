import { Router, type IRouter } from "express";
import { providerDeploymentEnvironment } from "../lib/market-capability-registry";
import { acceptanceSyntheticEnabled, takeSyntheticCode } from "../lib/sms/acceptance-synthetic";

/**
 * Operator-only read of a synthetic verification code (Acceptance). Answers 404 unless the
 * deployment is staging with the synthetic switch, provider and server secret all set, and the
 * request carries that secret. A browser alone can never reach a code.
 */
const router: IRouter = Router();

router.post("/acceptance/synthetic-phone-code", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const environment = providerDeploymentEnvironment();
  if (!acceptanceSyntheticEnabled(process.env, environment)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const code = takeSyntheticCode({
    env: process.env,
    environment,
    presentedSecret: req.get("x-acceptance-synthetic-secret"),
    phone: (req.body as { phone?: unknown } | undefined)?.phone,
  });
  if (!code) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json({ code });
});

export default router;
