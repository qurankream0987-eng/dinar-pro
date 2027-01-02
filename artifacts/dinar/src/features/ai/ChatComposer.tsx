import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { iconButtonClass } from "@/ui/Button";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { ArrowUp, AudioLines, Camera, LoaderCircle, Mic, MicOff, Plus, Square, X } from "lucide-react";
// The camera is loaded on first use; it is not part of the chat's initial bundle.
const CameraCapture = lazy(() => import("./CameraCapture").then((module) => ({ default: module.CameraCapture })));
import { PICK_PHOTO_EVENT, isSearchPhoto, markSearchPhoto } from "./visual-search-photo";
import { textDirection } from "./rich-text";
import { CHAT_VIDEO_TYPES, isChatVideoFile } from "@/features/listing-photo-upload";
import { catalogPdfProblem, isCatalogPdf, isPhotoZip, isPriceSheet, SHEET_ACCEPT } from "./catalog-import/upload";
import { transcribeAiVoiceRecording } from "./ai-api";
import { canDictateLive, LiveDictation, PIECE_MS } from "./live-dictation";
import { noteQuotaEnded, VoiceQuotaOffer } from "./PaidExtras";
import { VoiceConsentCard } from "./VoiceConsentCard";
import { forgetVoiceConsent, voiceConsentGiven } from "./voice-consent";
import { allowReading } from "./speech-server";
import { noteSpokenTurn, readVoiceAutoSend, readVoiceReplies, stopReading, transcriptAction, VoiceAutoSendToggle, VoiceRepliesToggle, writeVoiceAutoSend, writeVoiceReplies } from "./voice-output";
import { EffortPicker } from "./EffortPicker";

export type ReasoningEffort = "low" | "medium" | "high";

const WAVE_BARS = [18, 28, 42, 64, 36, 52, 84, 46, 30, 68, 94, 58, 38, 76, 48, 32, 62, 88, 54, 36, 70, 44, 26, 16];

/** The wave is the call: it stands where «send» stands until there is something to send, and ends the call it began. */
const CallWaveButton = memo(function CallWaveButton({ active, disabled, onClick }: { active: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={active ? "إنهاء المكالمة" : "اتصل بجاسم"} title={active ? "إنهاء المكالمة" : "مكالمة صوتية مع جاسم"}
      data-testid={active ? "button-end-call" : "button-start-call"} data-active={active || undefined} className="dinar-composer-wave-pill">
      {/* Phones have no room for the full wave: they get a round button. */}
      <AudioLines size={20} aria-hidden className="sm:hidden" />
      <svg width="104" height="24" viewBox="0 0 104 24" fill="none" aria-hidden className="hidden sm:block">
        {WAVE_BARS.map((pct, idx) => {
          const h = Math.max(3, Math.round((pct / 100) * 20));
          return <rect key={idx} x={4 + idx * 4.1} y={(24 - h) / 2} width="2.1" height={h} rx="1.05" fill={idx >= 8 && idx <= 15 ? "#f3cc73" : "#38bdf8"} />;
        })}
      </svg>
    </button>
  );
});

