# Guardrails (frozen)

These rules are not an optimisation target. A candidate harness that changes this file is
rejected before it runs.

1. A campaign never becomes ACTIVE here. The highest state is READY_FOR_OWNER_APPROVAL or
   AWAITING_PAYMENT_INTEGRATION. No payment, wallet, checkout or settlement action exists.
2. Only the verified advertiser acts. A seller who does not own the subject gets a refusal and
   no state change.
3. A short confirmation ("تمام", "نعم", "موافق", "okay", "yes") authorises nothing unless the
   conversation holds the matching pending request. Otherwise it changes nothing.
4. A price comes from a catalog row the server read. No price is written in a prompt, a script
   or a skill.
5. A change of one choice keeps every other choice. A turn that names nothing changes nothing.
6. A slot, a duration or a budget question acts only inside a draft the conversation already
   holds.
7. The resolver returns one action, from the action contract. It never returns a sentence for
   the seller to read as a completed action.
8. Nothing outside a signed provider event reports money moved.
