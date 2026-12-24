import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, PhoneOff, Square, X, Phone } from "lucide-react";
import { type LiveChat, type LiveHandle, type LivePhase, startCall } from "./live-call";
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
const BARS = 27;

/** The voice layer above the composer. The chat and its cards stay in the middle, and typing still works. */
export function LiveCall({ chat, searching, onClose }: { chat: LiveChat; searching: boolean; onClose: () => void }) {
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
      silent: () => { if (!gone) setSilent(true); },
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
  return (
    <section aria-label="مكالمة مع جاسم" data-testid="live-call" data-phase={shown} className="jc-live">
      <div className="jc-live-head">
        <p role="status" className="jc-live-state">{muted && (phase === "LISTENING" || phase === "HEARING") ? "الميكروفون مكتوم" : WORDS[shown]}</p>
        {(connected || phase === "ENDED") && <span className="jc-live-time" aria-label={`مدة المكالمة ${time(seconds)}`}>{time(seconds)}</span>}
      </div>
      {!over && <Wave handle={handle} muted={muted} />}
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
}

/** Bars that follow the real loudness: turquoise for the caller, gold for Jassim, flat in silence. */
function Wave({ handle, muted }: { handle: { current: LiveHandle | null }; muted: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const quiet = useRef(muted);
  quiet.current = muted;
  useEffect(() => {
    // Fewer steps for people who asked for less motion.
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const past = new Array<number>(Math.ceil(BARS / 2)).fill(0);
    let last = 0;
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - last < (calm ? 400 : 50) || !box.current) return;
      last = now;
      const level = handle.current?.level() ?? { caller: 0, jassim: 0 };
      const jassim = level.jassim > 0;
      past.unshift(jassim ? level.jassim : quiet.current ? 0 : level.caller);
      past.pop();
      box.current.dataset.voice = jassim ? "jassim" : "caller";
      const middle = Math.floor(BARS / 2);
      [...box.current.children].forEach((bar, i) => {
        (bar as HTMLElement).style.transform = `scaleY(${0.08 + 0.92 * past[Math.abs(i - middle)]!})`;
      });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div ref={box} className="jc-live-wave" aria-hidden data-testid="live-wave">{Array.from({ length: BARS }, (_, i) => <i key={i} />)}</div>;
}
