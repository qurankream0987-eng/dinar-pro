import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Mic, MicOff, PhoneOff, Square, X, Phone } from "lucide-react";
import { type LiveChat, type LiveHandle, type LivePhase, startCall } from "./live-call";
import { LiveOrb } from "./LiveOrb";
import { stopReading } from "./voice-output";
import "./live-call.css";

type Shown = LivePhase | "SEARCHING" | "ERROR" | "ENDED";
const WORDS: Record<Shown, string> = {
  PERMISSION: "اسمح باستخدام الميكروفون",
  CONNECTING: "جارٍ الاتصال…",
  LISTENING: "تكلم، جاسم يسمعك",
  HEARING: "يكتب ما تقوله…",
  THINKING: "جاسم يفكر…",
  SEARCHING: "جاسم يبحث في السوق…",
  SPEAKING: "جاسم يتكلم، قاطعه متى شئت",
  INTERRUPTED: "توقف جاسم، تفضل",
  RECONNECTING: "انقطع الاتصال، نعيده…",
  ERROR: "تعذرت المكالمة",
  ENDED: "انتهت المكالمة",
};
const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const SILENCE = { caller: 0, jassim: 0 };

/**
 * The call opens as a ball in the middle of the screen. When an answer brings cards it moves above the
 * composer, so the cards are seen and typing works; the ball opens it again.
 */
export function LiveCall({ chat, searching, cards, onClose }: { chat: LiveChat; searching: boolean; /** The newest answer that came with cards. */ cards?: string; onClose: () => void }) {
  const [large, setLarge] = useState(true);
  const shownCards = useRef(cards);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Shown>("PERMISSION");
  const [heard, setHeard] = useState({ text: "", final: true });
  const [fault, setFault] = useState("");
  const [silent, setSilent] = useState(false);
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const handle = useRef<LiveHandle | null>(null);
  const over = phase === "ERROR" || phase === "ENDED";
  const connected = !over && phase !== "PERMISSION" && phase !== "CONNECTING";

  useEffect(() => {
    let gone = false;
    stopReading();
    setPhase("PERMISSION"); setHeard({ text: "", final: true }); setFault(""); setSilent(false); setMuted(false); setSeconds(0);
    startCall(chat, {
      phase: (next) => { if (gone) return; setPhase(next); if (next === "SPEAKING") setSilent(false); },
      // Unheard answers must be readable: the chat comes back.
      silent: () => { if (!gone) { setSilent(true); setLarge(false); } },
      heard: (text, final) => { if (!gone) setHeard({ text, final }); },
      end: (message) => { handle.current = null; if (!gone) { setFault(message ?? ""); setPhase(message ? "ERROR" : "ENDED"); } },
    })
      .then((started) => { if (gone) started.end(); else handle.current = started; })
      .catch((error: { name?: string; status?: number; message?: string }) => {
        if (gone) return;
        setFault(error?.name === "NotAllowedError" ? "المكالمة تحتاج إذن الميكروفون. فعّله من إعدادات المتصفح ثم حاول."
          : error?.name === "NotFoundError" ? "لم نجد ميكروفونًا في هذا الجهاز."
          : error?.status ? error.message! : "تعذر بدء المكالمة الآن. حاول بعد قليل.");
        setPhase("ERROR");
      });
    return () => { gone = true; handle.current?.end(); handle.current = null; };
  }, [attempt]);

  useEffect(() => {
    if (cards && cards !== shownCards.current) setLarge(false);
    shownCards.current = cards;
  }, [cards]);
  const full = large && !over;
  const shrink = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!full) return;
    shrink.current?.focus();
    const leave = (event: KeyboardEvent) => { if (event.key === "Escape") setLarge(false); };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [full]);

  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [connected]);
  useEffect(() => {
    if (phase !== "ENDED") return;
    const timer = window.setTimeout(onClose, 4000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const shown: Shown = phase === "THINKING" && searching ? "SEARCHING" : phase;
  const working = shown === "THINKING" || shown === "SEARCHING";
  const orb = <LiveOrb large={full} mood={muted ? "MUTED" : working ? "THINK" : "WAIT"} levels={() => handle.current?.level() ?? SILENCE} />;
  const screen = (
    <section aria-label="مكالمة مع جاسم" data-testid="live-call" data-phase={shown} dir="rtl" className={full ? "jc-live jc-live-full" : "jc-live"} {...(full ? { role: "dialog", "aria-modal": true } : {})}>
      {full && <button ref={shrink} type="button" className="jc-live-round jc-live-shrink" aria-label="أظهر المحادثة" title="أظهر المحادثة" onClick={() => setLarge(false)}><ChevronDown size={22} aria-hidden /></button>}
      <div className="jc-live-head">
        <p role="status" className="jc-live-state">{muted && (phase === "LISTENING" || phase === "HEARING") ? "الميكروفون مكتوم" : WORDS[shown]}</p>
        {(connected || phase === "ENDED") && <span className="jc-live-time" aria-label={`مدة المكالمة ${time(seconds)}`}>{time(seconds)}</span>}
      </div>
      {full ? orb : !over && <button type="button" className="jc-live-open" aria-label="كبّر شاشة المكالمة" onClick={() => setLarge(true)}>{orb}</button>}
      {over
        ? fault && <p className="jc-live-text">{fault}</p>
        : heard.text && <p className="jc-live-text" dir="auto" data-final={heard.final} data-testid="live-heard">{heard.text}</p>}
      {silent && !over && <p role="alert" className="jc-live-notice" data-testid="live-silent">صوت جاسم متوقف الآن. ردوده مكتوبة في المحادثة.</p>}
      <div className="jc-live-actions">
        {over ? (
          <>
            <button type="button" className="jc-live-wide" onClick={() => setAttempt((value) => value + 1)}><Phone size={18} aria-hidden />اتصل مرة أخرى</button>
            <button type="button" className="jc-live-round" aria-label="إغلاق" onClick={onClose}><X size={20} aria-hidden /></button>
          </>
        ) : (
          <>
            <button type="button" className="jc-live-round" aria-pressed={muted} aria-label={muted ? "تشغيل الميكروفون" : "كتم الميكروفون"} disabled={!connected}
              onClick={() => { handle.current?.mute(!muted); setMuted(!muted); }}>
              {muted ? <MicOff size={20} aria-hidden /> : <Mic size={20} aria-hidden />}
            </button>
            <button type="button" className="jc-live-round" aria-label={working ? "أوقف الطلب" : "أسكت جاسم"} disabled={phase !== "SPEAKING" && !working}
              onClick={() => handle.current?.hush()}>
              <Square size={17} aria-hidden />
            </button>
            <button type="button" data-testid="button-end-call" className="jc-live-round jc-live-end" aria-label="إنهاء المكالمة"
              onClick={() => { if (handle.current) handle.current.end(); else onClose(); }}>
              <PhoneOff size={20} aria-hidden />
            </button>
          </>
        )}
      </div>
    </section>
  );
  return full ? createPortal(screen, document.body) : screen;
}
