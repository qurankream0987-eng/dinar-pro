import { DirectOrderForm } from "./DirectOrderCard";
import { EmbeddedPayment } from "./EmbeddedPayment";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { Camera, Check, Download, Gift, Pause, Phone, Play, ScanLine, X } from "lucide-react";
import { useAccount } from "@/account/Account";
import { Button } from "@/ui/Button";
import { Sheet } from "@/ui/Sheet";
import { api } from "@/account/Account";
import { FactList, SurfacePanel, factRows } from "./surface/primitives";
import "./JassimBird.css";

/**
 * Jassim Bird («جاسم الطائر»): a Jassim Ads campaign format. The server decides everything — who
 * sees a bird, when (one automatic bird per account every 3 hours, counted from when it left), the
 * question, whether an answer is right, and every reward. This file only draws what it is given:
 *   - JassimBirdStrip: the automatic bird for signed-in users. It flies in its own band above the
 *     thread with a line in a small cloud, so it never covers a message or a control; a tap opens the
 *     round in its place. Reduced motion stops the flight.
 *   - BirdSurface: the conversation cards (merchant campaign, product pick, manual list, a round,
 *     Reward Passes, merchant verification).
 */

type BirdQuestion = { stage: number; totalStages: number; prompt: string | null; hint: string | null; claim: boolean };
export type BirdView = {
  exposureId: string;
  mode: "AUTO" | "MANUAL";
  expiresAt: string;
  /** Milliseconds left as the server counted them when it answered; the device clock may differ. */
  msLeft?: number;
  opened: boolean;
  invite: string;
  sponsoredLabel: string;
  campaign: { id: string; advertiser: string; productTitle: string; listingId: string };
  message: string;
  rewardLabel: string;
  remaining: number | null;
  attemptsLeft: number;
  question: BirdQuestion;
};
type Outcome = { outcome: string; message: string; rewardId?: string; bird?: BirdView; attemptsLeft?: number; cooldownUntil?: string | null };
type MerchantCard = {
  id: string;
  status: string;
  statusLabel: string;
  productTitle: string;
  mechanicLabel: string;
  questions: { prompt: string; hint?: string; answersCount: number }[];
  reward: { kindLabel: string | null; label: string | null; valueLabel: string | null };
  winnerPriceBelow?: string | null;
  winners: { total: number | null; unlimited: boolean; issued: number; remaining: number | null };
  maxAttempts: number;
  duration: { label: string };
  price: { lines: { label: string; quantity: number; amountLabel: string }[]; totalLabel: string; roundedUp: boolean; cheaperHint: string | null };
  wallet: { status: string; availableLabel: string | null; shortfallLabel: string | null };
  /** What the ad wallet pays: the JOD price itself, or converted at the rate locked for 30 minutes. */
  charge?: { kind: "SAME" | "CONVERTED" | "NO_RATE"; currencyCode: string; chargeMinor: number | null; chargeLabel: string | null; rateLabel: string | null; lockedUntil: string | null; note: string | null };
  missing: { key: string; label: string }[];
  window: { startsAt: string | null; endsAt: string | null };
  canApprove: boolean;
  canPause: boolean;
  canResume: boolean;
  sandboxNote: string;
  payment?: { mode: "PROVIDER" | "WALLET"; providerName: string | null; pending: boolean; checkoutUrl: string | null };
};
type StaffCampaign = { id: string; productTitle: string; advertiser: string; statusLabel: string; stats: Stats };
type WinnerContact = { rewardRef: string; rewardLabel: string; phone: string; sharedAt: string; expiresAt: string };
type Stats = { impressions: number; uniqueViewers: number; manualStarts: number; dismissals: number; expiries: number; correctAnswers: number; wrongAnswers: number; winners: number; remaining: number | null; redeemed: number };
type ManualCard = { position: number; id: string; advertiser: string; productTitle: string; mechanicLabel: string; rewardLabel: string; remaining: number | null; total: number | null; endsAt: string; message: string };
type RewardRow = { id: string; kindLabel: string; label: string; valueLabel: string | null; statusLabel: string; status: string; advertiser: string; expiresAt: string };
type Check_ = { rewardId?: string; status?: string; statusLabel: string; kindLabel: string; label: string; valueLabel: string | null; canRedeem?: boolean; redeemed?: boolean; verifiedCode?: string; message?: string };
export type BirdCardPayload =
  | { kind: "MERCHANT"; card: MerchantCard; stats: Stats | null }
  | { kind: "PICK_LISTING"; listings: { position: number; id: string; title: string }[] }
  | { kind: "MERCHANT_LIST"; campaigns: { position: number; id: string; productTitle: string; statusLabel: string }[] }
  | { kind: "MANUAL_LIST"; campaigns: ManualCard[] }
  | { kind: "PLAY"; exposureId: string; bird: BirdView | null; outcome?: Outcome }
  | { kind: "REWARDS"; rewards: RewardRow[] }
  | { kind: "VERIFY"; result?: Check_ }
  | { kind: "STAFF_STATS"; campaigns: StaffCampaign[] }
  | { kind: "HUB" }
  | { kind: "NOTICE"; text: string };

