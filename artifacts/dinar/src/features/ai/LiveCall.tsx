import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, PhoneOff } from "lucide-react";
import { iconButtonClass } from "@/ui/Button";
import { type LiveChat, type LiveHandle, type LivePhase, startCall } from "./live-call";
import { stopReading } from "./voice-output";

const PHASE: Record<LivePhase, string> = { CONNECTING: "جارٍ الاتصال…", LISTENING: "جاسم يسمعك", THINKING: "جاسم يبحث…", SPEAKING: "جاسم يتكلم" };
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** The call strip above the composer. The chat stays usable, and cards appear in it as usual. */
export function LiveCall({ chat, onClose }: { chat: LiveChat; onClose: (message?: string) => void }) {
  const [phase, setPhase] = useState<LivePhase>("CONNECTING");
  const [heard, setHeard] = useState("");
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const handle = useRef<LiveHandle | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    let gone = false;
    stopReading();
    startCall(chat, { phase: setPhase, heard: setHeard, end: (message) => { if (!gone) close.current(message); } })
      .then((started) => { if (gone) started.end(); else handle.current = started; })
      .catch((error) => {
        if (gone) return;
        const refused = (error as { name?: string })?.name === "NotAllowedError";
        close.current(refused ? "المكالمة تحتاج إذن الميكروفون. فعّله من إعدادات المتصفح ثم حاول." : (error as { status?: number })?.status ? (error as Error).message : "تعذر بدء المكالمة الآن. حاول بعد قليل.");
      });
    return () => { gone = true; handle.current?.end(); };
  }, []);
  const connected = phase !== "CONNECTING";
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [connected]);
  return (
    <section aria-label="مكالمة مع جاسم" data-testid="live-call" data-phase={phase} className="jc-card mx-4 mb-2 flex items-center gap-3 rounded-2xl border bg-card p-3 md:mx-10">
      <span aria-hidden className={`size-3 shrink-0 rounded-full ${phase === "LISTENING" ? "bg-success" : "bg-primary"} ${connected ? "motion-safe:animate-pulse" : ""}`} />
      <div className="min-w-0 flex-1">
        <p role="status" className="text-sm font-semibold">{muted && phase === "LISTENING" ? "الميكروفون مكتوم" : PHASE[phase]}</p>
        <p className="truncate text-xs text-muted-foreground" dir="auto">{heard ? `سمعت: ${heard}` : "تكلم متى شئت وقاطعه."}</p>
      </div>
      <span className="text-xs tabular-nums text-muted-foreground" aria-hidden>{clock(seconds)}</span>
      <button type="button" className={iconButtonClass("outline")} aria-pressed={muted} aria-label={muted ? "تشغيل الميكروفون" : "كتم الميكروفون"} disabled={!connected}
        onClick={() => { setMuted(!muted); void handle.current?.mute(!muted); }}>
        {muted ? <MicOff size={18} aria-hidden /> : <Mic size={18} aria-hidden />}
      </button>
      <button type="button" data-testid="button-end-call" className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-destructive text-destructive-foreground" aria-label="إنهاء المكالمة"
        onClick={() => { if (handle.current) handle.current.end(); else onClose(); }}>
        <PhoneOff size={18} aria-hidden />
      </button>
    </section>
  );
}
