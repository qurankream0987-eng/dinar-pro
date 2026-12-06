/**
 * Contact-first release (owner decision 05/12): buyers contact the seller; the cart and checkout
 * are dormant. They return only when the deployment is built with
 * VITE_BDINAR_COMMERCE_MODE=CHECKOUT, matching the server's BDINAR_COMMERCE_MODE=CHECKOUT.
 * Unset (the default) means contact-first; the server refuses cart and order writes either way
 * unless its own switch is on, so this flag only decides what the UI offers.
 */
export const checkoutMode = import.meta.env.VITE_BDINAR_COMMERCE_MODE === "CHECKOUT";
