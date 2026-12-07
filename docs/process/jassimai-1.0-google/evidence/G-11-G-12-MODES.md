# G-11 / G-12 — what works in Contact-First (1.0 default) vs only with Checkout

Contact-First stays the 1.0 default (`BDINAR_COMMERCE_MODE` unset). Checkout was **not** enabled to pass anything.
The implementation is kept. Status words used below:
- **tested in CF**: proven by a suite that runs without `BDINAR_COMMERCE_MODE`.
- **Checkout only**: the code exists and its tests run with `BDINAR_COMMERCE_MODE=CHECKOUT` (test process only). It is
  **not** active, tested or complete in Contact-First.

| Feature | Contact-First (default) | Checkout only | Evidence |
|---|---|---|---|
| G-12 ORDERING_PAUSED: hide the number on the offer page | **Works, tested in CF** | also | `g11-g12-contact-first-mode` CF-1 |
| G-12 ORDERING_PAUSED: hide the number in the conversation's «تواصل مع البائع» (`POST /listings/:id/contact`) | **Works, tested in CF.** This was a gap found in this pass and fixed: the endpoint revealed the number of a paused store. | — | CF-1 |
| G-12 OUT_OF_STOCK: merchant message instead of the number (both paths) | **Works, tested in CF** (quantity 0 set by the seller) | also | CF-2 |
| G-12 ORDERING_PAUSED: refuse a new order (409 STORE_PAUSED) | Not applicable: orders are refused by the mode (409 CONTACT_FIRST) | **Checkout only** | `g12-merchant-policies-enforced` G12-1, G12-4 |
| G-12 OUT_OF_STOCK: stock reaching 0 through orders | Not applicable (no orders) | **Checkout only** | G12-2 |
| G-12 MIN_ORDER | **Inactive in CF** (no order to check). It is neither tested nor complete in this mode. | **Checkout only** | CF-3; G12-3 |
| G-12 COD_AREAS | Not enforced in either mode (documented limit) | — | G-12.md |
| G-12 payment policy kinds (PAYMENT_METHODS…) | Refused while payments are off | — | G12-6 |
| G-12 kill switch `DINAR_MERCHANT_POLICIES` | Off: no enforcement (both paths) | — | G12-5 |
| G-11 deal terms record (`/orders/:id/deal-card`, terms propose/approve, supersede) | **Inactive in CF**: terms attach to an order and no order can exist. It is neither tested nor complete in this mode. | **Checkout only** | CF-3 (404 / no order rows); `g11-deal-terms-decoupled` G11-1..7 (CHECKOUT) |
| G-11 contact consent separation | Contact consent itself is the CF flow and is tested there | — | `seller-contact-consent`, `contact-first-readiness` |

Production: no flag was changed. `DINAR_MERCHANT_POLICIES` and `DINAR_DEAL_TERMS` stay the owner's decision.
