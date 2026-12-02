/**
 * Universal Domain Blueprint Registry (SS02 / SS01).
 *
 * Defines sector-adaptive traits, visual theme presets (WCAG 2.2 AA contrast-safe),
 * and progressive conversational intake prompts for JassimAI Universal Smart Stores.
 * Extensible: new sectors compose existing traits without building a separate app.
 */

export type StoreSector =
  | "FOOD"
  | "FASHION"
  | "ELECTRONICS"
  | "FURNITURE"
  | "GROCERY"
  | "SERVICES"
  | "VEHICLES"
  | "GIFTS"
  | "GENERAL";

export type StoreTrait =
  | "CATEGORY_TABS"
  | "MODIFIER_STACK"
  | "VARIANT_MATRIX"
  | "SLOT_BUNDLE_COMPOSER"
  | "SPEC_COMPARISON"
  | "SERVICE_SCHEDULER"
  | "VISUAL_STAGE"
  | "FULFILLMENT_DELIVERY"
  | "SIZE_GUIDE"
  | "BUDGET_BASKET";

export type StoreThemePresetId =
  | "WARM_CRAFT"
  | "MINIMAL_EDITORIAL"
  | "TECH_SLATE"
  | "ORGANIC_HOME"
  | "FRESH_MARKET"
  | "TRUST_SERVICE"
  | "NAVY_GOLD";

export interface StoreThemeTokens {
  id: StoreThemePresetId;
  labelAr: string;
  labelEn: string;
  /** High-contrast accent color for active pills, badges, and focus highlights. */
  accentHex: string;
  /** High-contrast foreground on accent background (>= 4.5:1). */
  accentForegroundHex: string;
  /** Subtle card header/surface tint (CSS color-mix / rgba safe). */
  surfaceTint: string;
  /** Subtle border tint matching the store brand. */
  borderTint: string;
}

export interface BuilderFieldSpec {
  key: string;
  labelAr: string;
  labelEn: string;
  required: boolean;
  exampleAr: string;
  exampleEn: string;
}

export interface DomainBlueprint {
  sector: StoreSector;
  labelAr: string;
  labelEn: string;
  defaultTheme: StoreThemePresetId;
  traits: readonly StoreTrait[];
  /** Whether physical product inventory/shipping fields apply (false for pure SERVICES). */
  usesPhysicalInventory: boolean;
  /** Progressive questions Jassim asks ONLY when missing from the merchant's description. */
  builderFields: readonly BuilderFieldSpec[];
  /** Suggested conversational edit commands for the live draft preview. */
  quickEditPromptsAr: readonly string[];
  quickEditPromptsEn: readonly string[];
}

