import { useEffect, useId, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { forgetClips, playAudio } from "./speech-server";

export type VoiceSettings = {
  voices: { key: string; name: string; dialectLabel: string; main: boolean }[];
  selected: string;
  auto: boolean;
  current: string;
  preview: boolean;
};
export function isVoiceSettings(value: unknown): value is VoiceSettings {
  const card = value as VoiceSettings | undefined;
  return Boolean(card && typeof card === "object" && Array.isArray(card.voices) && typeof card.selected === "string" && typeof card.auto === "boolean");
}

// A chat can hold several of these cards; all of them show the same saved choice.
const CHANGED = "jassim-voice-settings";
const share = (settings: VoiceSettings) => window.dispatchEvent(new CustomEvent(CHANGED, { detail: settings }));

/** «إعدادات الصوت»: the voice of calls and read-aloud. The saved choice is read again, so an old card never shows an old one. */
export function VoiceSettingsCard({ card }: { card: VoiceSettings }) {
  const [now, setNow] = useState(card);
  const group = useId();
  const latest = useRef(0);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState("");
  const sample = useRef<{ stop(): void } | null>(null);
  const stop = () => { sample.current?.stop(); sample.current = null; setPlaying(""); };
  useEffect(() => {
    let gone = false;
    forgetClips();
    const changed = (event: Event) => setNow((event as CustomEvent<VoiceSettings>).detail);
    window.addEventListener(CHANGED, changed);
    api("/ai/voices").then((value) => { if (!gone && latest.current === 0 && isVoiceSettings(value)) share(value); }).catch(() => undefined);
    return () => { gone = true; window.removeEventListener(CHANGED, changed); sample.current?.stop(); };
  }, []);
  // Shown at once and corrected by the server's answer; only the last of several quick choices is kept.
  const save = async (change: { voice: string } | { auto: boolean }) => {
    const before = now;
    const mine = ++latest.current;
    setError("");
    setNow("voice" in change ? { ...now, selected: change.voice, current: change.voice, auto: false } : { ...now, auto: change.auto });
    try {
      const saved = await api("/ai/voices", "PUT", change);
      forgetClips();
      if (mine === latest.current) share(saved);
    } catch (cause) {
      if (mine !== latest.current) return;
      setNow(before);
      setError(friendlyError(cause, "تعذر حفظ اختيارك الآن."));
    }
  };
  const listen = async (key: string) => {
    if (playing === key) return stop();
    stop();
    setPlaying(key);
    setError("");
    try {
      const response = await fetch(`/api/ai/voices/${encodeURIComponent(key)}/sample`, { credentials: "same-origin" });
      if (!response.ok) throw new Error();
      const playback = playAudio(await response.blob());
      sample.current = playback;
      await playback.done;
      if (sample.current === playback) stop();
    } catch {
      setPlaying("");
      setError("معاينة هذا الصوت غير متاحة الآن.");
    }
  };
  const main = now.voices.find((voice) => voice.main);
  return (
    <section className="mt-3 max-w-xl space-y-3 rounded-xl border border-border bg-card p-3 text-sm" aria-label="إعدادات الصوت" data-testid="voice-settings">
      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold">صوت جاسم في المكالمات والقراءة</legend>
        {now.voices.map((voice) => (
          <div key={voice.key} className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3" data-testid={`voice-${voice.key}`}>
            <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
              <input type="radio" name={group} className="size-4 shrink-0 accent-primary" checked={now.selected === voice.key} onChange={() => void save({ voice: voice.key })} />
              <span className="min-w-0"><bdi className="font-medium">{voice.name}</bdi> <span className="text-muted-foreground">{voice.dialectLabel}{voice.main ? "، الافتراضي" : ""}{now.auto && now.current === voice.key && now.current !== now.selected ? "، يتكلم الآن" : ""}</span></span>
            </label>
            {now.preview && <button type="button" className="grid size-11 shrink-0 place-items-center" aria-label={playing === voice.key ? "أوقف المعاينة" : `اسمع صوت ${voice.name}`} onClick={() => void listen(voice.key)}>{playing === voice.key ? <Square size={16} aria-hidden /> : <Play size={18} aria-hidden />}</button>}
          </div>
        ))}
      </fieldset>
      <label className="flex min-h-11 cursor-pointer items-center gap-3">
        <input type="checkbox" role="switch" className="size-5 shrink-0 accent-primary" checked={now.auto} onChange={(event) => void save({ auto: event.target.checked })} data-testid="voice-auto" />
        <span>غيّر الصوت حسب لهجتي<span className="block text-xs text-muted-foreground">يتغير عندما تكون لهجتك واضحة. لا نحفظ لهجتك، واختيارك لصوت بعينه يوقف التغيير.</span></span>
      </label>
      {main && (now.selected !== main.key || now.current !== main.key) && <Button size="sm" variant="secondary" onClick={() => void save({ voice: main.key })} data-testid="voice-main">ارجع إلى {main.name}</Button>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  );
}
