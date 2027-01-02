import { connectVaultKeyId } from "./connect/network";
import { startOpsWatch } from "./lib/ops-watch";
import { reportPaymentReadiness } from "./lib/sandbox-payments";
import { applyApprovedChatAllowances } from "./lib/approved-chat-allowances";
import app from "./app";
import { remindPendingConfirmations, sendClosureReminders } from "./lib/order-closure";
import { logger } from "./lib/logger";
import { startSearchIndexMaintenance } from "./lib/marketplace-search-index";
import { onProviderBreakerTransition } from "./ai/model-gateway";
import { releaseExpiredReservations } from "./routes/marketplace";
import { scrubStaleLocationPreviews } from "./ai/delivery-turn";
import { settleAbandonedExecutions } from "./ai/action-recovery";
import { expireStalePromotions } from "./lib/promotions";
import { validateObjectStorageConfiguration } from "./lib/objectStorage";
import { startVisualSearchExpirySweep } from "./lib/visual-search-images";
import { expireChatVideos } from "./lib/chat-video";
import { deploymentConfigurationProblems } from "./lib/deployment-configuration";
import { installGracefulShutdown } from "./server-lifecycle";
import { sweepDriverLocationShares } from "./lib/driver-location";
import { startCatalogImportSweep } from "./lib/catalog-import/retention";
import { registerPhoneVerificationProvider } from "./lib/phone-verification";
import { providerDeploymentEnvironment } from "./lib/market-capability-registry";
import { TWILIO_MESSAGING_PROVIDER_KEY, twilioMessagingRegistration } from "./lib/sms/twilio-messaging";
import { ACCEPTANCE_SYNTHETIC_PROVIDER_KEY, acceptanceSyntheticRegistration } from "./lib/sms/acceptance-synthetic";
import { startNotificationEmailWorker } from "./lib/notification-email-outbox";
import { startRenewalReminderSweep } from "./lib/subscription-reminders";
import { sweepBirdRewardContacts } from "./lib/ads/jassim-bird";
import { startConnectCatalogRefresh } from "./connect/catalog-refresh";
import { ensureDemoMarket } from "./lib/demo-market";
import { startTestPaymentsCleanup } from "./lib/test-payments";
import { ensureMarketSpendCaps } from "./lib/arab-markets-open";
import { ensureArabPlans } from "./lib/arab-plans-open";
import { closeTrialAccounts } from "./lib/trial-accounts";
import { sweepDealThreads } from "./lib/deal-thread";
import { sweepDealReminders } from "./lib/deal-reminders";
import { sweepPlanAdvisorState } from "./lib/plan-advisor";

// Alerting: a provider/model circuit opening is a warning; closing is info. No prompt, user or key.
onProviderBreakerTransition((event) =>
  event.state === "OPEN"
    ? logger.warn({ event: "dinar_ai_provider_circuit_open", ...event }, "AI provider circuit opened")
    : logger.info({ event: "dinar_ai_provider_circuit_closed", ...event }, "AI provider circuit closed"),
);

// SMS delivery is registered only when this deployment selects the Twilio adapter; otherwise
// phone verification stays not_configured. Setting names (never values) are logged.
if (process.env.DINAR_PHONE_VERIFICATION_PROVIDER === TWILIO_MESSAGING_PROVIDER_KEY) {
  const twilio = twilioMessagingRegistration(process.env, providerDeploymentEnvironment());
  if ("registration" in twilio) registerPhoneVerificationProvider(twilio.registration);
  else logger.warn({ settings: twilio.problems }, "Twilio SMS adapter is not configured; phone verification stays not_configured");
}

// Acceptance-only synthetic verification (sends nothing; staging + explicit switch + server secret).
if (process.env.DINAR_PHONE_VERIFICATION_PROVIDER === ACCEPTANCE_SYNTHETIC_PROVIDER_KEY) {
  const synthetic = acceptanceSyntheticRegistration(process.env, providerDeploymentEnvironment());
  if ("registration" in synthetic) registerPhoneVerificationProvider(synthetic.registration);
  else logger.warn({ settings: synthetic.problems }, "Acceptance synthetic verification is not enabled; phone verification stays not_configured");
}

validateObjectStorageConfiguration();
// /readyz stays not_ready while any of these remain; the names (never values) help the operator.
const configurationProblems = deploymentConfigurationProblems();
if (configurationProblems.length)
  logger.warn({ settings: configurationProblems }, "Deployment configuration is incomplete; readiness will report not_ready");

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const stopVisualSearchExpirySweep = startVisualSearchExpirySweep({
  onDeleted: (count) => logger.info({ count }, "Expired visual-search photos removed"),
  onError: (err) => logger.error({ err }, "Failed to expire visual-search photos; the next sweep will retry"),
});

// PDF catalog imports: abandoned reviews expire after 7 days, working files go (lib/catalog-import/retention.ts).
startCatalogImportSweep({
  onResult: (r) => { if (r.expired || r.filesDeleted || r.orphansDeleted) logger.info(r, "Catalog import housekeeping"); },
  onError: (err) => logger.error({ err }, "Catalog import housekeeping failed; the next sweep will retry"),
});

// Chat videos are kept for seven days, then removed (lib/chat-video.ts).
const chatVideoSweep = setInterval(() => {
  void expireChatVideos()
    .then((count) => { if (count) logger.info({ count }, "Expired chat videos removed"); })
    .catch((err) => logger.error({ err }, "Failed to expire chat videos; the next sweep will retry"));
  // Plan advisor: suggestion rows untouched for 30 days with no dismissal in force (keys only).
  void sweepPlanAdvisorState().catch((err) => logger.error({ err }, "Plan advisor housekeeping failed; the next sweep will retry"));
}, 60 * 60 * 1000);
chatVideoSweep.unref();