const reducedMotion = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
const dateLabel = (value: string) => new Date(value).toLocaleString("ar", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

// ─── The falcon ──────────────────────────────────────────────────────────────

/** A gold-and-blue robotic falcon, wings spread. Decorative: the text beside it carries the meaning. */
export function JassimFalcon({ size = 72, still = false }: { size?: number; still?: boolean }) {
  const feathers = (side: 1 | -1) =>
    [0, 1, 2, 3, 4, 5].map((i) => {
      const x = 100 + side * (22 + i * 12);
      const y = 70 - i * 9;
      return (
        <g key={i}>
          <path d={`M ${100 + side * (18 + i * 10)} ${86 - i * 4} L ${x + side * 14} ${y - 18} L ${x + side * 22} ${y - 10} L ${100 + side * (26 + i * 10)} ${92 - i * 4} Z`} fill="url(#jb-plate)" stroke="url(#jb-gold)" strokeWidth="2" />
          <path d={`M ${100 + side * (21 + i * 10)} ${86 - i * 4} L ${x + side * 15} ${y - 12}`} stroke="#4fe3ff" strokeWidth="1.6" strokeLinecap="round" opacity="0.9" />
        </g>
      );
    });
  return (
    <svg className={still ? "jb-falcon is-still" : "jb-falcon"} width={size} height={size} viewBox="0 0 200 170" role="presentation" aria-hidden focusable="false">
      <defs>
        <linearGradient id="jb-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="0.55" stopColor="#d4a531" />
          <stop offset="1" stopColor="#8c6416" />
        </linearGradient>
        <linearGradient id="jb-plate" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3a5a86" />
          <stop offset="1" stopColor="#142742" />
        </linearGradient>
        <radialGradient id="jb-eye">
          <stop offset="0" stopColor="#e9fdff" />
          <stop offset="1" stopColor="#2fd0ff" />
        </radialGradient>
      </defs>
      <g className="jb-wing jb-wing-right">{feathers(1)}</g>
      <g className="jb-wing jb-wing-left">{feathers(-1)}</g>
      {/* tail */}
      <path d="M 88 128 L 80 162 L 94 150 L 100 166 L 106 150 L 120 162 L 112 128 Z" fill="url(#jb-plate)" stroke="url(#jb-gold)" strokeWidth="2" />
      <path d="M 100 132 L 100 158" stroke="#4fe3ff" strokeWidth="1.6" />
      {/* body */}
      <path d="M 100 58 C 124 62 128 96 118 126 C 112 136 88 136 82 126 C 72 96 76 62 100 58 Z" fill="url(#jb-plate)" stroke="url(#jb-gold)" strokeWidth="2.5" />
      <path d="M 100 78 L 112 94 L 100 118 L 88 94 Z" fill="url(#jb-gold)" opacity="0.95" />
      <path d="M 100 86 L 106 95 L 100 108 L 94 95 Z" fill="#4fe3ff" opacity="0.85" />
      <circle cx="84" cy="88" r="4" fill="none" stroke="#4fe3ff" strokeWidth="1.6" />
      <circle cx="116" cy="88" r="4" fill="none" stroke="#4fe3ff" strokeWidth="1.6" />
      {/* talons */}
      <path d="M 90 130 L 88 142 M 110 130 L 112 142" stroke="url(#jb-gold)" strokeWidth="3" strokeLinecap="round" />
      {/* head */}
      <path d="M 100 30 C 116 30 120 48 114 60 L 100 66 L 86 60 C 80 48 84 30 100 30 Z" fill="url(#jb-plate)" stroke="url(#jb-gold)" strokeWidth="2.5" />
      <path d="M 86 38 L 100 30 L 114 38 L 108 42 L 100 37 L 92 42 Z" fill="url(#jb-gold)" />
      <ellipse cx="92" cy="47" rx="4" ry="3" fill="url(#jb-eye)" className="jb-eye" />
      <ellipse cx="108" cy="47" rx="4" ry="3" fill="url(#jb-eye)" className="jb-eye" />
      <path d="M 95 54 L 105 54 L 100 66 Z" fill="url(#jb-gold)" stroke="#7a5512" strokeWidth="1" />
    </svg>
  );
}

// ─── Shared play panel (strip and card) ──────────────────────────────────────

/**
 * Milliseconds left until `expiresAt`, derived in render from the time it is given: a new bird is
 * never read with the previous bird's 0 for one render (which cleared it at once).
 */
function useCountdown(expiresAt: string | undefined, msLeft?: number) {
  // The deadline on this device's clock: the time the server had left, counted from when it arrived,
  // so a device clock ahead of or behind the server neither ends a bird at once nor keeps it too long.
  // A fresh reading of the time left (the same bird, read again) moves the deadline too.
  const deadline = useMemo(() => (expiresAt ? (typeof msLeft === "number" ? Date.now() + msLeft : Date.parse(expiresAt)) : 0), [expiresAt, msLeft]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  return expiresAt ? Math.max(0, deadline - now) : 0;
}

function PlayPanel({
  bird,
  onOutcome,
  compact,
  testId,
}: {
  bird: BirdView;
  onOutcome: (outcome: Outcome) => void;
  compact?: boolean;
  testId: string;
}) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = useRef(newKey());
  const left = useCountdown(bird.expiresAt, bird.msLeft);
  const seconds = Math.ceil(left / 1000);
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = bird.question.claim ? "أريد الجائزة" : answer.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = (await api(`/jassim-bird/exposures/${bird.exposureId}/answer`, "POST", { answer: text, idempotencyKey: key.current })) as Outcome;
      key.current = newKey();
      setAnswer("");
      onOutcome(result);
    } catch (err) {
      // A network failure keeps the same key: retrying never spends a second attempt.
      setError(err instanceof Error ? err.message : "تعذر إرسال الإجابة.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="jb-play" data-testid={testId}>
      <p className="jb-sponsor">
        <span className="jb-badge" data-testid="jassim-bird-sponsored">{bird.sponsoredLabel}</span>
        <span className="jb-advertiser" data-testid="jassim-bird-advertiser">{bird.campaign.advertiser}</span>
        {seconds > 0 && seconds <= 600 && (
          <span className="jb-timer num" aria-label={`يبقى ${seconds} ثانية`} data-testid="jassim-bird-timer">
            {seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : seconds}
          </span>
        )}
      </p>
      <p className="jb-message" data-testid="jassim-bird-message">{bird.message}</p>
      {bird.question.prompt && (
        <p className="jb-question" data-testid="jassim-bird-question">
          {bird.question.totalStages > 1 && <span className="jb-stage num">{bird.question.stage + 1}/{bird.question.totalStages} </span>}
          {bird.question.prompt}
          {bird.question.hint && <span className="jb-hint"> — {bird.question.hint}</span>}
        </p>
      )}
      <form className={compact ? "jb-answer is-compact" : "jb-answer"} onSubmit={submit}>
        {!bird.question.claim && (
          <input
            className="jb-input"
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder="إجابتك"
            aria-label={`إجابتك على سؤال ${bird.campaign.advertiser}`}
            maxLength={200}
            data-testid="jassim-bird-answer"
            autoComplete="off"
          />
        )}
        <Button type="submit" size="sm" loading={busy} disabled={busy || (!bird.question.claim && !answer.trim())} data-testid="jassim-bird-submit">
          {bird.question.claim ? "أريد الجائزة" : "إرسال"}
        </Button>
      </form>
      {bird.attemptsLeft > 1 && <p className="jb-note">المحاولات المتبقية: <span className="num">{bird.attemptsLeft}</span></p>}
      {error && <p className="jb-error" role="alert">{error}</p>}
    </div>
  );
}

function OutcomeLine({ outcome, onShowReward }: { outcome: Outcome; onShowReward?: (id: string) => void }) {
  const won = outcome.outcome === "WON";
  return (
    <div className={won ? "jb-outcome is-won" : "jb-outcome"} role="status" data-testid="jassim-bird-outcome" data-outcome={outcome.outcome}>
      <p>
        <span className="jb-says">جاسم: </span>
        {outcome.message}
      </p>
      {won && outcome.rewardId && onShowReward && (
        <Button size="sm" variant="gold" icon={<Gift size={16} aria-hidden />} onClick={() => onShowReward(outcome.rewardId!)} data-testid="jassim-bird-show-reward">
          عرض جائزتي
        </Button>
      )}
    </div>
  );
}

// ─── Reward Pass ─────────────────────────────────────────────────────────────

type PassContact = { eligible: boolean; shared: boolean; phone: string | null; sharedAt: string | null; suggestedPhone: string | null; consentText: string };
type Pass = { buy?: { listingId: string; priceLabel: string } | null; id: string; kindLabel: string; label: string; valueLabel: string | null; status: string; statusLabel: string; advertiser: string; productTitle: string; expiresAt: string; qrPayload: string | null; code: string | null; cashState: string; contact?: PassContact | null };

/**
 * Draws the Reward Pass as one picture (QR, short code, advertiser, product, prize, expiry) that the
 * winner keeps on the device: shared to Photos or Files where the browser can, otherwise downloaded.
 * Nothing leaves the device here; the merchant still verifies the code online before handing over.
 */
async function savePassPicture(pass: Pass, qr: string): Promise<"shared" | "cancelled" | "downloaded"> {
  const width = 720;
  const height = 1080;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("تعذر تجهيز الصورة على هذا الجهاز.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#0b3a6b";
  ctx.fillRect(0, 0, width, 120);
  ctx.direction = "rtl";
  ctx.textAlign = "center";
  ctx.fillStyle = "#f5c542";
  ctx.font = "bold 44px system-ui, sans-serif";
  ctx.fillText("جائزة جاسم الطائر", width / 2, 78);
  ctx.fillStyle = "#111827";
  const lines: [string, string][] = [
    [`${pass.kindLabel}: ${pass.label}${pass.valueLabel ? ` (${pass.valueLabel})` : ""}`, "bold 36px system-ui, sans-serif"],
    [`${pass.advertiser} · «${pass.productTitle}»`, "28px system-ui, sans-serif"],
  ];
  let y = 190;
  for (const [text, font] of lines) {
    ctx.font = font;
    ctx.fillText(text.length > 44 ? `${text.slice(0, 43)}…` : text, width / 2, y);
    y += 56;
  }
  if (qr) {
    const image = new Image();
    image.src = qr;
    await image.decode();
    ctx.drawImage(image, (width - 480) / 2, y, 480, 480);
    y += 520;
  }
  if (pass.code) {
    ctx.direction = "ltr";
    ctx.font = "bold 64px ui-monospace, monospace";
    ctx.fillText(pass.code, width / 2, y + 20);
    ctx.direction = "rtl";
    y += 90;
  }
  ctx.font = "26px system-ui, sans-serif";
  ctx.fillStyle = "#374151";
  ctx.fillText(`صالحة حتى ${dateLabel(pass.expiresAt)}`, width / 2, y);
  ctx.fillText("أرِ الرمز للتاجر عند الاستلام. يُستخدم مرة واحدة.", width / 2, y + 44);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("تعذر حفظ الصورة على هذا الجهاز.");
  const name = `jassim-bird-${(pass.code ?? pass.id.slice(0, 8)).replace(/[^A-Za-z0-9-]/g, "")}.png`;
  const file = typeof File !== "undefined" ? new File([blob], name, { type: "image/png" }) : null;
  const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
  const preferShareSheet =
    Object.hasOwn(nav, "share") ||
    (typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches));
  if (preferShareSheet && file && nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: "جائزة جاسم الطائر" });
      return "shared";
    } catch (error) {
      // Closing the share sheet saves nothing and is not an error: say nothing, download nothing.
      if ((error as { name?: string }).name === "AbortError") return "cancelled";
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "downloaded";
}