export const STORE_THEME_PRESETS: Record<StoreThemePresetId, StoreThemeTokens> = {
  WARM_CRAFT: {
    id: "WARM_CRAFT",
    labelAr: "دافئ للضيافة والمطاعم",
    labelEn: "Warm Hospitality",
    accentHex: "#B45309",
    accentForegroundHex: "#FFFFFF",
    surfaceTint: "rgba(180, 83, 9, 0.08)",
    borderTint: "rgba(180, 83, 9, 0.30)",
  },
  MINIMAL_EDITORIAL: {
    id: "MINIMAL_EDITORIAL",
    labelAr: "تحريري للأزياء",
    labelEn: "Editorial Fashion",
    accentHex: "#9F1239",
    accentForegroundHex: "#FFFFFF",
    surfaceTint: "rgba(159, 18, 57, 0.07)",
    borderTint: "rgba(159, 18, 57, 0.28)",
  },
  TECH_SLATE: {
    id: "TECH_SLATE",
    labelAr: "تقني للإلكترونيات",
    labelEn: "Tech Slate",
    accentHex: "#4338CA",
    accentForegroundHex: "#FFFFFF",
    surfaceTint: "rgba(67, 56, 202, 0.08)",
    borderTint: "rgba(67, 56, 202, 0.30)",
  },
  ORGANIC_HOME: {
    id: "ORGANIC_HOME",
    labelAr: "طبيعي للأثاث والمنزل",
    labelEn: "Organic Home",
    accentHex: "#047857",
    accentForegroundHex: "#FFFFFF",
    surfaceTint: "rgba(4, 120, 87, 0.08)",
    borderTint: "rgba(4, 120, 87, 0.28)",
  },
  FRESH_MARKET: {
    id: "FRESH_MARKET",
    labelAr: "طازج للبقالة والتموين",
    labelEn: "Fresh Market",
    accentHex: "#15803D",
    accentForegroundHex: "#FFFFFF",
    surfaceTint: "rgba(21, 128, 61, 0.08)",
    borderTint: "rgba(21, 128, 61, 0.28)",
  },
  TRUST_SERVICE: {
    id: "TRUST_SERVICE",
    labelAr: "مهني للخدمات والمواعيد",
    labelEn: "Trusted Services",
    accentHex: "#0369A1",
    accentForegroundHex: "#FFFFFF",
    surfaceTint: "rgba(3, 105, 161, 0.08)",
    borderTint: "rgba(3, 105, 161, 0.30)",
  },
  NAVY_GOLD: {
    id: "NAVY_GOLD",
    labelAr: "كلاسيكي جاسم (كحلي وذهبي)",
    labelEn: "Jassim Classic",
    accentHex: "#1E3A8A",
    accentForegroundHex: "#FFFFFF",
    surfaceTint: "rgba(30, 58, 138, 0.08)",
    borderTint: "rgba(30, 58, 138, 0.30)",
  },
};

