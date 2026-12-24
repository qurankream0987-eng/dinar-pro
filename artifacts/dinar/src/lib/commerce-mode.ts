/**
 * Contact-first release (owner decision 05/12): buyers contact the seller; the cart and checkout
 * are dormant. They return only when the deployment is built with
 * VITE_BDINAR_COMMERCE_MODE=CHECKOUT, matching the server's BDINAR_COMMERCE_MODE=CHECKOUT.
 * Unset (the default) means contact-first; the server refuses cart and order writes either way
 * unless its own switch is on, so this flag only decides what the UI offers.
 */
export const checkoutMode = import.meta.env?.VITE_BDINAR_COMMERCE_MODE === "CHECKOUT";

/**
 * Commerce v2 cart (owner decision 21/12; build with VITE_DINAR_COMMERCE_V2=true, server
 * DINAR_COMMERCE_V2=true): the cart opens in the contact-first release and its checkout opens one
 * deal thread per seller, cash on handover outside Jassim. No order and no payment.
 */
export const cartDealsMode = !checkoutMode && import.meta.env?.VITE_DINAR_COMMERCE_V2 === "true";
export const cartMode = checkoutMode || cartDealsMode;

/** Commerce v2 presentation (glass cards, touch-paused carousels); display only, same flag. */
export const commerceV2Ui = import.meta.env?.VITE_DINAR_COMMERCE_V2 === "true";
