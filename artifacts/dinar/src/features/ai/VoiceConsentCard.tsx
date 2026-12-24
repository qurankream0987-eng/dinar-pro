import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Mic, X } from "lucide-react";
import { friendlyError } from "@/lib/errors";
import { saveVoiceConsent, VOICE_NOTICE } from "./voice-consent";
import "./live-call.css";

/** Asked once, before the first voice message or call. Saying no leaves typing as it was. */
export function VoiceConsentCard({ onAgree, onClose }: { onAgree: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const agree = async () => {
    setBusy(true);
    setError("");
    try {
      await saveVoiceConsent(true);
      onAgree();
    } catch (cause) {
      setError(friendlyError(cause));
      setBusy(false);
    }
  };
  return (
    <section aria-label="الموافقة على استخدام الصوت" data-testid="voice-consent" className="jc-live">
      <p ref={heading} tabIndex={-1} className="jc-live-state outline-none">قبل أن تتكلم مع جاسم</p>
      {VOICE_NOTICE.map((line) => <p key={line} className="jc-live-notice">{line}</p>)}
      <p className="jc-live-notice"><Link href="/privacy" className="underline underline-offset-4">سياسة الخصوصية</Link></p>
      {error && <p role="alert" className="jc-live-notice">{error}</p>}
      <div className="jc-live-actions">
        <button type="button" className="jc-live-wide" disabled={busy} onClick={() => void agree()} data-testid="button-voice-consent-agree"><Mic size={18} aria-hidden />أوافق على استخدام الصوت</button>
        <button type="button" className="jc-live-round" aria-label="ليس الآن" disabled={busy} onClick={onClose} data-testid="button-voice-consent-close"><X size={20} aria-hidden /></button>
      </div>
    </section>
  );
}
