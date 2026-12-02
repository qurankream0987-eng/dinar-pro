# دليل تطوير المحوّل

## 1. متى تحتاج محوّلًا

- مزوّد يتحدث بروتوكولًا قائمًا (OpenAPI/MCP) ⇒ **لا محوّل جديد**؛ الاكتشاف يكفي.
- مزوّد تجارة له شكل استجابة خاص أو تسلسل دفع خاص ⇒ محوّل.
- اختلاف تجميلي فقط ⇒ لا شيء؛ طبّعه في `product.ts`.

## 2. العقد

```ts
interface CommerceAdapter {
  id: string;
  source: ProductSource;
  declaredCapabilities: readonly CanonicalCapabilityId[];
  listProducts(payload: unknown): RawProductInput[];
  readProduct(payload: unknown, productId: string): RawProductInput | null;
  checkout(input: AdapterCheckoutInput): Promise<AdapterCheckoutResult | null>;
  readOrder(payload: unknown, orderId: string): ProviderOrder | null;
}
```

الملف: `src/commerce/adapters.ts`. المحوّل **لا يجري شبكة**: يستلم حمولة جاهزة ويعيد شكلًا قانونيًا. جلب الشبكة يبقى في طبقة الاكتشاف/العميل الآمن.

## 3. خطوات إضافة مزوّد

1. أضف `ProductSource` إن كان جديدًا.
2. اكتب دالة تحويل نقية (`mapXProduct`).
3. أعلن القدرات التي **تستطيع** تنفيذها فعلًا.
4. أضف المحوّل إلى `adapterFor`.
5. أضف fixture واقعيًا في `test/fixtures/commerce.ts`.
6. اختبر: أسعار، خيارات، توفر، عملات، حقول ناقصة، لا ادعاء دفع.
7. وثّق ما هو REAL وما هو SIMULATED في مصفوفة القدرات.

## 4. قواعد إلزامية

| القاعدة | السبب |
|---|---|
| الأسعار أعداد صحيحة بالوحدات الصغرى | لا تقريب صامت |
| لا سعر افتراضي عند غيابه | السعر غير المعروف ليس صفرًا |
| لا `checkoutUrl` مُختلق | رابط الدفع ليس دليلًا ولا يُمثّل التاجر |
| لا قدرة دفع إلا إذا كانت مدعومة فعليًا | زر لا يعمل أسوأ من غياب الزر |
| `readOrder` يعيد `null` عند عدم اليقين | لا تأكيد بلا معرّف مزوّد |
| رفض الحقول غير المعروفة بدل تمريرها | منع تسريب نية النموذج |
| لا تخزين توكنات في المحوّل | الخزنة مسؤولة |

## 5. مثال Shopify (المنفَّذ)

- `mapShopifyProduct`: `"129.50"` → `12950`، `availableForSale` → `IN_STOCK/OUT_OF_STOCK`، `selectedOptions` → خيارات.
- لا اتصال حقيقي؛ `checkout()` يعيد `null` لأن `checkoutUrl` يُنشأ باستدعاء Cart API لم يُنفَّذ.
- التصنيف: **SIMULATED** (عقد مُختبر، لا مزوّد حقيقي).

## 6. مثال Salla (المنفَّذ)

- قدرات: `product.search/read`, `inventory.read`, `price.read`, `order.read`, `shipment.read`, `customer.read`.
- **لا** `cart.*` ولا `checkout.*`: واجهات المنتجات/الطلبات لا تعني جلسة دفع.
- التصنيف: **SIMULATED**؛ أي ادعاء بغير ذلك مرفوض.

## 7. مثال UCP

- القدرات تُشتق من `capabilities` في الملف: `cart` و`checkout` فقط عند إعلانهما.
- `checkoutEndpoint` مطلوب لإنشاء رابط؛ بلا endpoint لا جلسة.
- الدفع لا يُنفَّذ.

## 8. مثال المتجر الأصلي (Native)

- الكتالوج بياناتنا، والدفع صفحة التاجر المسجّلة.
- لا اشتراك Salla/Shopify.
- القدرات الافتراضية تشمل كل التجارة؛ `checkout.*` تُسقط إن لم تُسجَّل صفحة.

## 9. الاختبار

```bash
bun test test/commerce-catalog.test.ts test/commerce-product.test.ts
bun run commerce
```

كل محوّل جديد يجب أن يضيف حالة إلى `docs/REAL_VS_SIMULATED_CAPABILITY_MATRIX.md`، وإلا لا يُقبل.
