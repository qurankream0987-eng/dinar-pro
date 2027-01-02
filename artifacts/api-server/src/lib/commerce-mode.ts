/**
 * The release's commerce mode (owner decision 05/12).
 *
 *   CONTACT_FIRST (default): Jassim discovers, recommends and connects. A buyer contacts the seller
 *     (tel: link to the seller's consented number, or a Jassim message) and the two agree price,
 *     quantity, payment and delivery directly. No cart write, no checkout, no order, no payment.
 *   CHECKOUT: the existing cart/checkout/payment module (kept intact, dormant). Only an explicit
 *     BDINAR_COMMERCE_MODE=CHECKOUT turns it on; nothing in this release sets it outside tests that
 *     exercise that dormant module.
 *
 * The gate sits at the module's entry points (cart writes, `checkout`, the conversation's purchase
 * review), so payment, order and settlement code is not changed.
 */
export type CommerceMode = "CONTACT_FIRST" | "CHECKOUT";

export function commerceMode(env: NodeJS.ProcessEnv = process.env): CommerceMode {
  return env.BDINAR_COMMERCE_MODE === "CHECKOUT" ? "CHECKOUT" : "CONTACT_FIRST";
}

export const CONTACT_FIRST_MESSAGE =
  "الشراء والدفع عبر جاسم غير متاحين في هذا الإصدار. تواصل مع البائع مباشرة واتفقا على السعر والكمية وطريقة الدفع والتسليم. لم يُنشأ طلب ولم يُدفع أي شيء.";

/**
 * Direct orders (owner decision 26/12, replaces «contact first» of 05/12; acceptance first): with
 * DINAR_DIRECT_ORDERS=true a buyer orders inside the conversation card and pays the seller directly,
 * in cash on handover or to the seller's own CliQ. Jassim takes no money and no commission. The
 * dormant cart, hosted checkout and card payment stay behind BDINAR_COMMERCE_MODE=CHECKOUT.
 */
export function directOrdersEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_DIRECT_ORDERS === "true" && commerceMode(env) === "CONTACT_FIRST";
}

export const DIRECT_ORDERS_MESSAGE =
  "للشراء اضغط «شراء» على بطاقة المنتج، فيصل طلبك إلى البائع ليقبله. تدفع للبائع مباشرة نقدًا عند التسليم أو عبر CliQ؛ جاسم لا يستلم المبلغ. لم يُنشأ طلب من هذه الرسالة.";

/** What a purchase or «ادفع» step answers when this conversation cannot run it. */
export const purchaseNotice = (env: NodeJS.ProcessEnv = process.env) => (directOrdersEnabled(env) ? DIRECT_ORDERS_MESSAGE : CONTACT_FIRST_MESSAGE);

/** Throws 409 CONTACT_FIRST unless the dormant checkout module was explicitly enabled. */
export function assertCheckoutAvailable(env: NodeJS.ProcessEnv = process.env) {
  if (commerceMode(env) !== "CHECKOUT")
    throw Object.assign(new Error(CONTACT_FIRST_MESSAGE), { status: 409, code: "CONTACT_FIRST", expose: true });
}

/**
 * Commerce v2 cart (owner decision 21/12, acceptance first): with DINAR_COMMERCE_V2=true and the deal
 * thread on, the existing cart opens in the contact-first release. Its checkout never creates an
 * order or a payment: it opens one deal thread per seller, cash on handover outside Jassim.
 * The dormant order/payment checkout stays behind BDINAR_COMMERCE_MODE=CHECKOUT only.
 */
export function cartDealsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_COMMERCE_V2 === "true" && env.DINAR_DEAL_THREAD === "true" && commerceMode(env) === "CONTACT_FIRST";
}

/** Cart writes: the dormant checkout module, or the commerce v2 cart. */
export function cartAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return commerceMode(env) === "CHECKOUT" || cartDealsEnabled(env);
}

export function assertCartAvailable(env: NodeJS.ProcessEnv = process.env) {
  if (!cartAvailable(env)) assertCheckoutAvailable(env);
}