/** A physical prize: the winner may send a number to this advertiser only, after reading who gets it. */
function ContactBox({ pass, onChanged }: { pass: Pass; onChanged: (next: Pass) => void }) {
  const contact = pass.contact!;
  const [phone, setPhone] = useState(contact.phone ?? contact.suggestedPhone ?? "");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const share = async (event: FormEvent) => {
    event.preventDefault();
    if (!consent) {
      setError("ضع علامة الموافقة أولًا.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      onChanged(((await api(`/jassim-bird/rewards/${pass.id}/contact`, "POST", { phone, consent: true })) as { reward: Pass }).reward);
      setConsent(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر إرسال الرقم.");
    } finally {
      setBusy(false);
    }
  };
  const withdraw = async () => {
    setBusy(true);
    setError("");
    try {
      onChanged(((await api(`/jassim-bird/rewards/${pass.id}/contact`, "DELETE", {})) as { reward: Pass }).reward);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر إلغاء المشاركة.");
    } finally {
      setBusy(false);
    }
  };
  if (contact.shared)
    return (
      <div className="jb-contact" data-testid="jassim-bird-contact" data-shared="true">
        <p className="jb-note">
          أرسلت رقمك <span className="num" dir="ltr">{contact.phone}</span> إلى {pass.advertiser} وحده لترتيب الاستلام.
        </p>
        {error && <p className="jb-error" role="alert">{error}</p>}
        <Button size="sm" variant="ghost" loading={busy} onClick={withdraw} data-testid="jassim-bird-contact-withdraw">إلغاء مشاركة الرقم</Button>
      </div>
    );
  if (!contact.eligible) return null;
  return (
    <form className="jb-contact" onSubmit={share} data-testid="jassim-bird-contact" data-shared="false">
      <p className="jb-note">تريد أن يتواصل معك {pass.advertiser} لتسليم الجائزة؟ اكتب رقمك (اختياري).</p>
      <label className="jb-contact-field">
        <span>رقم التواصل (رقم تسجيلك، ويمكنك تغييره)</span>
        <input type="tel" inputMode="tel" dir="ltr" autoComplete="tel" maxLength={20} required value={phone} onChange={(e) => setPhone(e.target.value)} data-testid="jassim-bird-contact-phone" />
      </label>
      <label className="jb-contact-consent">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="jassim-bird-contact-consent" />
        <span>{contact.consentText}</span>
      </label>
      {error && <p className="jb-error" role="alert">{error}</p>}
      <Button size="sm" variant="secondary" type="submit" loading={busy} disabled={!consent || !phone.trim()} icon={<Phone size={16} aria-hidden />} data-testid="jassim-bird-contact-share">
        أرسل رقمي إلى {pass.advertiser}
      </Button>
    </form>
  );
}

export function RewardPassSheet({ rewardId, onClose }: { rewardId: string | null; onClose: () => void }) {
  const [pass, setPass] = useState<Pass | null>(null);
  const [qr, setQr] = useState("");
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState("");
  // The winner's price is used in the ordinary order card, opened here; each opening is its own card.
  const [order, setOrder] = useState<{ listingId: string; ref: string } | null>(null);
  // The reward this sheet shows now: a slower answer for a reward the sheet has left is dropped.
  const current = useRef(rewardId);
  current.current = rewardId;
  const load = useCallback(async () => {
    if (!rewardId) return;
    setError("");
    try {
      const next = ((await api(`/jassim-bird/rewards/${rewardId}`)) as { reward: Pass }).reward;
      const image = next.qrPayload ? await QRCode.toDataURL(next.qrPayload, { margin: 1, width: 240, errorCorrectionLevel: "M" }) : "";
      if (current.current !== rewardId) return;
      setPass(next);
      setQr(image);
    } catch (err) {
      if (current.current !== rewardId) return;
      setError(err instanceof Error ? err.message : "تعذر فتح الجائزة.");
    }
  }, [rewardId]);
  useEffect(() => {
    setPass(null);
    setQr("");
    // The saved note belongs to the pass it was saved from, not to the next reward opened here.
    setSaved("");
    setOrder(null);
    void load();
  }, [load]);
  const confirmCash = async () => {
    if (!pass) return;
    setConfirming(true);
    try {
      await api(`/jassim-bird/rewards/${pass.id}/confirm-cash`, "POST", {});
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر التأكيد.");
    } finally {
      setConfirming(false);
    }
  };
  return (
    <Sheet open={Boolean(rewardId)} onOpenChange={(open) => !open && onClose()} title="جائزة جاسم الطائر" testId="jassim-bird-reward-pass">
      {error && <p className="jb-error" role="alert">{error}</p>}
      {pass && order && <DirectOrderForm listingId={order.listingId} cardRef={order.ref} />}
      {pass && !order && (
        <div className="jb-pass">
          <p className="jb-pass-title">{pass.kindLabel}: {pass.label}{pass.valueLabel ? ` (${pass.valueLabel})` : ""}</p>
          <p className="jb-note">{pass.advertiser} · «{pass.productTitle}»</p>
          <p className="jb-pass-status" data-testid="jassim-bird-pass-status" data-status={pass.status}>{pass.statusLabel}</p>
          {pass.buy && (
            <>
              <Button variant="gold" onClick={() => setOrder({ listingId: pass.buy!.listingId, ref: crypto.randomUUID() })} data-testid="jassim-bird-buy">اشترِ بسعر {pass.buy.priceLabel}</Button>
              <p className="jb-note">قطعة واحدة لك وحدك. تدفع للبائع مباشرة. أو أرِه الرمز في المتجر.</p>
            </>
          )}
          {qr && <img className="jb-qr" src={qr} alt="رمز QR للجائزة، يمسحه التاجر عند التسليم" data-testid="jassim-bird-qr" />}
          {pass.code && (
            <p className="jb-code num" dir="ltr" data-testid="jassim-bird-code">{pass.code}</p>
          )}
          {pass.status === "ISSUED" && <p className="jb-note">أرِ الرمز للتاجر فقط عند الاستلام. يُستخدم مرة واحدة. صالحة حتى {dateLabel(pass.expiresAt)}.</p>}
          {pass.status === "ISSUED" && pass.code && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Download size={16} aria-hidden />}
              data-testid="jassim-bird-save-pass"
              onClick={() =>
                savePassPicture(pass, qr)
                  .then((how) => setSaved(how === "cancelled" ? "" : how === "shared" ? "اختر أين تحفظ الصورة." : "حُفظت صورة الجائزة على جهازك."))
                  .catch((err) => setError(err instanceof Error ? err.message : "تعذر حفظ الصورة."))
              }
            >
              احفظ بطاقة الجائزة
            </Button>
          )}
          {saved && <p className="jb-note" role="status" data-testid="jassim-bird-saved">{saved}</p>}
          {pass.contact && pass.status === "ISSUED" && <ContactBox pass={pass} onChanged={setPass} />}
          {pass.cashState === "MERCHANT_MARKED_PAID" && (
            <Button size="sm" loading={confirming} onClick={confirmCash} data-testid="jassim-bird-confirm-cash">
              استلمت المبلغ
            </Button>
          )}
          {pass.cashState === "USER_CONFIRMED" && <p className="jb-note">أكدت استلام المبلغ.</p>}
        </div>
      )}
    </Sheet>
  );
}

/**
 * The bird in flight: the falcon and the cloud from its beak are one button. The band takes its own
 * height, so nothing under it is covered; the hide button stays still while the bird moves.
 */
function FlyingBird({ invite, sponsoredLabel, advertiser, leaving, busy, onOpen, onHide, testId, openTestId, hideTestId }: {
  invite: string;
  sponsoredLabel: string;
  advertiser: string;
  leaving?: boolean;
  busy?: boolean;
  onOpen: () => void;
  onHide: () => void;
  testId: string;
  openTestId: string;
  hideTestId: string;
}) {
  return (
    <aside className={leaving ? "jb-sky is-leaving" : "jb-sky"} aria-label={`جاسم الطائر — إعلان ${sponsoredLabel} من ${advertiser}`} data-testid={testId} data-state="flying">
      <div className="jb-path">
        <button type="button" className="jb-flyer" disabled={busy || leaving} onClick={onOpen} data-testid={openTestId}>
          <span className="jb-flight" aria-hidden>
            <JassimFalcon size={84} still={reducedMotion()} />
          </span>
          <span className="jb-breath" aria-hidden><i /><i /><i /></span>
          <span className="jb-cloud">
            <span className="jb-invite" data-testid="jassim-bird-invite">{invite}</span>
            <span className="jb-tap"><span className="jb-badge" data-testid="jassim-bird-sponsored">{sponsoredLabel}</span> اضغط على الطائر</span>
          </span>
        </button>
      </div>
      <button type="button" className="jb-close" aria-label="إخفاء جاسم الطائر" onClick={onHide} data-testid={hideTestId}>
        <X size={16} aria-hidden />
      </button>
    </aside>
  );
}

