/**
 * Canonical UI copy registry for JassimAI (G5 — Task #18 & UI-14).
 * Single source of truth for shared RTL (Arabic) and LTR (English) UI labels,
 * actions, statuses, and honest user-facing messages.
 *
 * Rules:
 * - Brand is always «جاسم» / JassimAI (never «دينار» or BDINAR).
 * - Zero technical jargon (no HTTP codes, SQL, JSON, stack traces, or raw enum names).
 * - Never claims operation success before server confirmation.
 */

export type UiLocale = "ar" | "en";

export interface UiCopyDictionary {
  brand: string;
  actions: {
    confirm: string;
    cancel: string;
    addToCart: string;
    viewDetails: string;
    showDetails: string;
    hideDetails: string;
    hideCard: string;
    restoreCard: string;
    retrySafely: string;
    close: string;
  };
  states: {
    loading: string;
    success: string;
    error: string;
    empty: string;
    disabled: string;
    pendingReview: string;
    confirmed: string;
    cancelled: string;
    expired: string;
    stale: string;
    unavailable: string;
    available: string;
    interrupted: string;
  };
  roles: {
    buyer: string;
    seller: string;
    merchant: string;
    store: string;
    verified: string;
  };
  errors: {
    network: string;
    sessionExpired: string;
    notFound: string;
    generic: string;
  };
}

export const UI_COPY: Record<UiLocale, UiCopyDictionary> = {
  ar: {
    brand: "جاسم",
    actions: {
      confirm: "تأكيد",
      cancel: "إلغاء",
      addToCart: "إضافة إلى السلة",
      viewDetails: "عرض التفاصيل",
      showDetails: "عرض التفاصيل",
      hideDetails: "إخفاء التفاصيل",
      hideCard: "إخفاء البطاقة",
      restoreCard: "استعادة البطاقة",
      retrySafely: "إعادة المحاولة بأمان",
      close: "إغلاق",
    },
    states: {
      loading: "جاري تحميل بيانات البطاقة...",
      success: "تم تحديث البطاقة بنجاح.",
      error: "تعذر تحميل بيانات هذه البطاقة حالياً.",
      empty: "لا توجد بيانات متاحة للعرض حالياً.",
      disabled: "الإجراءات في هذه البطاقة غير متاحة حالياً.",
      pendingReview: "بانتظار المراجعة",
      confirmed: "مؤكدة",
      cancelled: "ملغاة",
      expired: "منتهية الصلاحية",
      stale: "تحتاج تحديثًا",
      unavailable: "غير متاح",
      available: "متوفر",
      interrupted: "انقطع البث قبل اكتمال الرد؛ تم حفظ الجزء الذي وصل بأمان.",
    },
    roles: {
      buyer: "مشتري",
      seller: "بائع",
      merchant: "تاجر",
      store: "متجر",
      verified: "موثّق",
    },
    errors: {
      network: "تعذر الاتصال. تحقق من الإنترنت وحاول مرة أخرى.",
      sessionExpired: "انتهت جلستك. سجّل الدخول مرة أخرى.",
      notFound: "لم نعثر على ما تبحث عنه.",
      generic: "حدث خطأ غير متوقع. حاول مرة أخرى.",
    },
  },
  en: {
    brand: "JassimAI",
    actions: {
      confirm: "Confirm",
      cancel: "Cancel",
      addToCart: "Add to cart",
      viewDetails: "View details",
      showDetails: "Show details",
      hideDetails: "Hide details",
      hideCard: "Hide card",
      restoreCard: "Restore card",
      retrySafely: "Retry safely",
      close: "Close",
    },
    states: {
      loading: "Loading card data...",
      success: "Card updated successfully.",
      error: "Unable to load this card right now.",
      empty: "No data available to display.",
      disabled: "Actions on this card are currently unavailable.",
      pendingReview: "Pending review",
      confirmed: "Confirmed",
      cancelled: "Cancelled",
      expired: "Expired",
      stale: "Needs update",
      unavailable: "Unavailable",
      available: "Available",
      interrupted: "Stream was interrupted before completion; received content has been preserved.",
    },
    roles: {
      buyer: "Buyer",
      seller: "Seller",
      merchant: "Merchant",
      store: "Store",
      verified: "Verified",
    },
    errors: {
      network: "Connection failed. Check your internet connection and try again.",
      sessionExpired: "Your session has expired. Please sign in again.",
      notFound: "We could not find what you were looking for.",
      generic: "An unexpected error occurred. Please try again.",
    },
  },
};

export function getUiCopy(dir?: "rtl" | "ltr" | "auto"): UiCopyDictionary {
  return dir === "ltr" ? UI_COPY.en : UI_COPY.ar;
}
