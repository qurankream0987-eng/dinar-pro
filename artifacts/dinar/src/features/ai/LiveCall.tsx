import { useEffect, useRef, useState } from "react";
import { type LiveChat, type LiveHandle, type LivePhase, startCall } from "./live-call";
import { LiveOrb } from "./LiveOrb";
import { noteQuotaEnded } from "./PaidExtras";
import { stopReading } from "./voice-output";
import "./live-call.css";

type Shown = LivePhase | "SEARCHING" | "SEARCHING_WEB";
/** Said to screen readers. On the screen the ball's movement and the chat say it. */
const WORDS: Record<Shown, string> = {
  PERMISSION: "اسمح باستخدام الميكروفون",
  CONNECTING: "جارٍ الاتصال",
  LISTENING: "جاسم يسمعك",
  HEARING: "جاسم يسمعك",
  THINKING: "جاسم يجهز الرد",
  SEARCHING: "جاسم يبحث في السوق",
  SEARCHING_WEB: "جاسم يبحث في الخارج",
  SPEAKING: "جاسم يتكلم",
  INTERRUPTED: "جاسم يسمعك",
  RECONNECTING: "انقطع الاتصال، نعيده…",
};
const SILENCE = { caller: 0, jassim: 0 };

/**
 * The call is a ball above the composer and nothing else: the chat stays in view and in use, and the
 * composer's own buttons end the call and mute the microphone. Speaking interrupts Jassim; so does a tap.
 */
export function LiveCall({ chat, searching, searchingWeb, small, muted, onClose }: { chat: LiveChat; searching: boolean; searchingWeb: boolean; /** The newest answer has cards, which need the room. */ small: boolean; muted: boolean; /** With words when the call ended by a fault. */ onClose: (fault?: string) => void }) {
  const [phase, setPhase] = useState<LivePhase>("PERMISSION");
  const [silent, setSilent] = useState(false);
  const handle = useRef<LiveHandle | null>(null);
  const mute = useRef(muted);

  useEffect(() => {
    let gone = false;
    stopReading();
    startCall(chat, {
      phase: (next) => { if (gone) return; setPhase(next); if (next === "SPEAKING") setSilent(false); },
      silent: () => { if (!gone) setSilent(true); },
      heard: () => undefined,
      end: (message) => { handle.current = null; if (!gone) onClose(message); },
    })
      .then((started) => { if (gone) return started.end(); handle.current = started; started.mute(mute.current); })
      .catch((error: { name?: string; status?: number; message?: string }) => {
        if (gone) return;
        noteQuotaEnded(error);
        onClose(error?.name === "NotAllowedError" ? "المكالمة تحتاج إذن الميكروفون. فعّله من إعدادات المتصفح ثم حاول."
          : error?.name === "NotFoundError" ? "لم نجد ميكروفونًا في هذا الجهاز."
          : error?.status ? error.message! : "تعذر بدء المكالمة الآن. حاول بعد قليل.");
      });
    return () => { gone = true; handle.current?.end(); handle.current = null; };
  }, []);
  useEffect(() => { mute.current = muted; handle.current?.mute(muted); }, [muted]);

  const shown: Shown = phase !== "THINKING" ? phase : searchingWeb ? "SEARCHING_WEB" : searching ? "SEARCHING" : phase;
  const working = phase === "THINKING";
  const notice = phase === "RECONNECTING" ? WORDS.RECONNECTING : silent ? "صوت جاسم متوقف الآن. ردوده مكتوبة في المحادثة." : "";
  return (
    <section aria-label="مكالمة مع جاسم" data-testid="live-call" data-phase={shown} dir="rtl" className="jc-live" data-small={small || undefined}>
      <p role="status" className="sr-only">{muted ? "الميكروفون مكتوم" : WORDS[shown]}</p>
      <LiveOrb mood={muted ? "MUTED" : working || phase === "CONNECTING" ? "THINK" : "WAIT"} levels={() => handle.current?.level() ?? SILENCE} />
      {(phase === "SPEAKING" || working) && <button type="button" className="jc-live-tap" aria-label={working ? "أوقف الطلب" : "أسكت جاسم"} onClick={() => handle.current?.hush()} />}
      {notice && <p role="alert" className="jc-live-notice" data-testid={silent ? "live-silent" : undefined}>{notice}</p>}
    </section>
  );
}
