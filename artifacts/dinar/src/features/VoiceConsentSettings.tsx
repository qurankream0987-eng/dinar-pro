import { useEffect, useState } from "react";
import { Mic } from "lucide-react";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { Badge, InlineAlert } from "@/ui/Feedback";
import { forgetVoiceConsent, saveVoiceConsent, VOICE_NOTICE, voiceConsentGiven } from "@/features/ai/voice-consent";

/** Withdrawing is as easy as agreeing: the same consent, from the account page. */
export function VoiceConsentSettings() {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    forgetVoiceConsent();
    voiceConsentGiven().then(setOn).catch((cause) => setError(friendlyError(cause)));
  }, []);
  const change = async () => {
    setBusy(true);
    setError("");
    try {
      await saveVoiceConsent(!on);
      setOn(!on);
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mb-5 rounded-xl border border-border bg-card p-4" data-testid="section-voice-consent">
      <div className="mb-2 flex items-center gap-2">
        <Mic size={18} aria-hidden />
        <h2 className="font-bold">الصوت مع جاسم</h2>
        {on !== null && <Badge tone={on ? "success" : "neutral"}>{on ? "وافقت" : "متوقف"}</Badge>}
      </div>
      {VOICE_NOTICE.map((line) => <p key={line} className="mb-2 text-sm leading-6 text-muted-foreground">{line}</p>)}
      {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
      {on !== null && (
        <Button size="sm" variant={on ? "secondary" : "primary"} disabled={busy} onClick={() => void change()} data-testid="button-voice-consent-toggle">
          {on ? "سحب الموافقة وإيقاف الصوت" : "أوافق على استخدام الصوت"}
        </Button>
      )}
    </section>
  );
}