export const DOMAIN_BLUEPRINTS: Record<StoreSector, DomainBlueprint> = {
  FOOD: {
    sector: "FOOD",
    labelAr: "المطاعم والمقاهي",
    labelEn: "Restaurants & Cafes",
    defaultTheme: "WARM_CRAFT",
    traits: ["CATEGORY_TABS", "MODIFIER_STACK", "SLOT_BUNDLE_COMPOSER", "VISUAL_STAGE", "FULFILLMENT_DELIVERY"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم المطعم", labelEn: "Restaurant Name", required: true, exampleAr: "مطعم أرض السعيدة", exampleEn: "Al-Saeedah Kitchen" },
      { key: "serviceArea", labelAr: "الموقع ومناطق التوصيل", labelEn: "Location & Delivery Area", required: true, exampleAr: "عمّان — خلدا وتلاع العلي", exampleEn: "Amman - Khalda" },
      { key: "menuItems", labelAr: "الأصناف والأسعار", labelEn: "Menu Items & Prices", required: true, exampleAr: "مندي لحم، مندي دجاج، بيبسي", exampleEn: "Lamb Mandi, Chicken Mandi, Pepsi" },
      { key: "modifiers", labelAr: "الأحجام والإضافات", labelEn: "Portions & Add-ons", required: false, exampleAr: "نفر عادي/كبير، سلطة، دقوس", exampleEn: "Regular/Large, Salad, Dakous" },
      { key: "hours", labelAr: "أوقات العمل والاستلام", labelEn: "Hours & Pickup/Delivery", required: false, exampleAr: "يومياً 11 ص – 11 م", exampleEn: "Daily 11 AM – 11 PM" },
    ],
    quickEditPromptsAr: ["أضف قسم المشروبات", "عدّل سعر المندي", "غيّر لون المتجر", "عطّل هذا الصنف مؤقتاً"],
    quickEditPromptsEn: ["Add drinks category", "Update Mandi price", "Change store color", "Pause this item"],
  },
  FASHION: {
    sector: "FASHION",
    labelAr: "الأزياء والملابس",
    labelEn: "Fashion & Apparel",
    defaultTheme: "MINIMAL_EDITORIAL",
    traits: ["CATEGORY_TABS", "VARIANT_MATRIX", "SLOT_BUNDLE_COMPOSER", "SIZE_GUIDE", "VISUAL_STAGE", "FULFILLMENT_DELIVERY"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم متجر الأزياء", labelEn: "Store Name", required: true, exampleAr: "دار الأناقة", exampleEn: "Dar Al-Anaqa" },
      { key: "catalog", labelAr: "القطع والأسعار والمقاسات", labelEn: "Items, Prices & Sizes", required: true, exampleAr: "جاكيت صوف (S, M, L)، بنطال تشينو", exampleEn: "Wool Jacket (S, M, L), Chinos" },
      { key: "sizeGuide", labelAr: "دليل المقاسات", labelEn: "Size Guide", required: false, exampleAr: "جدول مقاسات الصدر والطول بالسم", exampleEn: "Chest & length chart in cm" },
      { key: "returnsPolicy", labelAr: "سياسة الاستبدال والشحن", labelEn: "Returns & Shipping Policy", required: false, exampleAr: "استبدال خلال 14 يوماً", exampleEn: "14-day exchange" },
    ],
    quickEditPromptsAr: ["أضف مقاسات وألوان جديدة", "حدّث جدول القياسات", "غيّر لون هوية المتجر", "أضف سياسة استبدال"],
    quickEditPromptsEn: ["Add sizes & colors", "Update size guide", "Change brand theme", "Add return policy"],
  },
  ELECTRONICS: {
    sector: "ELECTRONICS",
    labelAr: "الإلكترونيات والحواسيب",
    labelEn: "Electronics & Computers",
    defaultTheme: "TECH_SLATE",
    traits: ["CATEGORY_TABS", "SPEC_COMPARISON", "SLOT_BUNDLE_COMPOSER", "VARIANT_MATRIX", "FULFILLMENT_DELIVERY"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم المتجر التقني", labelEn: "Store Name", required: true, exampleAr: "تك زون للحواسيب", exampleEn: "TechZone" },
      { key: "catalog", labelAr: "الأجهزة والمواصفات والأسعار", labelEn: "Devices, Specs & Prices", required: true, exampleAr: "معالجات، لوحات أم، شاشات", exampleEn: "CPUs, Motherboards, Monitors" },
      { key: "warranty", labelAr: "شروط الضمان الموثّقة", labelEn: "Warranty Terms", required: false, exampleAr: "كفالة وكيل لمدة سنة", exampleEn: "1-year official warranty" },
    ],
    quickEditPromptsAr: ["أضف مواصفات تقنية", "أضف قاعدة توافق قطع", "عدّل مدة الضمان"],
    quickEditPromptsEn: ["Add technical specs", "Add compatibility rule", "Update warranty"],
  },
  FURNITURE: {
    sector: "FURNITURE",
    labelAr: "الأثاث والمفروشات",
    labelEn: "Furniture & Home",
    defaultTheme: "ORGANIC_HOME",
    traits: ["CATEGORY_TABS", "VARIANT_MATRIX", "SLOT_BUNDLE_COMPOSER", "SPEC_COMPARISON", "VISUAL_STAGE", "FULFILLMENT_DELIVERY"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم معرض المفروشات", labelEn: "Showroom Name", required: true, exampleAr: "بيت الخشب الحديث", exampleEn: "Modern Wood House" },
      { key: "catalog", labelAr: "الأطقم والأبعاد والمواد والأسعار", labelEn: "Sets, Dimensions & Materials", required: true, exampleAr: "كنبة زاوية 320×210 سم قماش كتان", exampleEn: "Sectional sofa 320x210cm linen" },
      { key: "installOption", labelAr: "التوصيل والتركيب المنزلي", labelEn: "Delivery & Installation", required: false, exampleAr: "توصيل وتركيب داخل عمّان", exampleEn: "Delivery & assembly in Amman" },
    ],
    quickEditPromptsAr: ["أضف أبعاد القطعة", "أضف خيارات الأقمشة والألوان", "أضف خدمة التركيب"],
    quickEditPromptsEn: ["Add dimensions", "Add fabric & color finishes", "Add installation option"],
  },
  GROCERY: {
    sector: "GROCERY",
    labelAr: "البقالة والسوبرماركت",
    labelEn: "Grocery & Supermarket",
    defaultTheme: "FRESH_MARKET",
    traits: ["CATEGORY_TABS", "BUDGET_BASKET", "FULFILLMENT_DELIVERY"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم السوبرماركت", labelEn: "Market Name", required: true, exampleAr: "سوق الخيرات اليومي", exampleEn: "Al-Khairat Market" },
      { key: "catalog", labelAr: "الأصناف والأسعار بالعدد أو الوزن", labelEn: "Items by Unit or Weight", required: true, exampleAr: "أرز 5 كغ، زيت زيتون، خضار طازجة", exampleEn: "Rice 5kg, Olive Oil, Fresh Produce" },
      { key: "substitutions", labelAr: "سياسة البدائل عند النفاد", labelEn: "Out-of-Stock Substitutions", required: false, exampleAr: "اقتراح بديل بموافقة العميل", exampleEn: "Suggest substitute on approval" },
    ],
    quickEditPromptsAr: ["أضف قسم الخضار والفواكه", "فعّل اقتراح البدائل", "حدّث أسعار العروض"],
    quickEditPromptsEn: ["Add fresh produce section", "Enable substitution policy", "Update prices"],
  },
  SERVICES: {
    sector: "SERVICES",
    labelAr: "الخدمات والصيانة والحجوزات",
    labelEn: "Services & Bookings",
    defaultTheme: "TRUST_SERVICE",
    traits: ["SERVICE_SCHEDULER", "SPEC_COMPARISON"],
    usesPhysicalInventory: false,
    builderFields: [
      { key: "name", labelAr: "اسم مقدم أو مركز الخدمة", labelEn: "Service Provider Name", required: true, exampleAr: "مركز النور للصيانة الكهربائية", exampleEn: "Al-Noor Electrical Services" },
      { key: "serviceArea", labelAr: "نطاق التغطية الجغرافية", labelEn: "Service Coverage Area", required: true, exampleAr: "عمّان الغربية والزرقاء", exampleEn: "West Amman & Zarqa" },
      { key: "packages", labelAr: "أنواع الخدمات والباقات والتسعير", labelEn: "Service Packages & Pricing", required: true, exampleAr: "فحص كهرباء 25 د.أ، صيانة تكييف 30 د.أ", exampleEn: "Electrical inspection 25 JOD" },
      { key: "availability", labelAr: "الأيام والأوقات المتاحة فعلياً", labelEn: "Real Available Time Slots", required: false, exampleAr: "السبت–الخميس 9 ص – 6 م", exampleEn: "Sat–Thu 9 AM – 6 PM" },
    ],
    quickEditPromptsAr: ["أضف باقة خدمة جديدة", "حدّث نطاق التغطية", "عدّل مواعيد العمل المتاحة"],
    quickEditPromptsEn: ["Add service package", "Update coverage area", "Update available slots"],
  },
  VEHICLES: {
    sector: "VEHICLES",
    labelAr: "المركبات والسيارات",
    labelEn: "Vehicles & Automotive",
    defaultTheme: "TECH_SLATE",
    traits: ["SPEC_COMPARISON", "VISUAL_STAGE"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم المعرض", labelEn: "Dealership Name", required: true, exampleAr: "معرض الأفق للسيارات", exampleEn: "Horizon Motors" },
      { key: "catalog", labelAr: "المركبات والموديلات والأسعار", labelEn: "Vehicles, Models & Prices", required: true, exampleAr: "سيدان هايبرد 2024", exampleEn: "2024 Hybrid Sedan" },
    ],
    quickEditPromptsAr: ["أضف مواصفات الفحص", "عدّل السعر المعلن"],
    quickEditPromptsEn: ["Add inspection specs", "Update listed price"],
  },
  GIFTS: {
    sector: "GIFTS",
    labelAr: "الهدايا والمناسبات",
    labelEn: "Gifts & Occasions",
    defaultTheme: "MINIMAL_EDITORIAL",
    traits: ["CATEGORY_TABS", "MODIFIER_STACK", "SLOT_BUNDLE_COMPOSER", "FULFILLMENT_DELIVERY"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم المتجر", labelEn: "Store Name", required: true, exampleAr: "لمسة هدية", exampleEn: "Gift Touch" },
      { key: "catalog", labelAr: "الهدايا والتغليف والأسعار", labelEn: "Gifts, Wrapping & Prices", required: true, exampleAr: "باقة ورد، بطاقة إهداء، شوكولاتة", exampleEn: "Bouquet, Gift Card, Chocolate" },
    ],
    quickEditPromptsAr: ["أضف خيار بطاقة إهداء", "عدّل خيارات التغليف"],
    quickEditPromptsEn: ["Add gift note option", "Update wrapping options"],
  },
  GENERAL: {
    sector: "GENERAL",
    labelAr: "متجر ذكي عام",
    labelEn: "General Smart Store",
    defaultTheme: "NAVY_GOLD",
    traits: ["CATEGORY_TABS", "VARIANT_MATRIX", "FULFILLMENT_DELIVERY"],
    usesPhysicalInventory: true,
    builderFields: [
      { key: "name", labelAr: "اسم المتجر", labelEn: "Store Name", required: true, exampleAr: "متجر الواحة", exampleEn: "Oasis Store" },
      { key: "catalog", labelAr: "المنتجات والأسعار", labelEn: "Products & Prices", required: true, exampleAr: "قائمة المنتجات مع الأسعار", exampleEn: "Product list with prices" },
    ],
    quickEditPromptsAr: ["أضف منتجاً جديداً", "عدّل السعر", "غيّر لون المتجر"],
    quickEditPromptsEn: ["Add a new product", "Edit price", "Change store color"],
  },
};

