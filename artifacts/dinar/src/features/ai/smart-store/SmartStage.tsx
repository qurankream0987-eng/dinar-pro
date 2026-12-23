/**
 * Card engine 1A-4 — the interactive stage of a smart store card.
 *
 * The server sends a STAGE section that is a projection of the card's own options (see
 * api-server lib/card-engine.ts). This component draws it and turns every tap into a SELECT_OPTION
 * event; the server answers with the new card (selection, stage and quote). Nothing is priced
 * here: a delta label shown next to an option is the server's own label from the option section.
 *
 *  - LAYERED_STACK: the burger drawn layer by layer (illustration, marked as such);
 *  - MANNEQUIN: an outfit of named garment groups on a drawn mannequin (illustration);
 *  - PRODUCT_STUDIO: the product's REAL photo on a studio backdrop, with the store's colours as
 *    swatches. The photo is never recoloured: the chosen colour is named and shown as a swatch.
 */
import { resolveAssetUrl } from "@/asset-url";
import { memo, useMemo, useState } from "react";
import { Check, Palette, Plus } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import type { CardEvent, SmartMedia, SmartSection, SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import { LayeredStage } from "../infinite-cards/LayeredStage";
import type { LayerItem, OutfitSlot } from "../infinite-cards/schema";

type Send = (event: CardEvent) => void;
type Stage = Extract<SmartSection, { kind: "STAGE" }>;

/** The groups a stage draws itself; the card does not repeat their option sections. */
export function stageGroupIds(stage: Stage | undefined): Set<string> {
  const ids = new Set<string>();
  if (!stage) return ids;
  for (const layer of stage.layers ?? []) ids.add(layer.groupId);
  for (const slot of stage.outfit ?? []) ids.add(slot.groupId);
  if (stage.finishes) ids.add(stage.finishes.groupId);
  return ids;
}

/** The server's own money label for an option (delta for add-ons, price for a priced variant). */
function moneyLabels(card: SmartStoreCard) {
  const labels = new Map<string, string>();
  for (const section of card.sections) {
    if (section.kind === "CUSTOMIZER") for (const option of section.options) if (option.delta) labels.set(`${section.groupId}/${option.id}`, `+${option.delta.label}`);
    if (section.kind === "VARIANT_PICKER") for (const option of section.options) {
      if (option.price) labels.set(`${section.groupId}/${option.id}`, option.price.label);
      else if (option.delta) labels.set(`${section.groupId}/${option.id}`, `+${option.delta.label}`);
    }
  }
  return labels;
}

/** Values the seller marked unavailable (1B): shown, never choosable unless already chosen. */
function unavailableKeys(card: SmartStoreCard) {
  const keys = new Set<string>();
  for (const section of card.sections)
    if (section.kind === "CUSTOMIZER" || section.kind === "VARIANT_PICKER")
      for (const option of section.options) if (option.available === false) keys.add(`${section.groupId}/${option.id}`);
  return keys;
}
const unavailableClass = "opacity-45 line-through";

/** The product's real photos: the gallery, else the product's own media. */
export function productPhotos(card: SmartStoreCard): SmartMedia[] {
  const gallery = card.sections.find((section) => section.kind === "HERO_GALLERY");
  if (gallery?.kind === "HERO_GALLERY") return gallery.media.filter((item) => item.kind === "IMAGE");
  const detail = card.sections.find((section) => section.kind === "PRODUCT_DETAIL");
  return detail?.kind === "PRODUCT_DETAIL" ? detail.media.filter((item) => item.kind === "IMAGE") : [];
}

const FRAME = {
  top: { id: "frame-top", label: "خبز", category: "bun_top", color: "#D9A35B" } as LayerItem,
  base: { id: "frame-base", label: "القطعة", category: "patty", color: "#6B3A22" } as LayerItem,
  bottom: { id: "frame-bottom", label: "خبز", category: "bun_bottom", color: "#C98B45" } as LayerItem,
};

function IllustrationNote() {
  return (
    <p className="absolute bottom-2 start-2 z-20 rounded-full border border-white/15 bg-black/55 px-2.5 py-0.5 text-[10.5px] font-medium text-white/90 backdrop-blur-md">
      معاينة توضيحية
    </p>
  );
}

const chipBase =
  "pressable inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed";
const chipOn = "border-amber-400 bg-amber-500/15 font-semibold text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_0_0_1px_rgba(242,184,75,0.35)] dark:text-amber-100";
const chipOff = "border-border/80 bg-card/70 text-muted-foreground hover:border-amber-400/45 hover:text-foreground";

function Swatch({ color, label, active, money, disabled, unavailable = false, onPick }: { color: string; label: string; active: boolean; money?: string; disabled: boolean; unavailable?: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={unavailable ? `${label} — غير متاح` : undefined}
      data-available={String(!unavailable)}
      disabled={disabled || (unavailable && !active)}
      onClick={onPick}
      className={`${chipBase} ${active ? chipOn : chipOff} ${unavailable ? unavailableClass : ""}`}
    >
      <span aria-hidden="true" className="relative inline-grid size-5 shrink-0 place-items-center rounded-full border border-white/40 shadow-[inset_0_1px_2px_rgba(0,0,0,0.25)]" style={{ background: color }}>
        {active && <Check size={11} strokeWidth={3} className="text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]" />}
      </span>
      <span>{label}</span>
      {money && <bdi className="text-[11px] font-bold tabular-nums text-amber-700 dark:text-amber-300">{money}</bdi>}
    </button>
  );
}

function LayeredStack({ stage, card, send }: { stage: Stage; card: SmartStoreCard; send?: Send }) {
  const money = useMemo(() => moneyLabels(card), [card]);
  const soldOut = useMemo(() => unavailableKeys(card), [card]);
  const layers = stage.layers ?? [];
  const active = layers.filter((layer) => layer.active).map<LayerItem>((layer) => ({ id: `${layer.groupId}/${layer.optionId}`, label: layer.label, category: layer.category, color: layer.color }));
  const hasBase = active.some((layer) => layer.category === "patty");
  const drawn = [FRAME.top, ...active.filter((layer) => layer.category !== "patty"), ...active.filter((layer) => layer.category === "patty"), ...(hasBase ? [] : [FRAME.base]), FRAME.bottom];
  return (
    <div className="space-y-2.5">
      <div className="relative">
        <LayeredStage mode="LAYERED_STACK" layers={drawn} activeLayerIds={drawn.map((layer) => layer.id)} />
        <IllustrationNote />
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-semibold text-foreground">اصنع طلبك</legend>
        <div className="flex flex-wrap gap-2">
          {layers.map((layer) => {
            const key = `${layer.groupId}/${layer.optionId}`;
            const unavailable = soldOut.has(key);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={layer.active}
                disabled={!send || (layer.required && layer.active) || (unavailable && !layer.active)}
                aria-label={unavailable ? `${layer.label} — غير متاح` : undefined}
                data-available={String(!unavailable)}
                data-testid={`stage-layer-${layer.optionId}`}
                onClick={() => send?.({ type: "SELECT_OPTION", cardId: card.cardId, revision: card.revision, groupId: layer.groupId, optionId: layer.optionId, selected: !layer.active })}
                className={`${chipBase} ${layer.active ? chipOn : chipOff} ${unavailable ? unavailableClass : ""}`}
              >
                <span aria-hidden="true" className="inline-block size-3.5 shrink-0 rounded-full border border-white/35" style={{ background: layer.color }} />
                <span>{layer.label}</span>
                {money.get(key) && <bdi className="text-[11px] font-bold tabular-nums text-amber-700 dark:text-amber-300">{money.get(key)}</bdi>}
                {!layer.active && <Plus size={13} aria-hidden="true" className="text-muted-foreground" />}
              </button>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

function Mannequin({ stage, card, send }: { stage: Stage; card: SmartStoreCard; send?: Send }) {
  const money = useMemo(() => moneyLabels(card), [card]);
  const soldOut = useMemo(() => unavailableKeys(card), [card]);
  const outfit = stage.outfit ?? [];
  const slots: OutfitSlot[] = outfit.map((slot) => ({ slot: slot.slot, label: slot.label, options: slot.options.map((option) => ({ id: option.optionId, label: option.label, color: option.color })) }));
  const bySlot = Object.fromEntries(outfit.flatMap((slot) => {
    const chosen = slot.options.find((option) => option.active);
    return chosen ? [[slot.slot, chosen.optionId]] : [];
  }));
  return (
    <div className="space-y-2.5">
      <div className="relative">
        <LayeredStage mode="MANNEQUIN" outfitSlots={slots} outfitBySlot={bySlot} />
        <IllustrationNote />
      </div>
      {outfit.map((slot) => (
        <fieldset key={slot.groupId} className="space-y-1.5">
          <legend className="text-xs font-semibold text-foreground">{slot.label}</legend>
          <div className="flex flex-wrap gap-2">
            {slot.options.map((option) => (
              <Swatch
                key={option.optionId}
                color={option.color}
                label={option.label}
                active={option.active}
                money={money.get(`${slot.groupId}/${option.optionId}`)}
                disabled={!send}
                unavailable={soldOut.has(`${slot.groupId}/${option.optionId}`)}
                onPick={() => send?.({ type: "SELECT_OPTION", cardId: card.cardId, revision: card.revision, groupId: slot.groupId, optionId: option.optionId, selected: true })}
              />
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function Studio({ stage, card, send }: { stage: Stage; card: SmartStoreCard; send?: Send }) {
  const reduced = useReducedMotion();
  const money = useMemo(() => moneyLabels(card), [card]);
  const soldOut = useMemo(() => unavailableKeys(card), [card]);
  const finishes = stage.finishes!;
  const chosen = finishes.options.find((option) => option.active);
  const photos = productPhotos(card);
  const [index, setIndex] = useState(0);
  const photo = photos[Math.min(index, Math.max(0, photos.length - 1))];
  const tint = chosen?.color ?? "#1F2A44";
  return (
    <div className="space-y-2.5">
      <div
        data-testid="smart-stage-studio"
        className="relative overflow-hidden rounded-2xl border border-amber-400/30 bg-[#06101f] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_14px_30px_-12px_rgba(0,0,0,0.55)]"
      >
        {/* Studio light in the chosen colour behind the real photo; the photo itself is never recoloured. */}
        <motion.span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          animate={{ background: `radial-gradient(circle at 50% 38%, ${tint}66, ${tint}1f 46%, transparent 72%)` }}
          transition={reduced ? { duration: 0 } : { duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        />
        <div className="relative flex aspect-[4/3] items-center justify-center p-5">
          {photo ? (
            <img src={resolveAssetUrl(photo.url)} alt={photo.alt} loading="lazy" className="max-h-full max-w-full rounded-xl object-contain drop-shadow-[0_18px_22px_rgba(0,0,0,0.5)]" />
          ) : (
            <span className="grid size-24 place-items-center rounded-full border border-white/20" style={{ background: tint }}>
              <Palette size={28} className="text-white/85" aria-hidden="true" />
            </span>
          )}
          <span aria-hidden="true" className="absolute bottom-4 h-3 w-2/3 rounded-[50%] bg-black/45 blur-md" />
        </div>
        {chosen && (
          <p role="status" className="absolute bottom-2.5 end-2.5 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-black/60 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-md">
            <span aria-hidden="true" className="size-3 rounded-full border border-white/50" style={{ background: chosen.color }} />
            {finishes.label}: {chosen.label}
          </p>
        )}
        {photo?.illustrative && (
          <p className="absolute bottom-2.5 start-2.5 rounded-full border border-white/15 bg-black/55 px-2.5 py-0.5 text-[10.5px] font-medium text-white/90">صورة توضيحية</p>
        )}
      </div>
      {photos.length > 1 && (
        <div className="flex justify-center gap-2 overflow-x-auto pb-0.5" aria-label="صور المنتج">
          {photos.map((item, idx) => (
            <button
              key={`${item.url}-${idx}`}
              type="button"
              aria-label={`عرض الصورة ${idx + 1}`}
              aria-pressed={item === photo}
              onClick={() => setIndex(idx)}
              className={`pressable size-11 shrink-0 overflow-hidden rounded-xl border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${item === photo ? "border-amber-400 ring-2 ring-amber-400/40" : "border-border/70 opacity-70 hover:opacity-100"}`}
            >
              <img src={resolveAssetUrl(item.url)} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-semibold text-foreground">{finishes.label}</legend>
        <div className="flex flex-wrap gap-2">
          {finishes.options.map((option) => (
            <Swatch
              key={option.optionId}
              color={option.color}
              label={option.label}
              active={option.active}
              money={money.get(`${finishes.groupId}/${option.optionId}`)}
              disabled={!send}
              unavailable={soldOut.has(`${finishes.groupId}/${option.optionId}`)}
              onPick={() => send?.({ type: "SELECT_OPTION", cardId: card.cardId, revision: card.revision, groupId: finishes.groupId, optionId: option.optionId, selected: true })}
            />
          ))}
        </div>
      </fieldset>
    </div>
  );
}

export const SmartStage = memo(function SmartStage({ stage, card, send }: { stage: Stage; card: SmartStoreCard; send?: Send }) {
  return (
    <div data-testid="smart-stage" data-stage-mode={stage.mode}>
      {stage.mode === "LAYERED_STACK" && stage.layers?.length ? <LayeredStack stage={stage} card={card} send={send} /> : null}
      {stage.mode === "MANNEQUIN" && stage.outfit?.length ? <Mannequin stage={stage} card={card} send={send} /> : null}
      {stage.mode === "PRODUCT_STUDIO" && stage.finishes ? <Studio stage={stage} card={card} send={send} /> : null}
    </div>
  );
});
