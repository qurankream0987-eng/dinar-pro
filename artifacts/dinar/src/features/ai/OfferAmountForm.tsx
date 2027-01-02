import { useState } from "react";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";

export type OfferAmount = { currencyCode: string; price?: string };
export const isOfferAmount = (value: unknown): value is OfferAmount => typeof (value as OfferAmount | undefined)?.currencyCode === "string";
const LATIN = (value: string) => value.replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/٫/gu, ".").replace(/[^\d.]/gu, "");

/** «قدّم عرض سعر»: the amount, typed in its field. It opens the offer's review; the seller gets nothing before «إرسال العرض». */
export function OfferAmountForm({ ask, onSend }: { ask: OfferAmount; onSend: (message: string) => void }) {
  const [amount, setAmount] = useState("");
  const ready = Number(amount) > 0;
  return (
    <form className="ai-surface mt-3 max-w-sm space-y-3 text-sm" data-testid="offer-amount" onSubmit={(event) => { event.preventDefault(); if (ready) onSend(`اعرض على البائع ${Number(amount)}`); }}>
      <Field label={`عرضك (${ask.currencyCode})`} hint={ask.price ? `السعر المعلن ${ask.price}` : undefined}>
        <Input inputMode="decimal" dir="ltr" autoComplete="off" maxLength={12} value={amount} onChange={(event) => setAmount(LATIN(event.target.value))} data-testid="offer-amount-field" />
      </Field>
      <Button type="submit" size="sm" variant="gold" disabled={!ready} data-testid="offer-amount-review">راجع العرض</Button>
    </form>
  );
}
