const SITES = {
  acceptance: "https://jassimai-acceptance-app-acceptance.up.railway.app",
  production: "https://jassimai.com",
} as const;

const target = process.env.E2E_TARGET || "acceptance";
if (target !== "acceptance" && target !== "production") throw new Error("E2E_TARGET is acceptance or production");

/** On production nothing is published and no payment page is opened: the journeys stop at the review card. */
export const PRODUCTION = target === "production";
export const TARGET = target;
/** A local server instead, for writing these journeys. */
export const BASE_URL = process.env.E2E_LOCAL_URL || SITES[target];
export const ACCOUNT = process.env.E2E_PHONE && process.env.E2E_PASSWORD ? { phone: process.env.E2E_PHONE, password: process.env.E2E_PASSWORD } : undefined;