// ─── The automatic bird ──────────────────────────────────────────────────────

type Serve = { status: "SHOW"; bird: BirdView } | { status: "NONE"; reason: string; cooldownUntil?: string; cooldownMsLeft?: number };
const MAX_TIMER = 2 ** 31 - 1;

/** Mounted only for a signed-in user: visitors never ask for, and never get, a bird. */
export function JassimBirdStrip() {
  const [bird, setBird] = useState<BirdView | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [rewardId, setRewardId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [opening, setOpening] = useState(false);
  const nextCheck = useRef<number>(0);
  const disabled = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  const schedule = useCallback((at: number, run: () => void) => {
    window.clearTimeout(timer.current);
    nextCheck.current = at;
    timer.current = window.setTimeout(run, Math.min(MAX_TIMER, Math.max(1000, at - Date.now())));
  }, []);

  const check = useCallback(async () => {
    if (disabled.current || document.visibilityState === "hidden") return;
    try {
      const serve = (await api("/jassim-bird/current")) as Serve;
      if (serve.status === "SHOW") {
        setOutcome(null);
        setLeaving(false);
        setBird(serve.bird);
        return;
      }
      setBird(null);
      if (serve.reason === "DISABLED" || serve.reason === "HIDDEN") {
        disabled.current = true;
        return;
      }
      // Wait out the cooldown as the server counts it, so a device clock ahead of it does not ask early.
      const at =
        typeof serve.cooldownMsLeft === "number"
          ? Date.now() + serve.cooldownMsLeft + 1000
          : serve.cooldownUntil
            ? Date.parse(serve.cooldownUntil) + 1000
            : Date.now() + 10 * 60 * 1000;
      schedule(at, () => void check());
    } catch (err) {
      if ((err as { status?: number }).status === 404 || (err as { status?: number }).status === 401) disabled.current = true;
      else schedule(Date.now() + 5 * 60 * 1000, () => void check());
    }
  }, [schedule]);

  useEffect(() => {
    // PR-A9: a visitor who tapped a bird and then signed up opens that same campaign now.
    const resume = takeBirdResume();
    if (resume) {
      void (api(`/jassim-bird/campaigns/${resume}/play`, "POST", {}) as Promise<{ bird: BirdView }>)
        .then((started) => {
          setOutcome(null);
          setBird(started.bird);
        })
        .catch(() => void check());
      return;
    }
    void check();
  }, [check]);

  const leaveTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && !disabled.current && Date.now() >= nextCheck.current) void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(timer.current);
      window.clearTimeout(leaveTimer.current);
    };
  }, [check]);

  const left = useCountdown(bird?.expiresAt, bird?.msLeft);
  // An ignored bird leaves when its 60 seconds are over; the server counts the cooldown from then.
  useEffect(() => {
    if (!bird || outcome || opening || left > 0) return;
    // Never at once: the next check waits at least a second, so no answer can make a tight loop.
    const gone = () => {
      setBird(null);
      setLeaving(false);
      schedule(Date.now(), () => void check());
    };
    if (bird.opened || reducedMotion()) return gone();
    setLeaving(true);
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(gone, 1100);
  }, [bird, outcome, opening, left <= 0, check, schedule]);

  const leave = (after: number) => {
    setLeaving(true);
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => {
      setBird(null);
      setOutcome(null);
      setLeaving(false);
      void check();
    }, after);
  };
  const handle = (result: Outcome) => {
    if (result.outcome === "NEXT_QUESTION" && result.bird) {
      setBird(result.bird);
      return;
    }
    setOutcome(result);
    if (result.outcome !== "WON") leave(reducedMotion() ? 5000 : 4000);
  };
  const open = async () => {
    if (!bird || opening) return;
    setOpening(true);
    try {
      setBird(((await api(`/jassim-bird/exposures/${bird.exposureId}/open`, "POST", {})) as { bird: BirdView }).bird);
    } catch {
      // It left before the tap arrived, or the network failed: ask again what flies now.
      setBird(null);
      schedule(Date.now(), () => void check());
    } finally {
      setOpening(false);
    }
  };
  const dismiss = async () => {
    if (!bird) return;
    const id = bird.exposureId;
    setBird(null);
    try {
      await api(`/jassim-bird/exposures/${id}/dismiss`, "POST", {});
    } catch {
      // Not recorded: the round still ends on the server when its 60 seconds are over.
    } finally {
      void check();
    }
  };

  if (!bird && !rewardId) return null;
  return (
    <>
      {bird && !bird.opened && (
        <FlyingBird invite={bird.invite} sponsoredLabel={bird.sponsoredLabel} advertiser={bird.campaign.advertiser} leaving={leaving} busy={opening} onOpen={() => void open()} onHide={() => void dismiss()} testId="jassim-bird-sky" openTestId="jassim-bird-open" hideTestId="jassim-bird-dismiss" />
      )}
      {bird?.opened && (
        <aside className={leaving ? "jb-strip is-leaving" : "jb-strip"} aria-label={`جاسم الطائر — إعلان ${bird.sponsoredLabel} من ${bird.campaign.advertiser}`} data-testid="jassim-bird-strip" data-mode={bird.mode}>
          <div className="jb-flight" aria-hidden>
            <JassimFalcon size={64} still={reducedMotion()} />
          </div>
          <div className="jb-body">
            {outcome ? <OutcomeLine outcome={outcome} onShowReward={setRewardId} /> : <PlayPanel bird={bird} onOutcome={handle} compact testId="jassim-bird-play" />}
          </div>
          <button type="button" className="jb-close" aria-label="إخفاء جاسم الطائر" onClick={outcome ? () => { setBird(null); setOutcome(null); void check(); } : dismiss} data-testid="jassim-bird-dismiss">
            <X size={16} aria-hidden />
          </button>
        </aside>
      )}
      <RewardPassSheet rewardId={rewardId} onClose={() => { setRewardId(null); if (outcome?.outcome === "WON") { setBird(null); setOutcome(null); void check(); } }} />
    </>
  );
}

// ─── PR-A9: the visitor's bird ───────────────────────────────────────────────