export function normalizeStoreSector(raw?: string | null): StoreSector {
  if (!raw) return "GENERAL";
  const upper = raw.trim().toUpperCase();
  if (upper in DOMAIN_BLUEPRINTS) return upper as StoreSector;
  if (upper === "OCCASION" || upper === "ACCESSORIES") return "FASHION";
  const lower = raw.toLowerCase();
  if (/مطعم|مندي|مقهى|كافيه|أكل|وجب|برغر|food|restaurant|cafe|menu/i.test(lower)) return "FOOD";
  if (/ملابس|أزياء|طقم|جاكيت|فستان|أحذية|fashion|clothing|apparel|outfit/i.test(lower)) return "FASHION";
  if (/إلكترون|كمبيوتر|حاسوب|هاتف|لابتوب|جوال|electronics|computer|phone|laptop/i.test(lower)) return "ELECTRONICS";
  if (/أثاث|مفروشات|كنب|غرفة|طاولة|furniture|sofa|home/i.test(lower)) return "FURNITURE";
  if (/بقالة|سوبرماركت|مقاضي|تموين|خضار|grocery|supermarket/i.test(lower)) return "GROCERY";
  if (/خدم|صيان|كهربا|سباك|تنظيف|تركيب|استشار|عياد|حجز|service|repair|plumb|clean|book|clinic/i.test(lower)) return "SERVICES";
  if (/سيار|مركب|vehicle|car|auto/i.test(lower)) return "VEHICLES";
  if (/هدي|ورود|مناسب|gift|flower/i.test(lower)) return "GIFTS";
  return "GENERAL";
}

export function resolveDomainBlueprint(rawSectorOrPrompt?: string | null): DomainBlueprint {
  return DOMAIN_BLUEPRINTS[normalizeStoreSector(rawSectorOrPrompt)];
}

export function resolveStoreTheme(
  sectorOrPrompt?: string | null,
  overrideThemeId?: StoreThemePresetId | null,
): StoreThemeTokens {
  if (overrideThemeId && overrideThemeId in STORE_THEME_PRESETS) {
    return STORE_THEME_PRESETS[overrideThemeId];
  }
  const blueprint = resolveDomainBlueprint(sectorOrPrompt);
  return STORE_THEME_PRESETS[blueprint.defaultTheme];
}