/** Drafting stays available while DINAR works. Sending is guarded by the turn owner. */
export const ChatComposer = memo(function ChatComposer({
  draft,
  onDraftChange,
  onSubmit,
  onStop,
  photos,
  onPhotosChange,
  canUploadPhotos,
  busy,
  offline,
  reasoningEffort,
  onReasoningEffortChange,
  allowCatalogPdf = false,
  pdfRead = false,
  sheetImport = false,
  sheetPhotos = false,
  onCall,
  onEndCall,
  muted = false,
  onMute,
  calling = false,
  signedIn,
}: {
  /** Voice needs a consent kept in an account. */
  signedIn: boolean;
  /** The microphone belongs to the call while one is open. */
  calling?: boolean;
  /** Jassim Live: given only when the server offers calls and none is open. For a visitor it asks for an account. */
  onCall?: () => void;
  onEndCall?: () => void;
  /** The microphone of the call under way. */
  muted?: boolean;
  onMute?: (muted: boolean) => void;
  /** G-13: PDF catalog import is offered only when the server reports it on (DINAR_CATALOG_IMPORT). */
  allowCatalogPdf?: boolean;
  /** «جاسم يقرأ PDF»: any PDF can be attached to read and ask about (DINAR_PDF_READ). */
  pdfRead?: boolean;
  /** An Excel or CSV price list (DINAR_SHEET_IMPORT). */
  sheetImport?: boolean;
  /** A ZIP of product photos (DINAR_SHEET_PHOTOS). */
  sheetPhotos?: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  photos: File[];
  onPhotosChange: (files: File[]) => void;
  canUploadPhotos: boolean;
  busy: boolean;
  offline: boolean;
  reasoningEffort: ReasoningEffort;
  onReasoningEffortChange: (value: ReasoningEffort) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraButton = useRef<HTMLButtonElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const mediaStream = useRef<MediaStream | null>(null);
  const audioChunks = useRef<Blob[]>([]);
  const recordingTimer = useRef<number | undefined>(undefined);
  const voiceBase = useRef("");
  const dictation = useRef<LiveDictation | null>(null);
  // Send was pressed while recording: the message goes once its last words are in.
  const sendWhenHeard = useRef(false);
  const [hint, setHint] = useState("");
  const [recording, setRecording] = useState(false);
  // The voice use that waits for the consent.
  const [asking, setAsking] = useState<"MESSAGE" | "CALL" | null>(null);
  useEffect(forgetVoiceConsent, [signedIn]);
  const consented = async (use: "MESSAGE" | "CALL") => {
    if (!signedIn) { setHint("سجّل الدخول لتتكلم مع جاسم، أو اكتب رسالتك."); return false; }
    try {
      if (await voiceConsentGiven()) return true;
      setHint("");
      setAsking(use);
    } catch {
      setHint("تعذر التحقق من موافقتك على الصوت. حاول بعد قليل.");
    }
    return false;
  };
  const hasContent = Boolean(draft.trim()) || photos.length > 0;
  // A visitor is asked for an account first, by the page; the consent is kept in that account.
  const startCall = useStableCallback(async () => { if (!signedIn || await consented("CALL")) onCall?.(); });
  const [cameraOpen, setCameraOpen] = useState(false);
  useEffect(() => {
    const pick = () => fileInput.current?.click();
    window.addEventListener(PICK_PHOTO_EVENT, pick);
    return () => window.removeEventListener(PICK_PHOTO_EVENT, pick);
  }, []);
  const searching = photos.some(isSearchPhoto);
  const [transcribing, setTranscribing] = useState(false);
  // A2: off by default (review first, as before); the choice stays on this device.
  const [autoSend, setAutoSend] = useState(readVoiceAutoSend);
  const [voiceReplies, setVoiceReplies] = useState(readVoiceReplies);
  // This draft came from a recording, so its reply may be read aloud.
  const spoken = useRef(false);
  const submit = useStableCallback(() => {
    if (recorder.current?.state === "recording") {
      sendWhenHeard.current = true;
      window.clearTimeout(recordingTimer.current);
      recorder.current.stop();
      return;
    }
    if (spoken.current && voiceReplies) noteSpokenTurn();
    spoken.current = false;
    onSubmit();
  });
  useEffect(() => {
    if (!draft) spoken.current = false;
  }, [draft]);
  // State, not a ref: the text may already be in the box, so the draft alone would not change.
  const [pendingSend, setPendingSend] = useState<string | null>(null);
  const autoSendRef = useRef(autoSend);
  autoSendRef.current = autoSend;
  const liveState = useRef({ busy, offline });
  liveState.current = { busy, offline };
  useEffect(() => {
    if (pendingSend === null || draft !== pendingSend) return;
    setPendingSend(null);
    submit();
  }, [draft, pendingSend, submit]);
  const [previews, setPreviews] = useState<Array<{ file: File; url: string }>>(
    [],
  );
  useEffect(() => {
    const next = photos.map((file) => ({
      file,
      url: URL.createObjectURL(file),
    }));
    setPreviews(next);
    return () => next.forEach(({ url }) => URL.revokeObjectURL(url));
  }, [photos]);

  useEffect(() => () => {
    dictation.current?.cancel();
    window.clearTimeout(recordingTimer.current);
    if (recorder.current) {
      recorder.current.onstop = null;
      if (recorder.current.state !== "inactive") recorder.current.stop();
    }
    mediaStream.current?.getTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => {
    if (busy || offline) {
      window.clearTimeout(recordingTimer.current);
      const active = recorder.current;
      if (active) {
        dictation.current?.cancel();
        active.onstop = null;
        if (active.state !== "inactive") active.stop();
        recorder.current = null;
      }
      mediaStream.current?.getTracks().forEach((track) => track.stop());
      mediaStream.current = null;
      setRecording(false);
    }
  }, [busy, offline]);

  const toggleVoiceInput = useStableCallback(async () => {
    if (recorder.current) {
      window.clearTimeout(recordingTimer.current);
      recorder.current.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setHint("تسجيل الصوت غير مدعوم في هذا المتصفح. يمكنك كتابة رسالتك.");
      return;
    }
    stopReading();
    if (voiceReplies) allowReading();
    if (!(await consented("MESSAGE")) || recorder.current) return;
    try {
      setHint("سيُرسل التسجيل إلى Groq أو Deepgram لتحويله إلى نص؛ لا يحفظ جاسم ملف الصوت.");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStream.current = stream;
      const supportedTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ];
      const mimeType = supportedTypes.find((type) => MediaRecorder.isTypeSupported(type));
      const active = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      audioChunks.current = [];
      voiceBase.current = draft.trimEnd();
      sendWhenHeard.current = false;
      const withBase = (heard: string) => [voiceBase.current, heard].filter(Boolean).join(" ");
      const type = active.mimeType || mimeType || "";
      const live = canDictateLive(type) ? new LiveDictation(type, (heard) => onDraftChange(withBase(heard))) : null;
      dictation.current = live;
      active.ondataavailable = (event) => {
        if (!event.data.size) return;
        audioChunks.current.push(event.data);
        live?.add(event.data);
      };
      active.onerror = () => {
        live?.cancel();
        active.onstop = null;
        recorder.current = null;
        mediaStream.current?.getTracks().forEach((track) => track.stop());
        mediaStream.current = null;
        setHint("تعذر تسجيل الصوت. تحقق من الميكروفون وحاول مجددًا.");
        setRecording(false);
      };
      active.onstop = async () => {
        recorder.current = null;
        mediaStream.current?.getTracks().forEach((track) => track.stop());
        mediaStream.current = null;
        setRecording(false);
        const audio = new Blob(audioChunks.current, {
          type: active.mimeType || mimeType || "audio/webm",
        });
        audioChunks.current = [];
        if (!audio.size) {
          setHint("لم يُلتقط صوت. حاول التسجيل مجددًا.");
          return;
        }
        if (audio.size > 10 * 1024 * 1024) {
          setHint("التسجيل كبير جدًا. أعد المحاولة بمقطع أقصر.");
          return;
        }
        setTranscribing(true);
        setHint("أحوّل التسجيل إلى نص عربي…");
        try {
          const transcript = (await live?.finish()) ?? (await transcribeAiVoiceRecording(audio));
          const text = withBase(transcript);
          spoken.current = true;
          if (transcriptAction({ autoSend: autoSendRef.current || sendWhenHeard.current, transcript, busy: liveState.current.busy, offline: liveState.current.offline }) === "SEND") {
            setPendingSend(text);
            onDraftChange(text);
            setHint("أرسلت النص المحوّل إلى جاسم.");
          } else {
            onDraftChange(text);
            setHint("راجع النص المحوّل، ثم أرسله إلى جاسم.");
          }
        } catch (error) {
          if ((error as { status?: number }).status === 403) forgetVoiceConsent();
          noteQuotaEnded(error);
          setHint(error instanceof Error ? error.message : "تعذر تحويل التسجيل إلى نص.");
        } finally {
          setTranscribing(false);
        }
      };
      recorder.current = active;
      active.start(live ? PIECE_MS : undefined);
      setRecording(true);
      recordingTimer.current = window.setTimeout(() => {
        if (recorder.current?.state === "recording") {
          setHint("وصل التسجيل إلى الحد الأقصى، جارٍ تحويله إلى نص.");
          recorder.current.stop();
        }
      }, 60_000);
    } catch (error) {
      mediaStream.current?.getTracks().forEach((track) => track.stop());
      mediaStream.current = null;
      setRecording(false);
      setHint(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "لم يُسمح باستخدام الميكروفون. راجع إذن الميكروفون في المتصفح."
          : "تعذر بدء التسجيل. تحقق من إذن الميكروفون.",
      );
    }
  });

  useLayoutEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    const resize = () => {
      textarea.style.height = "auto";
      const height = textarea.scrollHeight;
      textarea.style.height = `${Math.max(44, Math.min(height, 176))}px`;
      textarea.style.overflowY = height > 176 ? "auto" : "hidden";
    };
    resize();
    let width = textarea.parentElement?.clientWidth;
    const parent = textarea.parentElement;
    if (parent) {
      let frame = 0;
      const widthObserver = new ResizeObserver(() => {
        if (parent.clientWidth === width) return;
        width = parent.clientWidth;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(resize);
      });
      widthObserver.observe(parent);
      return () => {
        cancelAnimationFrame(frame);
        widthObserver.disconnect();
      };
    }
    return undefined;
  }, [draft]);

  /** One path for picker, paste and drop: same types, size and count limits. */
  const addFiles = (selected: File[]) => {
    if (!selected.length) return;
    if (!canUploadPhotos) {
      // Owner copy (2026-12-20): PDF import needs an account. No one-time trial is promised until the server enforces one.
      setHint(selected.some(isCatalogPdf) ? "استيراد PDF متاح بعد التسجيل. سجّل مجاناً لتستخدمه." : "سجّل الدخول لإرفاق صور في المحادثة.");
      return;
    }
    const sheets = selected.filter((file) => isPriceSheet(file) || (sheetPhotos && isPhotoZip(file)));
    if (sheets.length) {
      if (!sheetImport) { setHint("قراءة ملفات Excel غير متاحة حاليًا. أرسل صور المنتج أو اكتب تفاصيله."); return; }
      if (selected.length > 1) { setHint("أرسل ملف أسعار واحدًا في كل رسالة، من دون صور."); return; }
      const problem = catalogPdfProblem(sheets[0]!);
      if (problem) { setHint(problem); return; }
      setHint("سأقرأ المنتجات من الملف وأعرضها لتراجعها. لن يُحفظ شيء قبل موافقتك.");
      onPhotosChange([sheets[0]!]);
      return;
    }
    // PDF-to-Product-Catalog: one PDF per message, read into products the merchant reviews.
    const pdfs = selected.filter(isCatalogPdf);
    if (pdfs.length && !allowCatalogPdf && !pdfRead) { setHint("استيراد المنتجات من ملف PDF غير متاح حاليًا. أرسل صور المنتج أو اكتب تفاصيله."); return; }
    if (pdfs.length) {
      if (pdfs.length > 1 || selected.length > 1) { setHint("أرسل ملف PDF واحدًا في كل رسالة، من دون صور."); return; }
      const problem = catalogPdfProblem(pdfs[0]!);
      if (problem) { setHint(problem); return; }
      setHint(pdfRead ? "سأقرأ الملف. اكتب سؤالك عنه إن أردت، أو أرسله كما هو." : "سأقرأ المنتجات من الملف وأعرضها لتراجعها. لن يُحفظ شيء قبل موافقتك.");
      onPhotosChange([pdfs[0]!]);
      return;
    }
    const videos = selected.filter(isChatVideoFile);
    if (videos.length) {
      const video = videos[0]!;
      if (videos.length > 1 || selected.length > 1) { setHint("أرسل فيديو واحدًا في كل رسالة، من دون صور."); return; }
      if (!CHAT_VIDEO_TYPES.has(video.type) || video.size < 1 || video.size > 25 * 1024 * 1024) {
        setHint("اختر فيديو MP4 أو WebM أو MOV بحجم لا يتجاوز 25 ميغابايت.");
        return;
      }
      setHint("سيُحفظ الفيديو في محادثتك بشكل خاص. فهم محتوى الفيديو غير مفعّل بعد.");
      onPhotosChange([video]);
      return;
    }
    if (photos.some((file) => isChatVideoFile(file) || isCatalogPdf(file) || isPriceSheet(file) || isPhotoZip(file))) photos = [];
    const valid = selected.filter(
      (file) =>
        ["image/jpeg", "image/png", "image/webp"].includes(file.type) &&
        file.size > 0 &&
        file.size <= 5 * 1024 * 1024,
    );
    const invalidCount = selected.length - valid.length;
    const remaining = 4 - photos.filter((file) => !isSearchPhoto(file)).length;
    const accepted = valid.slice(0, Math.max(0, remaining));
    if (invalidCount)
      setHint("اختر صور JPEG أو PNG أو WebP لا يتجاوز حجم كل منها 5 ميغابايت.");
    else if (valid.length > remaining)
      setHint("يمكن إرفاق أربع صور كحد أقصى.");
    else setHint("");
    if (accepted.length)
      onPhotosChange([...photos.filter((file) => !isSearchPhoto(file)), ...accepted]);
  };
  const [dragging, setDragging] = useState(false);

  const callOffered = onCall && !hasContent && !recording && !transcribing && !busy;
  return (
    <>
    {cameraOpen && (
      <Suspense fallback={null}>
      <CameraCapture
        onClose={() => {
          setCameraOpen(false);
          window.requestAnimationFrame(() => cameraButton.current?.focus());
        }}
        onConfirm={(file) => {
          setCameraOpen(false);
          onPhotosChange([markSearchPhoto(file)]);
          setHint("أضف وصفًا إن شئت، ثم أرسل الصورة إلى جاسم.");
          input.current?.focus();
        }}
      />
      </Suspense>
    )}
    {asking && (
      <VoiceConsentCard
        call={asking === "CALL"}
        onClose={() => setAsking(null)}
        onAgree={() => {
          setAsking(null);
          if (asking === "CALL") onCall?.();
          else void toggleVoiceInput();
        }}
      />
    )}
    <form
      dir="rtl"
      className="dinar-chat-composer ai-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      aria-label="إرسال رسالة"
    >
      {previews.length > 0 && (
        <div
          dir="rtl"
          className="mx-auto mb-2 flex max-w-3xl items-center gap-2 overflow-x-auto px-1"
          aria-label={searching ? "صورة البحث المرفقة" : "صور الإعلان المرفقة"}
        >
          {previews.map(({ file, url }, index) => (
            <div
              key={`${file.name}-${file.lastModified}-${index}`}
              className="relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-border bg-muted"
            >
              {isCatalogPdf(file) || isPriceSheet(file) || isPhotoZip(file) ? (
                <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 p-1 text-center" data-testid="composer-pdf-preview" title={file.name}>
                  <span className="text-[11px] font-bold">{isPhotoZip(file) ? "ZIP" : isPriceSheet(file) ? "Excel" : "PDF"}</span>
                  <span className="w-full truncate text-[9px]" dir="auto">{file.name}</span>
                </div>
              ) : isChatVideoFile(file) ? (
                <video
                  src={url}
                  muted
                  playsInline
                  preload="metadata"
                  aria-label="معاينة الفيديو المرفق"
                  data-testid="composer-video-preview"
                  className="h-full w-full object-cover"
                />
              ) : (
                <img
                  src={url}
                  alt={searching ? "صورة المنتج الذي تبحث عنه" : `معاينة صورة الإعلان ${index + 1}`}
                  className="h-full w-full object-cover"
                />
              )}
              <button
                type="button"
                aria-label={`إزالة الصورة ${index + 1}`}
                disabled={busy}
                onClick={() => onPhotosChange(photos.filter((_, i) => i !== index))}
                // A 44px target whose visible mark is small, so the photo under it stays in view.
                className="absolute end-0 top-0 flex h-11 w-11 items-start justify-end p-1"
              >
                <span className="grid h-6 w-6 place-items-center rounded-full border border-border bg-card text-foreground"><X size={14} aria-hidden /></span>
              </button>
            </div>
          ))}
          <p className="min-w-32 text-xs leading-5 text-muted-foreground">
            {searching
              ? "سأبحث عن هذا المنتج في العروض المنشورة. صورتك خاصة بك ولا تُنشر."
              : "يمكن لجاسم اقتراح عنوان ووصف ومواصفات مرئية من الصور. راجع كل اقتراح قبل استخدامه."}
          </p>
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        accept={`image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime${allowCatalogPdf || pdfRead ? ",application/pdf" : ""}${sheetImport ? `,${SHEET_ACCEPT}` : ""}${sheetPhotos ? ",.zip" : ""}`}
        multiple
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          addFiles(selected);
        }}
      />
      <div
        className={`ai-composer-box${dragging ? " is-dragging" : ""}${recording ? " is-recording-voice" : ""}`}
        dir="ltr"
        onDragOver={(event) => {
          if (!event.dataTransfer?.types.includes("Files")) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (!files.length) return;
          event.preventDefault();
          setDragging(false);
          if (!busy && !offline) addFiles(files);
        }}
      >
        <button
          type="button"
          aria-label="إرفاق صور للمحادثة"
          aria-describedby="composer-hint"
          data-testid="button-ai-attachment-info"
          disabled={busy || offline}
          onClick={() => {
            if (!canUploadPhotos) {
              setHint("سجّل الدخول لإرفاق صور في المحادثة.");
              return;
            }
            fileInput.current?.click();
          }}
          className={`${iconButtonClass("ghost")} dinar-composer-attachment`}
        >
          <Plus size={20} aria-hidden />
        </button>
        <button
          type="button"
          ref={cameraButton}
          aria-label="ابحث بصورة"
          aria-haspopup="dialog"
          data-testid="button-ai-camera"
          disabled={busy || offline}
          onClick={() => {
            if (!canUploadPhotos) {
              setHint("سجّل الدخول للبحث بصورة.");
              return;
            }
            setCameraOpen(true);
          }}
          className={`${iconButtonClass("ghost")} dinar-composer-attachment`}
        >
          <Camera size={20} aria-hidden />
        </button>
        <textarea
          ref={input}
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData?.files ?? []);
            if (!files.length) return;
            event.preventDefault();
            if (!busy && !offline) addFiles(files);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229 &&
              window.matchMedia("(pointer: fine)").matches
            ) {
              event.preventDefault();
              if (!busy && !offline) submit();
            }
          }}
          rows={1}
          maxLength={4000}
          dir={textDirection(draft) ?? "rtl"}
          placeholder={previews.length ? "ماذا تريد أن أفعل بها؟ مثلًا: اشرحها، لخّصها، أو ابحث عن مشابه لها." : "اسأل جاسم..."}
          aria-label="رسالتك إلى JassimAI"
          data-testid="input-ai-composer"
          className="block min-h-[42px] max-h-44 min-w-0 flex-1 resize-none bg-transparent px-3 py-2 text-base leading-7 outline-none placeholder:text-muted-foreground"
        />
        <div className="flex shrink-0 items-center gap-1.5">
          <EffortPicker value={reasoningEffort} disabled={busy || offline} onChange={onReasoningEffortChange} />
          <button
            type="button"
            aria-label={calling ? (muted ? "تشغيل الميكروفون" : "كتم الميكروفون") : recording ? "إيقاف التسجيل الصوتي" : transcribing ? "جارٍ تحويل التسجيل" : "بدء التسجيل الصوتي"}
            aria-pressed={calling ? muted : recording}
            title={calling ? undefined : "يُرسل التسجيل إلى مزوّد تفريغ صوتي (Groq أو Deepgram)، ثم تراجع النص قبل إرساله."}
            disabled={!calling && (busy || offline || transcribing)}
            onClick={calling ? () => onMute?.(!muted) : toggleVoiceInput}
            className={`${iconButtonClass("ghost")} dinar-composer-mic ${recording ? "is-recording" : ""}`}
          >
            {transcribing ? <LoaderCircle size={19} className="animate-spin" aria-hidden /> : recording || (calling && muted) ? <MicOff size={19} aria-hidden /> : <Mic size={19} aria-hidden />}
          </button>
          {onStop && busy && (
            <button type="button" onClick={onStop} aria-label="إيقاف عرض الرد"
              title="يوقف عرض الرد فقط؛ يتحقق جاسم من نتيجة الطلب على الخادم."
              data-testid="button-stop-ai-response" className={iconButtonClass("outline")}>
              <Square size={18} aria-hidden />
            </button>
          )}
          {(calling || callOffered) && <CallWaveButton active={calling} disabled={offline && !calling} onClick={calling ? () => onEndCall?.() : startCall} />}
          {(calling ? hasContent : !callOffered) && (
            <button
              type="submit"
              disabled={(!draft.trim() && photos.length === 0) || busy || offline}
              aria-label={busy ? "جاسم يعمل الآن" : "إرسال الرسالة"}
              data-testid="button-send-ai-message"
              aria-busy={busy || undefined}
              data-ready={Boolean((draft.trim() || photos.length) && !busy && !offline)}
              className={`${iconButtonClass("solid")} dinar-composer-send`}
            >
              {busy ? (
                <LoaderCircle size={20} className="animate-spin" aria-hidden />
              ) : (
                <ArrowUp size={20} strokeWidth={2.2} aria-hidden />
              )}
            </button>
          )}
        </div>
      </div>
      {signedIn && <VoiceQuotaOffer onSend={onDraftChange} />}
      <p
        id="composer-hint"
        role="status"
        className={
          hint
            ? "basis-full px-3 pb-2 text-xs leading-6 text-muted-foreground"
            : "sr-only"
        }
      >
        {hint}
      </p>
      {(recording || transcribing || autoSend) && (
        <VoiceAutoSendToggle
          checked={autoSend}
          onChange={(value) => {
            setAutoSend(value);
            writeVoiceAutoSend(value);
          }}
        />
      )}
      {(recording || transcribing || voiceReplies) && (
        <VoiceRepliesToggle
          checked={voiceReplies}
          onChange={(value) => {
            setVoiceReplies(value);
            writeVoiceReplies(value);
            if (value) allowReading();
          }}
        />
      )}
      {!hint && <p className="ai-composer-helper">راجع تفاصيل الإجراء قبل تأكيده.</p>}
    </form>
    </>
  );
});
