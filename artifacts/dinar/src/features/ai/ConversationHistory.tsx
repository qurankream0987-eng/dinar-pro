import React, {
  memo,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Store,
  ChartColumn,
  Megaphone,
  ScanSearch,
  Code2,
  Copy,
  FileText,
  GraduationCap,
  Lightbulb,
  MessageCircleQuestion,
  Paperclip,
  MoreHorizontal,
  Pencil,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { DinarMark } from "@/ui/DinarMark";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
  );
}

/**
 * Conversation starters are only a first message or a composer prefill. None of them sets a
 * mode: the next message is read on its own, so the chat stays open to any topic.
 * `prompt` is sent as typed; `prefill` is placed in the composer for the user to finish.
 */
export type WelcomeAction = {
  id:
    | "ask"
    | "write"
    | "plan"
    | "trade"
    | "attach"
    | "summarize"
    | "learn"
    | "solve"
    | "advertise"
    | "analyze";
  label: string;
  icon: LucideIcon;
  description?: string;
  prompt?: string;
  prefill?: string;
  attachment?: boolean;
};
/**
 * One brain, many capabilities (docs/architecture/ONE-BRAIN-MANY-CAPABILITIES-AR.md): the first
 * screen presents a general assistant; buying and selling is one capability among four. Every
 * action only fills the composer — nothing is sent without the user.
 */
export const PRIMARY_ACTIONS: readonly WelcomeAction[] = [
  {
    id: "ask",
    label: "اسأل أو تعلّم",
    icon: MessageCircleQuestion,
    description: "اشرح لي، لخّص، أو أجب عن أي سؤال",
    prefill: "اشرح لي ",
  },
  {
    id: "write",
    label: "اكتب أو برمج",
    icon: Code2,
    description: "رسالة، مقال، أو كود وحلّ أخطائه",
    prefill: "ساعدني أكتب ",
  },
  {
    id: "plan",
    label: "خطط أو حلّل",
    icon: ChartColumn,
    description: "خطة، قرار، أو تحليل لمشروعك",
    prefill: "ساعدني أخطط لـ ",
  },
  {
    id: "trade",
    label: "اشترِ أو بِع",
    icon: Store,
    description: "ابحث عن منتج أو خدمة، أو اعرض ما تبيعه",
    prefill: "أريد أن أشتري أو أبيع",
  },
];
export const STARTERS: readonly WelcomeAction[] = [
  { id: "attach", label: "أرفق صورة أو مستندًا", icon: Paperclip, attachment: true },
  {
    id: "summarize",
    label: "لخّص لي نصًا",
    icon: FileText,
    prefill: "لخّص لي هذا النص: ",
  },
  {
    id: "learn",
    label: "علّمني شيئًا جديدًا",
    icon: GraduationCap,
    prefill: "علّمني عن ",
  },
  {
    id: "solve",
    label: "ساعدني في حل مشكلة",
    icon: Lightbulb,
    prefill: "أواجه مشكلة وأريد مساعدتك في حلها: ",
  },
  {
    id: "advertise",
    label: "أنشئ إعلانًا",
    icon: Megaphone,
    prefill: "ساعدني في إعداد إعلان عن: ",
  },
  {
    id: "analyze",
    label: "حلّل منتجي",
    icon: ScanSearch,
    prefill: "حلّل هذا المنتج بناءً على معلوماته الفعلية: ",
  },
];

/**
 * The DINAR mark alone, alive: it tilts toward the pointer, glows on hover and focus, and a tap
 * moves focus to the composer. Purely presentational; still under reduced motion.
 */
function InteractiveLogo() {
  const ref = useRef<HTMLButtonElement>(null);
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (prefersReducedMotion() || !ref.current) return;
    const box = ref.current.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width - 0.5;
    const y = (event.clientY - box.top) / box.height - 0.5;
    ref.current.style.setProperty("--tilt-x", `${(-y * 14).toFixed(2)}deg`);
    ref.current.style.setProperty("--tilt-y", `${(x * 14).toFixed(2)}deg`);
    ref.current.style.setProperty("--glow-x", `${((x + 0.5) * 100).toFixed(0)}%`);
    ref.current.style.setProperty("--glow-y", `${((y + 0.5) * 100).toFixed(0)}%`);
  };
  const reset = () => {
    ref.current?.style.removeProperty("--tilt-x");
    ref.current?.style.removeProperty("--tilt-y");
  };
  return (
    <button
      ref={ref}
      type="button"
      className="premium-logo"
      aria-label="ابدأ الكتابة لجاسم"
      data-testid="welcome-logo"
      onPointerMove={move}
      onPointerLeave={reset}
      onClick={() =>
        document.querySelector<HTMLTextAreaElement>('[data-testid="input-ai-composer"]')?.focus()
      }
    >
      <span className="premium-logo-halo" aria-hidden="true" />
      <DinarMark size={112} priority className="ai-welcome-logo" />
    </button>
  );
}

