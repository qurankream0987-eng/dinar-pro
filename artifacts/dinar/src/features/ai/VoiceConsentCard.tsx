import { useState } from "react";
import { Link } from "wouter";
import { AudioLines, FileText, Hand, Mic } from "lucide-react";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { InlineAlert } from "@/ui/Feedback";
import { Sheet } from "@/ui/Sheet";
import { saveVoiceConsent, VOICE_NOTICE } from "./voice-consent";

const ICONS = [AudioLines, FileText, Hand];

/** Asked once, before the first voice message or call; agreeing goes straight on. Saying no leaves typing as it was. */
export function VoiceConsentCard({ call, onAgree, onClose }: { call: boolean; onAgree: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
    <Sheet
      open
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      hideClose
      width={440}
      title="قبل أن تتكلم مع جاسم"
      testId="voice-consent"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="secondary" block disabled={busy} onClick={onClose} data-testid="button-voice-consent-close">ليس الآن</Button>
          <Button block loading={busy} onClick={() => void agree()} data-testid="button-voice-consent-agree"><Mic size={18} aria-hidden />{call ? "أوافق وابدأ المكالمة" : "أوافق وتكلّم"}</Button>
        </div>
      }
    >
      <ul className="space-y-3">
        {VOICE_NOTICE.map((line, index) => {
          const Icon = ICONS[index] ?? FileText;
          return <li key={line} className="flex gap-3 text-sm leading-6 text-text-secondary"><Icon size={18} aria-hidden className="mt-1 shrink-0 text-primary" /><span>{line}</span></li>;
        })}
      </ul>
      <Link href="/privacy" className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline">سياسة الخصوصية</Link>
      {error && <InlineAlert tone="danger">{error}</InlineAlert>}
    </Sheet>
  );
}