const sweepExpiredReservations = () => {
  // Unconfirmed location previews never outlive their confirmation window.
  void scrubStaleLocationPreviews().catch((err) =>
    logger.error({ err }, "Failed to scrub expired location previews"),
  );
  // Housekeeping only: serving already ignores expired campaigns on every read.
  void expireStalePromotions().catch((err) =>
    logger.error({ err }, "Failed to mark expired promotions"),
  );
  void releaseExpiredReservations()
    .then((count) => {
      if (count > 0)
        logger.info({ count }, "Expired order reservations released");
    })
    .catch((err) =>
      logger.error({ err }, "Failed to release expired order reservations"),
    );
  // Deal closure: never by silence. One reminder to a party the other is waiting on, and the 24 h reminder.
  void remindPendingConfirmations()
    .then((count) => { if (count > 0) logger.info({ count }, "Pending-confirmation reminders sent"); })
    .catch((err) => logger.error({ err }, "Failed to send pending-confirmation reminders; the next sweep will retry"));
  void sendClosureReminders()
    .then((count) => { if (count > 0) logger.info({ count }, "Deal-closure reminders sent"); })
    .catch((err) => logger.error({ err }, "Failed to send deal-closure reminders; the next sweep will retry"));
  // Deal threads (DINAR_DEAL_THREAD): close after 14 idle days or once the listing is unpublished.
  void sweepDealThreads()
    .then((count) => { if (count > 0) logger.info({ count }, "Deal threads closed"); })
    .catch((err) => logger.error({ err }, "Failed to close idle deal threads; the next sweep will retry"));
  // Deal threads PR-5: one reply reminder per unanswered message, one expiry warning per idle period.
  void sweepDealReminders()
    .then((count) => { if (count > 0) logger.info({ count }, "Deal thread reminders sent"); })
    .catch((err) => logger.error({ err }, "Failed to send deal thread reminders; the next sweep will retry"));
  // An EXECUTING claim whose process died is settled as UNKNOWN, never re-executed.
  void settleAbandonedExecutions()
    .then((count) => {
      if (count > 0)
        logger.warn({ count }, "Abandoned action executions settled as unknown");
    })
    .catch((err) =>
      logger.error({ err }, "Failed to settle abandoned action executions"),
    );
};
// Ends idle or no-longer-authorized location sharing and drops expired audit rows.
const sweepDriverLocations = () =>
  void sweepDriverLocationShares()
    .then(({ ended, deleted }) => {
      if (ended || deleted) logger.info({ ended, deleted }, "Driver location sharing housekeeping");
    })
    .catch((err) => logger.error({ err }, "Driver location sharing housekeeping failed; the next sweep will retry"));
sweepDriverLocations();
const driverLocationSweep = setInterval(sweepDriverLocations, 60_000);
driverLocationSweep.unref?.();
sweepExpiredReservations();
const reservationSweep = setInterval(sweepExpiredReservations, 60_000);
reservationSweep.unref();
// Jassim Bird: a winner's shared phone number is erased once the prize is collected or expired.
const sweepBirdContacts = () =>
  void sweepBirdRewardContacts()
    .then(({ expired, erased }) => {
      if (expired || erased) logger.info({ expired, erased }, "Jassim Bird reward housekeeping");
    })
    .catch((err) => logger.error({ err }, "Jassim Bird reward housekeeping failed; the next sweep will retry"));
sweepBirdContacts();
const birdContactSweep = setInterval(sweepBirdContacts, 10 * 60_000);
birdContactSweep.unref();
// Search S1: connected businesses' offers refresh by themselves (off unless DINAR_CONNECT_AUTO_REFRESH=true).
startConnectCatalogRefresh();
// Whop phase 2: one reminder per paid period, three days before it ends (hourly, claim-before-send).
startRenewalReminderSweep();
// Phase 7: alerts when errors pile up, and one health report a day (off unless DINAR_OPS_WATCH=on).
startOpsWatch();

let stopSearchIndexMaintenance: (() => void) | undefined;
let stopNotificationEmailWorker: (() => void) | undefined;
// Acceptance only: demo products with every kind of ad, after the ad prices exist (lib/demo-market.ts).
// Test payments (DINAR_TEST_PAYMENTS): what a closed test left is deleted (lib/test-payments.ts).
startTestPaymentsCleanup();
void reportPaymentReadiness().then(() => ensureDemoMarket());
// Owner-approved chat allowances (lib/approved-chat-allowances.ts), only with DINAR_APPROVED_CHAT_ALLOWANCES=true.
// Then Go and Pro in every open Arab market (lib/arab-plans-open.ts); in turn, as both write the market's policy.
void applyApprovedChatAllowances().then(() => ensureMarketSpendCaps()).then(() => ensureArabPlans());
// Acceptance only: trial accounts of an earlier test are closed (lib/trial-accounts.ts).
void closeTrialAccounts();
const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  if (process.env.DINAR_CONNECT_VAULT_KEY) logger.info({ event: "connect_vault", keyId: connectVaultKeyId() ?? "unusable" }, "Connect vault key");
  stopNotificationEmailWorker = startNotificationEmailWorker();
  // C1: build and refresh search documents in the background (search stays correct without them).
  stopSearchIndexMaintenance = startSearchIndexMaintenance();
});
installGracefulShutdown(server, {
  beforeShutdown: () => {
    clearInterval(driverLocationSweep);
    clearInterval(reservationSweep);
    clearInterval(birdContactSweep);
    stopVisualSearchExpirySweep();
    stopNotificationEmailWorker?.();
    stopSearchIndexMaintenance?.();
  },
});
