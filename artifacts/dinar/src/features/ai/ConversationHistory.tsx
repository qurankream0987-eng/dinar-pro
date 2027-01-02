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
  ShoppingCart,
  Store,
  ChartColumn,
  FileText,
  GraduationCap,
  Paperclip,
  Megaphone,
  ScanSearch,
  Copy,
  Lightbulb,
  MoreHorizontal,
  Pencil,
  Trash2,
  ArrowLeft,
  Plug,
  Gift,
  type LucideIcon,
} from "lucide-react";
import { useAccount } from "@/account/Account";
import { InstallAppButton } from "@/components/InstallAppCard";
import { homeConnectCard, neonLook } from "@/lib/look";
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
    | "buy"
    | "sell"
    | "compare"
    | "connect"
    | "attach"
    | "summarize"
    | "learn"
    | "solve"
    | "advertise"
    | "analyze"
    | "bird";
  label: string;
  icon: LucideIcon;
  description?: string;
  prompt?: string;
  prefill?: string;
  attachment?: boolean;
};
export const PRIMARY_ACTIONS: readonly WelcomeAction[] = [
  {
    id: "buy",
    label: "أريد أن أشتري",
    icon: ShoppingCart,
    description: "ابحث عن منتج أو خدمة بسعر مناسب",
    prompt: "أريد أن أشتري شيئًا",
  },
  {
    id: "sell",
    label: "أريد أن أبيع",
    icon: Store,
    description: "اعرض منتجاتك ووصل إلى المزيد من العملاء",
    prompt: "أريد أن أبيع شيئًا",
  },
  {
    id: "compare",
    label: "قارن الأسعار",
    icon: ChartColumn,
    description: "قارن بين المنتجات واختر الأفضل",
    prefill: "أريد مقارنة الأسعار والمواصفات بين: ",
  },
];
/** Shown only with the home Connect switch (see lib/look.ts); a first message like the others. */
export const CONNECT_ACTION: WelcomeAction = {
  id: "connect",
  label: "Jassim Connect",
  icon: Plug,
  description: "اربط متجرك أو نشاطك بجاسم",
  prompt: "أريد جاسم كونكت",
};
const HOME_ACTIONS = homeConnectCard ? [...PRIMARY_ACTIONS, CONNECT_ACTION] : PRIMARY_ACTIONS;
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

/** Shown while the page offers the ways to call Jassim Bird; a first message like the others. */
const BIRD_STARTER: WelcomeAction = { id: "bird", label: "العب واربح", icon: Gift, prompt: "بدي أربح" };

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

/** Today's hour, or the day and the hour. */
function lastUsed(at: string): string {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString("ar-JO-u-nu-latn", { ...(today ? {} : { day: "numeric", month: "numeric" }), hour: "numeric", minute: "2-digit" });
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
  repeated = false,
}: {
  conversation: { id: string; title: string; updatedAt: string };
  /** Another conversation has the same name: its time tells them apart. */
  repeated?: boolean;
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
          {repeated && <time dateTime={conversation.updatedAt}>{lastUsed(conversation.updatedAt)}</time>}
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
  const { birdOnRequest } = useAccount();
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
        <InstallAppButton />
      </div>
      <div
        className="premium-primary-actions"
        role="group"
        aria-label="ابدأ مع جاسم"
        data-count={HOME_ACTIONS.length}
      >
        {HOME_ACTIONS.map((action) => (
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
            {action.id === "connect" && <span className="premium-action-badge">جديد</span>}
            {neonLook && (
              <span className="premium-action-go" aria-hidden="true">
                <ArrowLeft />
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="ai-starters" role="group" aria-label="أمثلة للبدء">
        {(birdOnRequest ? [BIRD_STARTER, ...STARTERS] : STARTERS).map((action) => (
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