const BIRD_RESUME_KEY = "jassim-bird-resume";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function takeBirdResume(): string | null {
  try {
    const value = window.sessionStorage.getItem(BIRD_RESUME_KEY);
    window.sessionStorage.removeItem(BIRD_RESUME_KEY);
    return value && UUID_RE.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** A visitor chose a round before signing in: it opens without waiting for its turn. */
export function birdResumeWaiting(): boolean {
  try {
    return UUID_RE.test(window.sessionStorage.getItem(BIRD_RESUME_KEY) ?? "");
  } catch {
    return false;
  }
}

type GuestTeaser = { campaignId: string; advertiser: string; productTitle: string; rewardLabel: string; sponsoredLabel: string; invite: string; message: string; signupMessage: string };

/**
 * Mounted only for a visitor, and only answered when the owner turned DINAR_BIRD_ON_REQUEST on. The
 * server gives the campaign's public face, never a question; tapping opens the sign-up card and no
 * attempt is counted. After sign-up the same campaign opens (JassimBirdStrip reads the stored id).
 */
const GUEST_BIRD_MS = 60_000;
/** The visitor's bird keeps flying when the home screen becomes a conversation (the strip is mounted again there). */
let guestFlight: { teaser: GuestTeaser; until: number; asked: boolean } | null = null;
export function JassimBirdGuestStrip() {
  const [flight, setFlight] = useState(() => (guestFlight && (guestFlight.asked || guestFlight.until > Date.now()) ? guestFlight : null));
  const keep = (next: typeof guestFlight) => { guestFlight = next; setFlight(next); };
  const teaser = flight?.teaser ?? null;
  const asked = flight?.asked ?? false;
  useEffect(() => {
    // One bird at a time; the next is asked for when the server says its three hours are over.
    if (flight) return;
    let live = true;
    let timer: number | undefined;
    const ask = () => void (api("/jassim-bird/guest") as Promise<{ status: string; reason?: string; cooldownMsLeft?: number; teaser?: GuestTeaser }>)
      .then((serve) => {
        if (!live) return;
        if (serve.status === "SHOW" && serve.teaser) keep({ teaser: serve.teaser, until: Date.now() + GUEST_BIRD_MS, asked: false });
        else if (serve.reason === "COOLDOWN" && serve.cooldownMsLeft) timer = window.setTimeout(ask, Math.min(MAX_TIMER, serve.cooldownMsLeft + 1000));
      })
      .catch(() => undefined);
    ask();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [!flight]);
  useEffect(() => {
    if (!flight || flight.asked) return;
    const timer = window.setTimeout(() => keep(null), Math.max(0, flight.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [flight]);
  if (!teaser) return null;
  const tap = () => {
    try {
      window.sessionStorage.setItem(BIRD_RESUME_KEY, teaser.campaignId);
    } catch {
      // Without storage the visitor still signs up; the bird simply does not reopen by itself.
    }
    keep(flight && { ...flight, asked: true });
  };
  if (!asked) {
    return <FlyingBird invite={teaser.invite} sponsoredLabel={teaser.sponsoredLabel} advertiser={teaser.advertiser} onOpen={tap} onHide={() => keep(null)} testId="jassim-bird-guest" openTestId="jassim-bird-guest-play" hideTestId="jassim-bird-guest-dismiss" />;
  }
  return (
    <aside className="jb-strip" aria-label={`جاسم الطائر — إعلان ${teaser.sponsoredLabel} من ${teaser.advertiser}`} data-testid="jassim-bird-guest" data-mode="GUEST">
      <div className="jb-flight" aria-hidden>
        <JassimFalcon size={64} still={reducedMotion()} />
      </div>
      <div className="jb-body">
        <p className="text-sm font-semibold">{teaser.advertiser} — «{teaser.productTitle}»{teaser.rewardLabel ? `: ${teaser.rewardLabel}` : ""}</p>
        <p className="text-sm" data-testid="jassim-bird-guest-signup">
          {teaser.signupMessage}{" "}
          <a href="/register" className="font-semibold underline" data-testid="jassim-bird-guest-register">إنشاء حساب مجاني</a>
        </p>
      </div>
      <button type="button" className="jb-close" aria-label="إخفاء جاسم الطائر" onClick={() => keep(null)} data-testid="jassim-bird-guest-dismiss">
        <X size={16} aria-hidden />
      </button>
    </aside>
  );
}

// ─── Conversation cards ──────────────────────────────────────────────────────

type Send = (text: string) => void;

function Shell({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section className="ai-surface mt-3 max-w-xl" aria-label={title} data-testid={testId}>
      <SurfacePanel>
        <p className="flex items-center gap-2 text-sm font-bold">
          <JassimFalcon size={28} still />
          {title}
        </p>
        <div className="mt-2">{children}</div>
      </SurfacePanel>
    </section>
  );
}

const TERMS = [
  { id: "question", label: "السؤال والجواب", field: "السؤال الذي يطرحه الطائر على الناس", hint: "اسأل عن شيء يجده المشتري في إعلانك، كاللون أو الماركة.", example: "ما لون الكرسي؟" },
  { id: "reward", label: "الجائزة", field: "ماذا يأخذ الفائز؟", hint: "اكتب أي جائزة تريدها، أو اختر واحدة. أنت من يسلّمها للفائز.", example: "عشاء لشخصين أو خصم 5 دنانير" },
  { id: "winners", label: "الفائزون", field: "كم شخصًا يفوز؟", hint: "تتوقف الجوائز عند هذا العدد. كل فائز يأخذ جائزة كاملة.", example: "3" },
  { id: "days", label: "المدة", field: "كم يومًا تستمر الحملة؟", hint: "السعر في البطاقة يتغير مع المدة.", example: "3" },
] as const;
/** One tap for the usual prizes; the product itself is the listing this campaign carries. */
const PRIZES = ["المنتج نفسه مجانًا", "خصم 10%", "خصم 20%", "توصيل مجاني", "هدية مع الطلب"];

/** One term at a time: a tap opens its field, and saving says it in the conversation, where the server reads it. */
function EditTerms({ card, send }: { card: MerchantCard; send: Send }) {
  const [open, setOpen] = useState<(typeof TERMS)[number]["id"] | null>(null);
  const [value, setValue] = useState("");
  const [answer, setAnswer] = useState("");
  const [pricing, setPricing] = useState(false);
  const [price, setPrice] = useState("");
  const amount = price.trim().replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[٫,]/gu, ".");
  const pick = (id: (typeof TERMS)[number]["id"]) => {
    setOpen(open === id ? null : id);
    setPricing(false);
    setAnswer("");
    setValue(id === "question" ? card.questions[0]?.prompt ?? "" : id === "reward" ? card.reward.label ?? "" : id === "winners" ? String(card.winners.total ?? 5) : "3");
  };
  const term = TERMS.find((item) => item.id === open);
  const said = value.trim();
  const ready = open === "reward" && pricing ? /^\d+(?:\.\d+)?$/u.test(amount) && Number(amount) > 0 : open === "question" ? Boolean(said && answer.trim()) : open === "winners" || open === "days" ? /^[1-9]\d*$/u.test(said) : Boolean(said);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!open || !ready) return;
    send(open === "question" ? `السؤال: ${said} الجواب: ${answer.trim()}` : open === "reward" ? (pricing ? `الجائزة: المنتج بسعر ${amount} للفائز` : `الجائزة: ${said}`) : open === "winners" ? `عدد الفائزين ${said}` : `المدة ${said} أيام`);
    setOpen(null);
  };
  return (
    <div className="jb-terms" data-testid="jassim-bird-terms">
      <p className="jb-note">عدّل بضغطة:</p>
      <div className="flex flex-wrap gap-2">
        {TERMS.map((term) => (
          <Button key={term.id} size="sm" variant={open === term.id ? "primary" : "secondary"} aria-expanded={open === term.id} onClick={() => pick(term.id)} data-testid={`jassim-bird-edit-${term.id}`}>{term.label}</Button>
        ))}
      </div>
      {open && (
        <form className="jb-contact-field mt-2" onSubmit={save}>
          <b>{term!.field}</b>
          <span className="jb-note" id="jb-edit-hint">{term!.hint}</span>
          {open === "reward" && (
            <div className="flex flex-wrap gap-2">
              {PRIZES.map((prize) => (
                <Button key={prize} size="sm" variant="secondary" type="button" onClick={() => { send(`الجائزة: ${prize}`); setOpen(null); }} data-testid="jassim-bird-prize">{prize}</Button>
              ))}
              {card.winnerPriceBelow && <Button size="sm" variant={pricing ? "primary" : "secondary"} type="button" aria-expanded={pricing} onClick={() => setPricing(!pricing)} data-testid="jassim-bird-winner-price">المنتج بسعر أقل للفائز</Button>}
            </div>
          )}
          {open === "reward" && pricing ? (
            <label className="jb-contact-field">
              <b>كم يدفع الفائز؟</b>
              <span className="jb-note" id="jb-price-hint">سعر المنتج الآن {card.winnerPriceBelow}، ويبقى كما هو لغير الفائزين.</span>
              <input value={price} inputMode="decimal" placeholder="مثال: 1" aria-describedby="jb-price-hint" maxLength={9} onChange={(event) => setPrice(event.target.value)} data-testid="jassim-bird-winner-price-value" />
            </label>
          ) : (
          <label className="jb-contact-field">
            <input value={value} placeholder={`مثال: ${term!.example}`} aria-label={term!.field} aria-describedby="jb-edit-hint" onChange={(event) => setValue(event.target.value)} maxLength={open === "question" ? 160 : 80} inputMode={open === "winners" || open === "days" ? "numeric" : undefined} data-testid="jassim-bird-edit-value" />
          </label>
          )}
          {open === "question" && (
            <label className="jb-contact-field">
              <b>الجواب الصحيح</b>
              <span className="jb-note" id="jb-answer-hint">يفوز من يكتبه. اجعله كلمة أو كلمتين، وإن كانت له صيغ أخرى فاكتب بينها «أو».</span>
              <input value={answer} placeholder="مثال: أسود أو اسود غامق" aria-describedby="jb-answer-hint" onChange={(event) => setAnswer(event.target.value)} maxLength={60} data-testid="jassim-bird-edit-answer" />
            </label>
          )}
          <Button size="sm" type="submit" disabled={!ready} data-testid="jassim-bird-edit-save">حفظ</Button>
        </form>
      )}
      {!open && <p className="jb-note">أو اكتبها في المحادثة، مثل «الجائزة: المنتج نفسه مجانًا» أو «خلي الفائزين 3».</p>}
    </div>
  );
}

/** The draft «روّج» was just pressed on: its payment opens at once, without a second button to look for. */
let approvedDraft = "";

function MerchantCardView({ initial, stats: initialStats, send }: { initial: MerchantCard; stats: Stats | null; send?: Send }) {
  const [card, setCard] = useState(initial);
  const [stats, setStats] = useState(initialStats);
  const [paid, setPaid] = useState(false);
  const { birdOnRequest } = useAccount();
  // After «روّج» the payment is brought into view, once; the reply has already scrolled to its own start by then.
  const showPayment = useCallback((box: HTMLDivElement | null) => {
    if (!box || approvedDraft !== initial.id) return;
    window.setTimeout(() => {
      if (approvedDraft === initial.id) box.scrollIntoView({ block: "center" });
      approvedDraft = "";
    }, 900);
  }, [initial.id]);
  useEffect(() => setCard(initial), [initial]);
  // Newer figures from the conversation replace the ones shown; a card without figures keeps them.
  useEffect(() => {
    if (initialStats) setStats(initialStats);
  }, [initialStats]);
  // The card stays in step with the server: read once when shown, then while a live campaign is on screen.
  useEffect(() => {
    let alive = true;
    const read = () =>
      api(`/jassim-bird/merchant/campaigns/${initial.id}`)
        .then((data: { card: MerchantCard; stats: Stats | null }) => {
          if (!alive) return;
          // This read carries no payment page. While the same draft waits for its payment, the page the
          // conversation gave stays; a page no longer payable says so itself.
          const page = data.card.status === "DRAFT" && data.card.payment?.pending ? initial.payment?.checkoutUrl : null;
          setCard(page && data.card.payment ? { ...data.card, payment: { ...data.card.payment, checkoutUrl: page } } : data.card);
          if (data.stats) setStats(data.stats);
        })
        .catch(() => undefined);
    void read();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && ["ACTIVE", "PAUSED", "EXHAUSTED"].includes(card.status)) void read();
    }, 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [initial.id, initial.payment?.checkoutUrl, card.status, paid]);
  // Winners who chose to share a number (physical prizes). The owner only; the server refuses others.
  const [contacts, setContacts] = useState<WinnerContact[]>([]);
  useEffect(() => {
    if (card.status === "DRAFT" || card.status === "CANCELLED") return;
    let alive = true;
    api(`/jassim-bird/merchant/campaigns/${initial.id}/contacts`)
      .then((data: { contacts: WinnerContact[] }) => alive && setContacts(data.contacts))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [initial.id, card.status, stats?.winners]);
  return (
    <Shell title="حملة جاسم الطائر" testId="jassim-bird-merchant-card">
      <FactList
        rows={factRows([
          ["المنتج", card.productTitle],
          ["الحالة", <span key="s" data-testid="jassim-bird-status" data-status={card.status}>{card.statusLabel}</span>],
          ["النوع", card.mechanicLabel],
          ["الجائزة", card.reward.label ? `${card.reward.label}${card.reward.valueLabel ? ` (${card.reward.valueLabel})` : ""}` : "—"],
          ["الفائزون", card.winners.unlimited ? `غير محدود (${card.winners.issued})` : card.winners.total ? `${card.winners.issued} من ${card.winners.total}` : "—"],
          ["المحاولات", String(card.maxAttempts)],
          ["المدة", card.duration.label],
          ...(card.window.endsAt ? ([["ينتهي", dateLabel(card.window.endsAt)]] as [string, string][]) : []),
        ])}
      />
      {card.questions.length > 0 && (
        <ol className="jb-questions">
          {card.questions.map((question, i) => (
            <li key={i}>
              {question.prompt} <span className="jb-note">({question.answersCount} {question.answersCount === 1 ? "إجابة مقبولة" : "إجابات مقبولة"})</span>
            </li>
          ))}
        </ol>
      )}
      <div className="jb-price" data-testid="jassim-bird-price">
        {card.price.lines.map((line) => (
          <p key={line.label} className="jb-price-line">
            <span>{line.label}{line.quantity > 1 ? ` × ${line.quantity}` : ""}</span>
            <span className="num">{line.amountLabel}</span>
          </p>
        ))}
        <p className="jb-price-total">
          <span>الإجمالي</span>
          <span className="num" data-testid="jassim-bird-total">{card.price.totalLabel}</span>
        </p>
        {card.charge?.kind === "CONVERTED" && card.charge.chargeLabel && (
          <p className="jb-price-total jb-price-converted" data-testid="jassim-bird-charge">
            <span>{card.status === "DRAFT" ? "يُخصم من محفظتك" : "خُصم من محفظتك"}</span>
            <span className="num">{card.charge.chargeLabel}</span>
          </p>
        )}
        {card.charge?.kind === "CONVERTED" && card.charge.rateLabel && (
          <p className="jb-note" data-testid="jassim-bird-rate">
            السعر {card.charge.rateLabel}{card.status === "DRAFT" && card.charge.lockedUntil ? `، ثابت حتى ${dateLabel(card.charge.lockedUntil)}` : ""}.
          </p>
        )}
        {card.charge?.note && <p className="jb-note">{card.charge.note}</p>}
        {card.price.roundedUp && <p className="jb-note">جزء الساعة يُحسب ساعة كاملة.</p>}
        {card.price.cheaperHint && <p className="jb-note">{card.price.cheaperHint}</p>}
        {card.status === "DRAFT" && card.payment?.mode !== "PROVIDER" && card.wallet.availableLabel && <p className="jb-note">رصيد محفظة الإعلانات: <span className="num">{card.wallet.availableLabel}</span>{card.wallet.shortfallLabel ? ` — ينقص ${card.wallet.shortfallLabel}` : ""}</p>}
      </div>
      {card.missing.length > 0 && <p className="jb-note" data-testid="jassim-bird-missing">الناقص: {card.missing.map((item) => item.label).join("، ")}</p>}
      {stats && (
        <div className="jb-stats" data-testid="jassim-bird-stats">
          <Stat label="ظهور" value={stats.impressions} />
          <Stat label="مستخدمون" value={stats.uniqueViewers} />
          <Stat label="صحيحة" value={stats.correctAnswers} />
          <Stat label="خاطئة" value={stats.wrongAnswers} />
          <Stat label="فائزون" value={stats.winners} />
          <Stat label="استُلمت" value={stats.redeemed} />
        </div>
      )}
      {contacts.length > 0 && (
        <div className="jb-contacts" data-testid="jassim-bird-contacts">
          <p className="jb-pass-title">أرقام الفائزين للتسليم</p>
          <ul className="jb-list">
            {contacts.map((item) => (
              <li key={item.rewardRef} className="jb-list-item jb-row">
                <span>{item.rewardLabel} · <span className="num">{item.rewardRef}</span></span>
                <a className="num" dir="ltr" href={`tel:${item.phone}`}>{item.phone}</a>
              </li>
            ))}
          </ul>
          <p className="jb-note">شاركها الفائزون لك وحدك لتسليم الجائزة فقط، وتُحذف بعد الاستلام أو انتهاء الجائزة.</p>
        </div>
      )}
      <p className="jb-note">{card.sandboxNote}</p>
      {card.status === "DRAFT" && card.payment?.checkoutUrl && (
        <div className="mt-2" ref={showPayment}><EmbeddedPayment url={card.payment.checkoutUrl} testId="bird-checkout-link" words={false} start={approvedDraft === card.id} active={Boolean(send)} onPaid={() => setPaid(true)} /></div>
      )}
      {card.status === "DRAFT" && card.payment?.pending && !card.payment.checkoutUrl && <p className="jb-note">الدفع قيد الإتمام؛ يبدأ الطائر بعد تأكيده.</p>}
      {send && birdOnRequest && card.status === "DRAFT" && !card.payment?.checkoutUrl && <EditTerms card={card} send={send} />}
      {send && (
        <div className="mt-2 flex flex-wrap gap-2">
          {card.canApprove && !(card.status === "DRAFT" && card.payment?.checkoutUrl) && <Button size="sm" icon={<Check size={16} aria-hidden />} onClick={() => { approvedDraft = card.id; send("موافق"); }} data-testid="jassim-bird-approve">{card.payment?.mode === "PROVIDER" ? (card.payment.pending ? "فتح صفحة الدفع" : birdOnRequest ? "روّج" : "موافق والدفع") : birdOnRequest ? "روّج" : "موافق واعتماد"}</Button>}
          {/* A draft opened before the suggestions: one tap lets Jassim complete it. */}
          {birdOnRequest && card.status === "DRAFT" && card.missing.length > 0 && <Button size="sm" icon={<Check size={16} aria-hidden />} onClick={() => send(`روّج بالطائر لإعلاني «${card.productTitle}»`)} data-testid="jassim-bird-complete">روّج</Button>}
          {card.canPause && <Button size="sm" variant="secondary" icon={<Pause size={16} aria-hidden />} onClick={() => send("أوقف حملة جاسم الطائر")}>إيقاف مؤقت</Button>}
          {card.canResume && <Button size="sm" variant="secondary" icon={<Play size={16} aria-hidden />} onClick={() => send("استأنف حملة جاسم الطائر")}>استئناف</Button>}
          {card.status !== "DRAFT" && <Button size="sm" variant="ghost" onClick={() => send("إحصائيات حملة جاسم الطائر")}>الإحصائيات</Button>}
        </div>
      )}
    </Shell>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <p className="jb-stat">
      <span className="num">{value.toLocaleString("en-US")}</span>
      <span>{label}</span>
    </p>
  );
}

function ManualList({ campaigns }: { campaigns: ManualCard[] }) {
  const [playing, setPlaying] = useState<BirdView | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [rewardId, setRewardId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  // A finished round leaves the list: no second «العب», no count from before the win.
  const [current, setCurrent] = useState("");
  const [finished, setFinished] = useState<string[]>([]);
  const left = campaigns.filter((item) => !finished.includes(item.id));
  const settle = (result: Outcome) => {
    if (result.outcome === "NEXT_QUESTION" && result.bird) return setPlaying(result.bird);
    setOutcome(result);
    if (result.outcome !== "WRONG") setFinished((all) => [...all, current]);
  };
  const play = async (id: string) => {
    setBusy(id);
    setError("");
    try {
      const data = (await api(`/jassim-bird/campaigns/${id}/play`, "POST", {})) as { bird: BirdView };
      setOutcome(null);
      setCurrent(id);
      setPlaying(data.bird);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر بدء الحملة.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Shell title="حملات جاسم الطائر" testId="jassim-bird-manual-list">
      {playing && !outcome && <PlayPanel bird={playing} testId="jassim-bird-manual-play" onOutcome={settle} />}
      {outcome && <OutcomeLine outcome={outcome} onShowReward={setRewardId} />}
      {/* After a round's outcome the list comes back, so another campaign can be played. */}
      {(!playing || outcome) && left.length > 0 && (
        <ul className="jb-list">
          {left.map((item) => (
            <li key={item.id} className="jb-list-item" data-testid={`jassim-bird-campaign-${item.position}`}>
              <p className="jb-sponsor">
                <span className="jb-badge">مُموَّل</span>
                <span className="jb-advertiser">{item.advertiser}</span>
              </p>
              <p className="text-sm font-semibold">«{item.productTitle}» · {item.mechanicLabel}</p>
              <p className="jb-message">{item.message}</p>
              <p className="jb-note">ينتهي {dateLabel(item.endsAt)}</p>
              <Button size="sm" loading={busy === item.id} onClick={() => play(item.id)} data-testid={`jassim-bird-play-${item.position}`}>
                العب
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="jb-error" role="alert">{error}</p>}
      <RewardPassSheet rewardId={rewardId} onClose={() => setRewardId(null)} />
    </Shell>
  );
}

function PlayCard({ exposureId, bird: stored, outcome: storedOutcome }: { exposureId: string; bird: BirdView | null; outcome?: Outcome }) {
  const [bird, setBird] = useState(stored);
  const [outcome, setOutcome] = useState<Outcome | null>(storedOutcome && storedOutcome.outcome !== "NEXT_QUESTION" ? storedOutcome : null);
  const [rewardId, setRewardId] = useState<string | null>(null);
  useEffect(() => {
    if (!stored) return;
    let alive = true;
    api(`/jassim-bird/exposures/${exposureId}`)
      .then((data: { bird: BirdView }) => alive && setBird(data.bird))
      .catch(() => alive && setBird(null));
    return () => {
      alive = false;
    };
  }, [exposureId, stored]);
  return (
    <Shell title="جاسم الطائر" testId="jassim-bird-play-card">
      {outcome && <OutcomeLine outcome={outcome} onShowReward={setRewardId} />}
      {!outcome && bird && <PlayPanel bird={bird} testId="jassim-bird-card-play" onOutcome={(result) => (result.outcome === "NEXT_QUESTION" && result.bird ? setBird(result.bird) : setOutcome(result))} />}
      {!outcome && !bird && <p className="jb-note">انتهت هذه الجولة.</p>}
      <RewardPassSheet rewardId={rewardId} onClose={() => setRewardId(null)} />
    </Shell>
  );
}

function RewardsCard({ rewards }: { rewards: RewardRow[] }) {
  const [rewardId, setRewardId] = useState<string | null>(null);
  return (
    <Shell title="جوائزي من جاسم الطائر" testId="jassim-bird-rewards">
      {rewards.length === 0 && <p className="jb-note">لا توجد جوائز بعد.</p>}
      <ul className="jb-list">
        {rewards.map((reward) => (
          <li key={reward.id} className="jb-list-item">
            <p className="text-sm font-semibold">{reward.kindLabel}: {reward.label}{reward.valueLabel ? ` (${reward.valueLabel})` : ""}</p>
            <p className="jb-note">{reward.advertiser} · {reward.statusLabel}</p>
            <Button size="sm" variant="secondary" onClick={() => setRewardId(reward.id)} data-testid="jassim-bird-open-reward">
              {reward.status === "ISSUED" ? "افتح الجائزة" : "التفاصيل"}
            </Button>
          </li>
        ))}
      </ul>
      <RewardPassSheet rewardId={rewardId} onClose={() => setRewardId(null)} />
    </Shell>
  );
}

type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };

function VerifyCard({ initial }: { initial?: Check_ }) {
  const [result, setResult] = useState<Check_ | undefined>(initial);
  const [code, setCode] = useState(initial?.verifiedCode ?? "");
  const [input, setInput] = useState<{ token?: string; code?: string } | null>(
    initial?.verifiedCode ? { code: initial.verifiedCode } : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const canScan = typeof window !== "undefined" && "BarcodeDetector" in window && Boolean(navigator.mediaDevices?.getUserMedia);

  const mounted = useRef(true);
  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setScanning(false);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop();
    };
  }, [stop]);

  const verify = async (body: { token?: string; code?: string }) => {
    if (stream.current) stop();
    setBusy(true);
    setError("");
    try {
      const { check } = (await api("/jassim-bird/merchant/verify", "POST", body)) as { check: Check_ };
      setInput(body);
      setResult(check);
    } catch (err) {
      setResult(undefined);
      setError(err instanceof Error ? err.message : "تعذر التحقق.");
    } finally {
      setBusy(false);
    }
  };
  const redeem = async () => {
    if (!input) return;
    setBusy(true);
    setError("");
    try {
      setResult(((await api("/jassim-bird/merchant/redeem", "POST", input)) as { result: Check_ }).result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر التسليم.");
    } finally {
      setBusy(false);
    }
  };
  // A second tap while the camera is still opening (the permission prompt) opens no second camera.
  const opening = useRef(false);
  const scan = async () => {
    if (!canScan || opening.current || stream.current) return;
    opening.current = true;
    setError("");
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }).finally(() => {
        opening.current = false;
      });
      // Closed while the permission prompt was open: release the camera at once.
      if (!mounted.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = media;
      setScanning(true);
      const detector = new (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => Detector }).BarcodeDetector({ formats: ["qr_code"] });
      requestAnimationFrame(async function loop() {
        // Each scan's loop belongs to its own camera stream; one left over from a stopped scan ends here.
        if (stream.current !== media) return;
        // The <video> mounts on the render that follows the stream; wait for it rather than stop the scan.
        if (!video.current) {
          requestAnimationFrame(loop);
          return;
        }
        if (video.current.srcObject !== stream.current) {
          video.current.srcObject = stream.current;
          await video.current.play().catch(() => undefined);
        }
        const found = await detector.detect(video.current).catch(() => []);
        if (stream.current !== media) return;
        const value = found[0]?.rawValue;
        if (value) {
          stop();
          if (!value.startsWith("JASSIM-BIRD:")) {
            setResult(undefined);
            setError("هذا الرمز ليس لجائزة جاسم الطائر؛ وجّه الكاميرا إلى بطاقة الجائزة أو اكتب الرمز القصير.");
            return;
          }
          void verify({ token: value });
          return;
        }
        window.setTimeout(() => requestAnimationFrame(loop), 300);
      });
    } catch {
      stop();
      setError("تعذر فتح الكاميرا. اكتب الرمز القصير بدلًا منها.");
    }
  };
  return (
    <Shell title="التحقق من جائزة جاسم الطائر" testId="jassim-bird-verify">
      {scanning && <video ref={video} className="jb-video" muted playsInline aria-label="الكاميرا تبحث عن رمز QR" />}
      <div className="flex flex-wrap gap-2">
        {canScan ? (
          <Button size="sm" variant="secondary" icon={scanning ? <X size={16} aria-hidden /> : <Camera size={16} aria-hidden />} onClick={scanning ? stop : scan} data-testid="jassim-bird-scan">
            {scanning ? "إيقاف الكاميرا" : "مسح QR بالكاميرا"}
          </Button>
        ) : (
          <p className="jb-note" data-testid="jassim-bird-scan-unsupported">
            المسح المباشر بالكاميرا غير مدعوم في هذا المتصفح؛ اكتب الرمز القصير الظاهر تحت QR.
          </p>
        )}
      </div>
      <form
        className="jb-answer mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (code.trim()) void verify({ code: code.trim() });
        }}
      >
        <input className="jb-input num" dir="ltr" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="ABCDE-12345" aria-label="الرمز القصير للجائزة" maxLength={14} data-testid="jassim-bird-code-input" autoComplete="off" />
        <Button type="submit" size="sm" variant="secondary" icon={<ScanLine size={16} aria-hidden />} loading={busy} disabled={!code.trim()} data-testid="jassim-bird-verify-submit">
          تحقق
        </Button>
      </form>
      {result && (
        <div className="jb-outcome mt-2" role="status" data-testid="jassim-bird-verify-result" data-status={result.status ?? ""}>
          <p className="font-semibold">{result.statusLabel}{result.label ? ` — ${result.kindLabel}: ${result.label}` : ""}{result.valueLabel ? ` (${result.valueLabel})` : ""}</p>
          {result.message && <p className="jb-note">{result.message}</p>}
          {result.canRedeem && input && (
            <Button size="sm" loading={busy} onClick={redeem} data-testid="jassim-bird-redeem">
              تأكيد التسليم
            </Button>
          )}
        </div>
      )}
      {error && <p className="jb-error" role="alert">{error}</p>}
    </Shell>
  );
}

/** The three ways in, each a sentence the person could have typed. */
const HUB_WAYS = [
  { id: "play", label: "العب واربح", hint: "سؤال قصير وجائزة من المتجر", message: "بدي أربح" },
  { id: "promote", label: "روّج منتجي بالطائر", hint: "سؤال وجائزة من عندك لمن يشاهد منتجك", message: "روّج لمنتجي بالطائر" },
  { id: "rewards", label: "جوائزي", hint: "جوائزك ورموز استلامها", message: "جوائزي" },
] as const;
function BirdHub({ onSend }: { onSend?: Send }) {
  return (
    <Shell title="جاسم الطائر" testId="jassim-bird-hub">
      <ul className="jb-list">
        {HUB_WAYS.map((way) => (
          <li key={way.id} className="jb-list-item jb-row">
            <span className="min-w-0">{way.hint}</span>
            {onSend && <Button size="sm" variant={way.id === "play" ? "primary" : "secondary"} onClick={() => onSend(way.message)} data-testid={`jassim-bird-hub-${way.id}`}>{way.label}</Button>}
          </li>
        ))}
      </ul>
    </Shell>
  );
}

/** On a seller's own published listing: the bird carries this one. Absent while the switch is off. */
export function BirdPromoteButton({ title, onSend }: { title: string; onSend?: Send }) {
  const { birdOnRequest } = useAccount();
  if (!birdOnRequest || !onSend || !title.trim()) return null;
  return (
    <Button size="sm" variant="secondary" onClick={() => onSend(`روّج بالطائر لإعلاني «${title.trim()}»`)} aria-label={`روّج «${title}» بجاسم الطائر`} data-testid="jassim-bird-promote">
      <JassimFalcon size={18} still />
      روّج بالطائر
    </Button>
  );
}

/** After an offer starts: the bird carries that listing, for a seller who wants people to hear of it. */
export function BirdCallButton({ title, onSend }: { title: string; onSend?: (message: string) => unknown }) {
  const { birdOnRequest } = useAccount();
  if (!birdOnRequest || !onSend || !title.trim()) return null;
  return (
    <button type="button" className="jb-call mt-3" onClick={() => void onSend(`روّج بالطائر لإعلاني «${title.trim()}»`)} aria-label={`روّج «${title}» بجاسم الطائر`} data-testid="offer-bird-button">
      <JassimFalcon size={24} still />
      جاسم الطائر
    </button>
  );
}

const EXPLAINS_PROMOTING = /روّ?ج|ترويج/u;
const NAMES_BIRD = /جاسم\s+(?:ال)?طا[ئيء]ر|بالطا[ئيء]ر/u;
/** The bird's own cards that already carry the way to promote. */
const HAS_ITS_BUTTONS = new Set(["MERCHANT", "PICK_LISTING", "MERCHANT_LIST", "HUB", "PLAY"]);

/** Under any reply that explains promoting with the bird: one tap starts it, in this conversation. */
export function BirdReplyButton({ body, cards, onSend }: { body: string; cards: (string | undefined)[]; onSend?: Send }) {
  const { birdOnRequest } = useAccount();
  if (!birdOnRequest || !onSend || !NAMES_BIRD.test(body) || !EXPLAINS_PROMOTING.test(body) || cards.some((kind) => kind && HAS_ITS_BUTTONS.has(kind))) return null;
  return (
    <button type="button" className="jb-call" onClick={() => onSend("روّج لي بالطائر")} aria-label="روّج منتجي بجاسم الطائر" data-testid="jassim-bird-reply-button">
      <JassimFalcon size={24} still />
      جاسم الطائر
    </button>
  );
}

export function BirdSurface({ card, onSend }: { card: BirdCardPayload; onSend?: Send }) {
  switch (card.kind) {
    case "MERCHANT":
      return <MerchantCardView initial={card.card} stats={card.stats} send={onSend} />;
    case "HUB":
      return <BirdHub onSend={onSend} />;
    case "PICK_LISTING":
      return (
        <Shell title="اختر المنتج لحملة جاسم الطائر" testId="jassim-bird-pick-listing">
          <ul className="jb-list">
            {card.listings.map((item) => (
              <li key={item.id} className="jb-list-item jb-row">
                <span>{item.position}. «{item.title}»</span>
                {onSend && <Button size="sm" variant="secondary" onClick={() => onSend(String(item.position))}>اختيار</Button>}
              </li>
            ))}
          </ul>
        </Shell>
      );
    case "MERCHANT_LIST":
      return (
        <Shell title="حملاتي في جاسم الطائر" testId="jassim-bird-merchant-list">
          <ul className="jb-list">
            {card.campaigns.map((item) => (
              <li key={item.id} className="jb-list-item jb-row">
                <span>{item.position}. «{item.productTitle}» — {item.statusLabel}</span>
                {onSend && <Button size="sm" variant="secondary" onClick={() => onSend(String(item.position))}>فتح</Button>}
              </li>
            ))}
          </ul>
        </Shell>
      );
    case "MANUAL_LIST":
      return <ManualList campaigns={card.campaigns} />;
    case "PLAY":
      return <PlayCard exposureId={card.exposureId} bird={card.bird} outcome={card.outcome} />;
    case "REWARDS":
      return <RewardsCard rewards={card.rewards} />;
    case "VERIFY":
      return <VerifyCard initial={card.result} />;
    case "STAFF_STATS":
      return (
        <Shell title="إحصاءات جاسم الطائر (موظف)" testId="jassim-bird-staff-stats">
          {card.campaigns.map((item) => (
            <div key={item.id} className="jb-staff-campaign">
              <p className="jb-pass-title">«{item.productTitle}» · {item.advertiser} — {item.statusLabel}</p>
              <div className="jb-stats">
                <Stat label="ظهور" value={item.stats.impressions} />
                <Stat label="صحيحة" value={item.stats.correctAnswers} />
                <Stat label="فائزون" value={item.stats.winners} />
                <Stat label="استُلمت" value={item.stats.redeemed} />
              </div>
            </div>
          ))}
          <p className="jb-note">أرقام إجمالية فقط. لصرف جائزة قل «تحقق من جائزة».</p>
        </Shell>
      );
    default:
      return (
        <Shell title="جاسم الطائر" testId="jassim-bird-notice">
          <p className="text-sm">{(card as { text?: string }).text}</p>
        </Shell>
      );
  }
}