export const ConversationItem = memo(function ConversationItem({
  conversation,
  active,
  onClick,
  onDelete,
  onRename,
  onCopy,
  onSelectId,
  onDeleteItem,
  onRenameId,
  onCopyId,
  deleteDisabled,
  copyDisabled,
}: {
  conversation: { id: string; title: string; updatedAt: string };
  active: boolean;
  onClick?: () => void;
  onDelete?: () => void;
  onRename?: (title: string) => Promise<void>;
  onCopy?: () => Promise<void>;
  onSelectId?: (id: string) => void;
  onDeleteItem?: (item: { id: string; title: string }) => void;
  onRenameId?: (id: string, title: string) => Promise<void>;
  onCopyId?: (id: string) => Promise<void>;
  deleteDisabled: boolean;
  copyDisabled: boolean;
}) {
  const title = conversation.title || "محادثة جديدة";
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [copyError, setCopyError] = useState("");
  const [copying, setCopying] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) return;
    const frame = window.requestAnimationFrame(() => input.current?.select());
    return () => window.cancelAnimationFrame(frame);
  }, [editing]);
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    const next = value.replace(/\s+/gu, " ").trim();
    if (saving) return;
    if (!next || next === title) {
      setEditing(false);
      setValue(title);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const sliced = next.slice(0, 80);
      if (onRenameId) await onRenameId(conversation.id, sliced);
      else if (onRename) await onRename(sliced);
      setEditing(false);
    } catch {
      setError("تعذر حفظ الاسم. حاول مجددًا.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div
      className="ai-history-item"
      data-active={active || undefined}
      data-editing={editing || undefined}
    >
      {editing ? (
        <form
          className="ai-history-rename"
          onSubmit={(event) => void save(event)}
        >
          <input
            ref={input}
            value={value}
            maxLength={80}
            disabled={saving}
            aria-label="اسم المحادثة"
            data-testid={`input-rename-conversation-${conversation.id}`}
            onChange={(event) => setValue(event.target.value)}
            onBlur={() => void save()}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setEditing(false);
                setValue(title);
                setError("");
              }
            }}
          />
        </form>
      ) : (
        <button
          type="button"
          onClick={() => {
            if (onSelectId) onSelectId(conversation.id);
            else onClick?.();
          }}
          aria-current={active ? "page" : undefined}
          data-testid={`conversation-${conversation.id}`}
          title={title}
          className="ai-history-item-open pressable"
        >
          <span dir="auto">{title}</span>
        </button>
      )}
      {!editing && (
        <DropdownMenu.Root modal={false} dir="rtl">
          <DropdownMenu.Trigger
            className="ai-history-item-more"
            aria-label={`خيارات المحادثة: ${title}`}
            data-testid={`button-conversation-menu-${conversation.id}`}
          >
            <MoreHorizontal size={17} aria-hidden />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              collisionPadding={12}
              className="ai-menu"
            >
              <DropdownMenu.Item
                className="ai-menu-item"
                disabled={copyDisabled || copying}
                data-testid={`menuitem-copy-conversation-${conversation.id}`}
                onSelect={() => {
                  setCopyError("");
                  setCopying(true);
                  const promise = onCopyId
                    ? onCopyId(conversation.id)
                    : (onCopy?.() ?? Promise.resolve());
                  void promise
                    .catch(() =>
                      setCopyError("تعذر نسخ المحادثة. حاول مجددًا."),
                    )
                    .finally(() => setCopying(false));
                }}
              >
                <Copy size={15} aria-hidden />
                نسخ المحادثة
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="ai-menu-item"
                data-testid={`menuitem-rename-conversation-${conversation.id}`}
                onSelect={() => {
                  setValue(title);
                  setError("");
                  setEditing(true);
                }}
              >
                <Pencil size={15} aria-hidden />
                إعادة التسمية
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="ai-menu-item is-danger"
                disabled={deleteDisabled}
                data-testid={`button-delete-conversation-${conversation.id}`}
                aria-label={`حذف المحادثة: ${title}`}
                onSelect={() => {
                  if (onDeleteItem) onDeleteItem({ id: conversation.id, title });
                  else onDelete?.();
                }}
              >
                <Trash2 size={15} aria-hidden />
                حذف
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      {(error || copyError) && (
        <p role="alert" className="ai-history-item-error">
          {error || copyError}
        </p>
      )}
    </div>
  );
});

export const Welcome = memo(function Welcome({
  onStarter,
  onCompose,
  onImage,
  busy = false,
  footer,
}: {
  onStarter: (value: string) => void;
  onCompose: (prefill: string) => void;
  onImage: () => void;
  busy?: boolean;
  /** Secondary content after the starters (the sponsored row); scrolls with the welcome, never above the composer. */
  footer?: React.ReactNode;
}) {
  const activate = (action: WelcomeAction) => {
    if (busy) return;
    if (action.attachment) onImage();
    else if (action.prompt) onStarter(action.prompt);
    else onCompose(action.prefill ?? action.label);
  };
  return (
    <div className="ai-welcome premium-welcome">
      <div className="ai-welcome-copy">
        <InteractiveLogo />
        <h1>كيف أساعدك اليوم؟</h1>
        <p>اسألني عن أي شيء، أو كلّفني بمهمة — من الكتابة والتخطيط إلى البيع والشراء.</p>
      </div>
      <div
        className="premium-primary-actions"
        role="group"
        aria-label="ابدأ مع جاسم"
      >
        {PRIMARY_ACTIONS.map((action) => (
          <button
            key={action.id}
            type="button"
            className="premium-action-card pressable"
            data-action={action.id}
            data-testid={`welcome-${action.id}`}
            disabled={busy}
            onClick={() => activate(action)}
          >
            <span className="premium-action-icon">
              <action.icon aria-hidden="true" />
            </span>
            <span className="premium-action-copy">
              <strong>{action.label}</strong>
              <span>{action.description}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="ai-starters" role="group" aria-label="أمثلة للبدء">
        {STARTERS.map((action) => (
          <button
            key={action.id}
            type="button"
            disabled={busy}
            onClick={() => activate(action)}
            data-testid={`button-prompt-${action.label}`}
            data-action={action.id}
            className="ai-starter pressable"
          >
            <action.icon size={19} strokeWidth={1.8} aria-hidden="true" />
            <span>{action.label}</span>
          </button>
        ))}
      </div>
      {footer}
    </div>
  );
});
