import { useEffect, useState } from "react";
import { Megaphone } from "lucide-react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Badge, InlineAlert } from "@/ui/Feedback";

/**
 * «إعدادات إعلاناتي»: the viewer's own switch for each kind of ad.
 *
 * The list comes from the server (`/account/ad-preferences`), which builds it from the catalog: a new
 * ad type appears here without a change in this file. Turning a kind off hides it for this account
 * only; it does not pause a campaign, change a budget or affect another viewer.
 *
 * The same rows are written by the conversation card, so the two paths always agree.
 */
type PreferenceItem = { id: string; label: string; visible: boolean };
type Card = { title: string; note: string; items: PreferenceItem[] };
type Payload = { preferences: { items: PreferenceItem[] }; card: Card };

export function AdPlacementPreferences() {
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    api("/account/ad-preferences")
      .then((data) => setCard((data as Payload).card))
      .catch((cause) => setError(friendlyError(cause)));

  useEffect(() => {
    void load();
  }, []);

  const toggle = async (item: PreferenceItem) => {
    setBusy(item.id);
    setError("");
    try {
      const data = (await api("/account/ad-preferences", "PUT", { placement: item.id, visible: !item.visible })) as Payload;
      setCard(data.card);
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      setBusy(null);
    }
  };

  const hidden = card?.items.filter((item) => !item.visible).length ?? 0;
  return (
    <section className="mb-5 rounded-xl border border-border bg-card p-4" data-testid="section-ad-preferences">
      <div className="mb-2 flex items-center gap-2">
        <Megaphone size={18} aria-hidden />
        <h2 className="font-bold">{card?.title ?? "إعدادات إعلاناتي"}</h2>
        {card ? <Badge tone={hidden ? "neutral" : "success"}>{hidden ? `${hidden} مخفي` : "كل الأنواع ظاهرة"}</Badge> : null}
      </div>
      <p className="mb-3 text-sm leading-6 text-muted-foreground">
        {card?.note ??
          "اختر ما يظهر لك من كل نوع من الإعلانات. إخفاء نوع لا يوقف حملة ولا يغيّر ميزانيتها، ولا يؤثر على أي مستخدم آخر."}
      </p>
      {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
      {!card && !error ? (
        <p className="text-sm text-muted-foreground" aria-busy="true">
          جارٍ التحميل…
        </p>
      ) : null}
      {card ? (
        <ul className="divide-y divide-border" data-testid="list-ad-preferences">
          {card.items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-sm">{item.label}</span>
              <button
                type="button"
                role="switch"
                aria-checked={item.visible}
                aria-label={`${item.label}: ${item.visible ? "ظاهر" : "مخفي"}`}
                disabled={busy === item.id}
                onClick={() => void toggle(item)}
                data-testid={`switch-ad-preference-${item.id.toLowerCase()}`}
                className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${
                  item.visible ? "border-primary bg-primary" : "border-border bg-muted"
                } disabled:opacity-60`}
              >
                <span
                  className={`absolute top-0.5 h-4.5 w-4.5 rounded-full bg-background transition-all ${
                    item.visible ? "right-0.5" : "right-5.5"
                  }`}
                />
                <span className="sr-only">{item.visible ? "ظاهر" : "مخفي"}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
