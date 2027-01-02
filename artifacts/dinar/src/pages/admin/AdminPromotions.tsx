import { useEffect, useState, type FormEvent } from "react";
import { Megaphone } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAdminPromotionProductsQueryKey,
  getGetPromotionProductsQueryKey,
  useCreateAdminPromotionProduct,
  useGetAdminMarketplaceCategories,
  useGetAdminPromotionProducts,
  useUpdateAdminPromotionProduct,
  type PromotionProduct,
} from "@workspace/api-client-react";
import { formatMoney, minorToDecimal } from "@workspace/global";
import { api, useAccount } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { EmptyState, ErrorState, InlineAlert, Skeleton } from "@/ui/Feedback";
import { Field, Input } from "@/ui/Field";
import { PageHeader } from "@/ui/Layout";

type PromotionForm = {
  categoryId: string;
  name: string;
  price: string;
  durationDays: string;
  enabled: boolean;
};

const blankForm = (): PromotionForm => ({
  categoryId: "",
  name: "",
  price: "",
  durationDays: "7",
  enabled: true,
});

function fromProduct(product: PromotionProduct): PromotionForm {
  return {
    categoryId: product.categoryId ?? "",
    name: product.name,
    price: minorToDecimal(product.priceMinor, product.currencyCode),
    durationDays: String(product.durationDays),
    enabled: product.enabled,
  };
}

function priceToMinor(value: string, scale: number) {
  const amount = Number(value);
  const factor = 10 ** scale;
  const minor = Math.round(amount * factor);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(minor) ||
    Math.abs(amount * factor - minor) > 0.000001
  ) {
    throw new Error("أدخل سعرًا موجبًا بدقة العملة المحددة للسوق.");
  }
  return minor;
}

function AdminNavigation() {
  return (
    <nav aria-label="أدوات الإدارة" className="mb-5 flex flex-wrap gap-2">
      <a
        href="/admin/markets"
        className="rounded-lg border border-border bg-card px-3 py-2 text-sm hover:border-primary/50"
      >
        الأسواق
      </a>
      <a
        href="/admin/categories"
        className="rounded-lg border border-border bg-card px-3 py-2 text-sm hover:border-primary/50"
      >
        التصنيفات
      </a>
      <span className="rounded-lg border border-primary/40 bg-primary-soft px-3 py-2 text-sm font-semibold text-primary">
        الترويج
      </span>
      <a
        href="/admin/ad-placements"
        className="rounded-lg border border-border bg-card px-3 py-2 text-sm hover:border-primary/50"
      >
        مواضع إعلانات جاسم
      </a>
    </nav>
  );
}

type CreativeReviewRow = {
  listingId: string;
  state: string;
  seq: number;
  submittedBy: string | null;
  creative: { title?: string; body?: string; destinationUrl?: string; imageUrl?: string | null } | null;
  decisions: { state: string; actorId: string; reason: string | null; note: string | null; atSeq: number }[];
  updatedAt: string;
};

const REVIEW_REASONS: [string, string][] = [
  ["PROHIBITED_CLAIM", "ادعاء غير مسموح أو ضمان غير مثبت"],
  ["MISLEADING", "محتوى مضلل أو غير مطابق للمنتج"],
  ["DESTINATION_MISMATCH", "وجهة الإعلان لا تطابق المحتوى"],
  ["IMAGE_QUALITY", "جودة الصورة غير مناسبة للعرض"],
  ["POLICY_OTHER", "سبب آخر ضمن السياسة (يتطلب ملاحظة)"],
];

const REVIEW_STATE_LABELS: Record<string, string> = {
  SUBMITTED: "بانتظار بدء المراجعة",
  IN_REVIEW: "قيد المراجعة",
  CHANGES_REQUESTED: "طُلبت تعديلات",
  APPROVED: "معتمد للعرض",
  REJECTED: "مرفوض",
};

