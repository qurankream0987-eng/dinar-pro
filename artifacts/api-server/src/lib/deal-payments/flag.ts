/**
 * Deal payment agreements move no money, but they change what buyers and sellers see, so the
 * owner switches them on per environment: on in development and tests unless set to "false";
 * in production only when DINAR_DEAL_PAYMENTS=true.
 */
export function dealPaymentsEnabled() {
  const value = process.env.DINAR_DEAL_PAYMENTS;
  if (value === "true") return true;
  if (value === "false") return false;
  return process.env.NODE_ENV !== "production";
}

/**
 * G-11: the non-financial deal record (versioned terms, dual approval, status) has its own switch,
 * independent of payments: on in development and tests unless "false"; in production only when
 * DINAR_DEAL_TERMS=true. With payments off it never creates a payment agreement row.
 */
export function dealTermsEnabled() {
  const value = process.env.DINAR_DEAL_TERMS;
  if (value === "true") return true;
  if (value === "false") return false;
  return process.env.NODE_ENV !== "production";
}

/**
 * Cash on delivery and the business's own CliQ for orders confirmed in a Jassim Connect business's
 * own system. Off unless DINAR_CONNECT_DEAL_PAYMENTS=true, in every environment, and only with deal
 * payments themselves on.
 */
export function connectDealPaymentsEnabled() {
  return process.env.DINAR_CONNECT_DEAL_PAYMENTS?.trim().toLowerCase() === "true" && dealPaymentsEnabled();
}
