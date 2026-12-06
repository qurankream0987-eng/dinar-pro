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

/** Throws 409 CONTACT_FIRST unless the dormant checkout module was explicitly enabled. */
export function assertCheckoutAvailable(env: NodeJS.ProcessEnv = process.env) {
  if (commerceMode(env) !== "CHECKOUT")
    throw Object.assign(new Error(CONTACT_FIRST_MESSAGE), { status: 409, code: "CONTACT_FIRST", expose: true });
}