function CreativeReviewQueue({ currentUserId }: { currentUserId: string }) {
  const [reviews, setReviews] = useState<CreativeReviewRow[]>([]);
  const [filter, setFilter] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reasonByListing, setReasonByListing] = useState<Record<string, string>>({});
  const [noteByListing, setNoteByListing] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = async (stateFilter = filter) => {
    setLoading(true);
    try {
      const qs = stateFilter ? `?state=${encodeURIComponent(stateFilter)}` : "";
      const res = (await api(`/admin/ads/reviews${qs}`)) as { reviews?: CreativeReviewRow[] };
      setReviews(Array.isArray(res.reviews) ? res.reviews : []);
      setError("");
    } catch (e) {
      setError(friendlyError(e, "تعذر تحميل طابور مراجعة الإعلانات."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const decide = async (listingId: string, decision: "START_REVIEW" | "APPROVE" | "REQUEST_CHANGES" | "REJECT") => {
    setBusyId(listingId);
    setError("");
    setNotice("");
    try {
      const reason = reasonByListing[listingId] || "PROHIBITED_CLAIM";
      const note = (noteByListing[listingId] ?? "").trim();
      const body: Record<string, unknown> = { decision };
      if (decision === "REQUEST_CHANGES" || decision === "REJECT") {
        body.reason = reason;
        if (note) body.note = note;
      }
      await api(`/admin/ads/reviews/${encodeURIComponent(listingId)}/decision`, "POST", body);
      setNotice("تم حفظ قرار المراجعة وتحديث حالة الإعلان.");
      await load(filter);
    } catch (e) {
      setError(friendlyError(e, "تعذر تطبيق قرار المراجعة."));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4 md:p-5" data-testid="admin-creative-review-queue">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">طابور مراجعة إبداعات جاسم أدز</h2>
          <p className="text-xs text-muted-foreground">لا يُعرض أي إعلان خاضع للمراجعة حتى يعتمد المراجع محتواه (لا يُسمح بالمراجعة الذاتية).</p>
        </div>
        <select
          className="h-9 rounded-md border border-border bg-background px-2.5 text-xs"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="تصفية حالة المراجعة"
          data-testid="admin-review-filter"
        >
          <option value="">كل الحالات</option>
          <option value="SUBMITTED">بانتظار بدء المراجعة</option>
          <option value="IN_REVIEW">قيد المراجعة</option>
          <option value="CHANGES_REQUESTED">طُلبت تعديلات</option>
          <option value="APPROVED">معتمد</option>
          <option value="REJECTED">مرفوض</option>
        </select>
      </div>
      {error && <InlineAlert tone="danger" title="تعذر التنفيذ">{error}</InlineAlert>}
      {notice && <InlineAlert tone="success" title="تم الحفظ">{notice}</InlineAlert>}
      {loading ? (
        <Skeleton className="h-20 rounded-xl" />
      ) : reviews.length === 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="admin-reviews-empty">لا توجد طلبات مراجعة مطابقة حاليًا.</p>
      ) : (
        <ul className="space-y-3">
          {reviews.map((row) => {
            const isSelf = row.submittedBy === currentUserId;
            const reason = reasonByListing[row.listingId] || "PROHIBITED_CLAIM";
            const note = noteByListing[row.listingId] ?? "";
            const busy = busyId === row.listingId;
            return (
              <li key={row.listingId} className="space-y-2 rounded-xl border border-border p-3 text-sm" data-testid={`admin-review-row-${row.listingId}`} data-state={row.state}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{row.creative?.title || row.listingId}</span>
                  <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">{REVIEW_STATE_LABELS[row.state] ?? row.state}</span>
                </div>
                {row.creative?.body && <p className="text-xs text-muted-foreground">{row.creative.body}</p>}
                {isSelf ? (
                  <p className="text-xs text-muted-foreground">هذا الإعلان مقدم من حسابك؛ يلزم مراجع آخر لاعتماده.</p>
                ) : (
                  <div className="space-y-2 pt-1">
                    {row.state === "SUBMITTED" && (
                      <Button size="sm" variant="secondary" loading={busy} onClick={() => void decide(row.listingId, "START_REVIEW")} data-testid={`admin-review-start-${row.listingId}`}>
                        بدء المراجعة
                      </Button>
                    )}
                    {row.state === "IN_REVIEW" && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          <select
                            className="h-9 rounded-md border border-border bg-background px-2 text-xs"
                            value={reason}
                            onChange={(e) => setReasonByListing((prev) => ({ ...prev, [row.listingId]: e.target.value }))}
                            aria-label="سبب الملاحظة أو الرفض"
                            data-testid={`admin-review-reason-${row.listingId}`}
                          >
                            {REVIEW_REASONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                          </select>
                          <input
                            className="h-9 min-w-[200px] flex-1 rounded-md border border-border bg-background px-2.5 text-xs"
                            placeholder={reason === "POLICY_OTHER" ? "ملاحظة إلزامية لسبب آخر" : "ملاحظة اختيارية للبائع"}
                            value={note}
                            onChange={(e) => setNoteByListing((prev) => ({ ...prev, [row.listingId]: e.target.value }))}
                            data-testid={`admin-review-note-${row.listingId}`}
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" variant="primary" loading={busy} onClick={() => void decide(row.listingId, "APPROVE")} data-testid={`admin-review-approve-${row.listingId}`}>
                            اعتماد الإعلان
                          </Button>
                          <Button size="sm" variant="secondary" loading={busy} disabled={reason === "POLICY_OTHER" && !note.trim()} onClick={() => void decide(row.listingId, "REQUEST_CHANGES")} data-testid={`admin-review-changes-${row.listingId}`}>
                            طلب تعديلات
                          </Button>
                          <Button size="sm" variant="ghost" loading={busy} disabled={reason === "POLICY_OTHER" && !note.trim()} onClick={() => void decide(row.listingId, "REJECT")} data-testid={`admin-review-reject-${row.listingId}`}>
                            رفض
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default function AdminPromotionsPage() {
  const { user, market, markets } = useAccount();
  const queryClient = useQueryClient();
  const categories = useGetAdminMarketplaceCategories();
  const create = useCreateAdminPromotionProduct();
  const update = useUpdateAdminPromotionProduct();
  const [marketId, setMarketId] = useState(market?.id ?? "");
  const [form, setForm] = useState<PromotionForm>(blankForm);
  const [editing, setEditing] = useState<PromotionProduct | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const busy = create.isPending || update.isPending;
  const products = useGetAdminPromotionProducts(marketId, {
    query: {
      enabled: Boolean(marketId),
      queryKey: getGetAdminPromotionProductsQueryKey(marketId),
    },
  });
  // This editor manages Block E plans; the rest of the commercial catalog has its own admin API.
  const standardPlans = (products.data ?? []).filter((product) => !product.productType || product.productType === "STANDARD_PROMOTION");
  const selectedMarket = markets.find((item) => item.id === marketId);
  const activeCategories = (categories.data ?? []).filter(
    (category) => category.isActive,
  );

  useEffect(() => {
    if (!marketId && market?.id) setMarketId(market.id);
  }, [market?.id, marketId]);

  const reset = () => {
    setEditing(null);
    setForm(blankForm());
    setError("");
    setNotice("");
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!selectedMarket) {
      setError("اختر سوقًا صالحًا أولًا.");
      return;
    }
    try {
      const name = form.name.trim();
      const durationDays = Number(form.durationDays);
      if (!name) throw new Error("أدخل اسمًا لخطة الترويج.");
      if (!form.categoryId) throw new Error("اختر تصنيفًا.");
      if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 365)
        throw new Error("مدة الترويج يجب أن تكون من يوم إلى 365 يومًا.");
      const common = {
        categoryId: form.categoryId,
        name,
        placement: "SEARCH_AND_CHAT" as const,
        priceMinor: priceToMinor(form.price, selectedMarket.minorUnitScale),
        durationDays,
        enabled: form.enabled,
      };
      if (editing) {
        await update.mutateAsync({
          marketId,
          id: editing.id,
          data: common,
        });
      } else {
        await create.mutateAsync({ marketId, data: common });
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: getGetAdminPromotionProductsQueryKey(marketId),
        }),
        queryClient.invalidateQueries({
          queryKey: getGetPromotionProductsQueryKey(),
        }),
      ]);
      setNotice(
        editing
          ? "تم تحديث الخطة. الحملات الحالية تحتفظ بسعرها ومدتها الأصليين."
          : "تمت إضافة الخطة إلى السوق.",
      );
      setEditing(null);
      setForm(blankForm());
    } catch (saveError) {
      setError(friendlyError(saveError));
    }
  };

  if (!user) return null;
  if (user.role !== "ADMIN") {
    return (
      <div className="container-app max-w-2xl">
        <PageHeader back="/" title="إدارة الترويج" />
        <InlineAlert tone="danger" title="الوصول مقيّد">
          هذه الصفحة متاحة لإدارة السوق فقط.
        </InlineAlert>
      </div>
    );
  }

  return (
    <div className="container-app max-w-6xl space-y-5 py-6">
      <PageHeader
        back="/"
        title="إدارة الترويج"
        subtitle="اضبط خطط الترويج وأسعارها حسب السوق والتصنيف."
      />
      <AdminNavigation />
      <InlineAlert tone="warning" title="لا توجد مدفوعات فعلية">
        الترويج التجريبي لا يخصم أو يحصّل أموالًا، ولا ينشئ فواتير أو محافظ أو
        مستحقات. تشغيل الظهور الممول يخضع لإعدادات البيئة ولا يفعّل ترتيبًا
        إنتاجيًا.
      </InlineAlert>

      <CreativeReviewQueue currentUserId={user.id} />

      <section className="rounded-2xl border border-border/85 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_12px_28px_-14px_rgba(0,0,0,0.18)] md:p-5">
        <Field label="السوق">
          <select
            className="h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
            value={marketId}
            onChange={(event) => {
              setMarketId(event.target.value);
              reset();
            }}
          >
            {markets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.countryNameAr} · {item.currencyCode}
              </option>
            ))}
          </select>
        </Field>
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)]">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">الخطط الحالية</h2>
          {products.isLoading || categories.isLoading ? (
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-24 rounded-xl" />
              <Skeleton className="h-24 rounded-xl" />
            </div>
          ) : products.isError || categories.isError ? (
            <ErrorState
              title="تعذّر تحميل خطط الترويج"
              onRetry={() => {
                void products.refetch();
                void categories.refetch();
              }}
            />
          ) : standardPlans.length === 0 ? (
            <EmptyState
              icon={Megaphone}
              title="لا توجد خطط لهذا السوق"
              body="أضف خطة من النموذج. ستبقى غير متاحة للبائعين إذا أوقفتها."
            />
          ) : (
            <ul className="space-y-2">
              {standardPlans.map((product) => (
                <li
                  key={product.id}
                  className="flex flex-wrap items-center gap-3 rounded-2xl border border-border/85 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_10px_24px_-14px_rgba(0,0,0,0.16)] transition hover:border-amber-400/40"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{product.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {categories.data?.find(
                        (category) => category.id === product.categoryId,
                      )?.label ?? product.categoryId}
                      {" · "}
                      {formatMoney(product.priceMinor, product.currencyCode)}
                      {" · "}
                      {product.durationDays} يومًا
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {product.enabled ? "متاحة للبائعين" : "متوقفة"}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setEditing(product);
                      setForm(fromProduct(product));
                      setError("");
                      setNotice("");
                    }}
                  >
                    تعديل
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <form
          onSubmit={save}
          className="space-y-4 rounded-2xl border border-amber-400/30 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_16px_36px_-14px_rgba(0,0,0,0.24)] md:p-5"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">
              {editing ? `تعديل: ${editing.name}` : "إضافة خطة"}
            </h2>
            {editing && (
              <Button type="button" variant="ghost" onClick={reset}>
                خطة جديدة
              </Button>
            )}
          </div>
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          {notice && <InlineAlert tone="success">{notice}</InlineAlert>}
          <Field label="التصنيف">
            <select
              required
              className="h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
              value={form.categoryId}
              onChange={(event) =>
                setForm({ ...form, categoryId: event.target.value })
              }
            >
              <option value="">اختر تصنيفًا</option>
              {activeCategories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="اسم الخطة">
            <Input
              required
              maxLength={100}
              value={form.name}
              onChange={(event) =>
                setForm({ ...form, name: event.target.value })
              }
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={`السعر (${selectedMarket?.currencyCode ?? "—"})`}
              hint="يُحفظ بعملة السوق. لا يحدث أي خصم فعلي."
            >
              <Input
                required
                type="number"
                min="0"
                step={
                  selectedMarket
                    ? 1 / 10 ** selectedMarket.minorUnitScale
                    : "any"
                }
                inputMode="decimal"
                value={form.price}
                onChange={(event) =>
                  setForm({ ...form, price: event.target.value })
                }
              />
            </Field>
            <Field label="المدة بالأيام">
              <Input
                required
                type="number"
                min="1"
                max="365"
                step="1"
                value={form.durationDays}
                onChange={(event) =>
                  setForm({ ...form, durationDays: event.target.value })
                }
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) =>
                setForm({ ...form, enabled: event.target.checked })
              }
            />
            الخطة متاحة للبائعين
          </label>
          <p className="text-xs leading-5 text-muted-foreground">
            الموضع الحالي ثابت: نتائج البحث ومحادثة جاسم. تعديل الخطة لا يغيّر
            سعر أو مدة حملة سابقة.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !marketId}>
              {busy ? "جارٍ الحفظ…" : editing ? "حفظ التعديل" : "إضافة الخطة"}
            </Button>
            {(form.name || form.categoryId || form.price) && !busy && (
              <Button type="button" variant="ghost" onClick={reset}>
                إلغاء
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}