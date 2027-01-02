import type { ConnectParticipationMode } from "@workspace/api-zod/connect-platform";

/** One business of the signed-in account as `/connect/partners` returns it. */
export type ConnectModeCapability = { included?: boolean; enabled: boolean; requirements: string[] };
export type ConnectOwnPartner = {
  id: string;
  displayName: string;
  role: "OWNER" | "STAFF";
  allowedScopes: string[];
  status: string;
  revision: number;
  sites: { id: string; hostname: string; status: string }[];
  integrations: { id: string; name: string; status: string; kind: string; mode?: string; capabilities: string[]; endpointUrl: string | null; config?: { oauth?: unknown }; revision: number }[];
  /** The FEED source may be the address of an Excel or CSV price file (DINAR_CONNECT_SUPPLIER_SYNC). */
  priceFile?: true;
  participationMode?: ConnectParticipationMode;
  participation?: { externalPurchase: ConnectModeCapability; internalSale: ConnectModeCapability; nativeCatalogCheckout: ConnectModeCapability };
};
/** Runs one step, reloads the business from the server and shows the outcome. */
export type ConnectRun = <T>(work: () => Promise<T>, success: string | ((value: T) => string)) => Promise<void>;
