# عقد بطاقة المنتج في المحادثة

## 1. المبدأ

البطاقة **عرض لبيانات خادم**، لا كائن مستقل. تُبنى في `src/commerce/cards.ts` من منتج مخزَّن، وتُعاد كما هي. لا يملأ النموذج سعرًا ولا شعارًا ولا إجراءً.

## 2. الأنواع الخمسة (لا تُدمج)

| `kind` | يمثّل | معرّفات |
|---|---|---|
| `DISCOVERY` | نتيجة بحث | `productId` |
| `PRODUCT` | تفاصيل منتج | `productId` |
| `CART_ITEM` | عنصر سلة | `cartId`, `cartItemId` |
| `CHECKOUT` | جلسة دفع | `checkoutSessionId` |
| `ORDER` | طلب مؤكَّد | `orderId` |

`displayState` يوضّح للإنسان أي حالة، لكن النوع هو السلطة.

## 3. الشكل

```json
{
  "cardId": "c1f…",
  "kind": "PRODUCT",
  "merchant": {
    "merchantId": "m_shop_a_example",
    "name": "متجر الرياض",
    "domain": "shop-a.example",
    "logo": { "url": "https://shop-a.example/logo.png", "verified": true, "kind": "VERIFIED_ASSET" },
    "verified": true
  },
  "product": {
    "productId": "laptop",
    "title": "حاسوب محمول",
    "image": "https://shop-a.example/i/laptop.png",
    "price": { "amount": 349900, "currency": "SAR" },
    "availability": "IN_STOCK",
    "selectedOptions": { "ram": "16GB" },
    "source": "NATIVE",
    "productUrl": "https://shop-a.example/p/laptop"
  },
  "actions": [
    { "id": "VIEW_DETAILS", "enabled": true, "capability": "product.read", "requiresConfirmation": false },
    { "id": "ADD_TO_CART", "enabled": true, "capability": "cart.update", "requiresConfirmation": false },
    { "id": "BUY_NOW", "enabled": true, "capability": "checkout.prepare", "requiresConfirmation": true }
  ],
  "freshness": "LIVE",
  "refs": {},
  "displayState": "تفاصيل منتج"
}
```

## 4. قاعدة الإجراء

`enabled = القدرة مصرّحة ومتاحة && الحالة تسمح`.

| الإجراء | يتطلب |
|---|---|
| `VIEW_DETAILS` | `product.read` |
| `SELECT_VARIANT` | `product.read` + أكثر من متغير |
| `ADD_TO_CART` | `cart.update` + متوفر + طازج |
| `BUY_NOW` | `checkout.prepare` + متوفر + طازج |
| `VIEW_STORE` | رابط منتج HTTPS |
| `CONTINUE_CHECKOUT` | `checkout.read` + `checkoutSessionId` |
| `VIEW_ORDER` | `order.read` + `orderId` |

الإجراء المعطّل يحمل `reason` بالعربية. لا زر بلا معنى.

## 5. الهوية البصرية للتاجر

- الشعار من أصل على نطاق التاجر؛ وإلا `logo.url=null` و`kind=FALLBACK`.
- `verified` يعني أن النطاق تحقق بوسيلة مسمّاة، لا أن الشعار جميل.
- الاسم والنطاق يظهران دائمًا حتى مع غياب الشعار.

## 6. ثبات الحالة

- `cardId` مشتق من (النوع، التاجر، المنتج، المراجع) — إعادة البناء لا تغيّر المعرّف.
- حذف البطاقة من العرض لا يحذف عنصر السلة أو الطلب.
- استعادة البطاقة لا تعيد التنفيذ.
- النقر المتكرر: يُمرَّر `Idempotency-Key`، فالخادم لا يضيف مرتين.
- كل بطاقة تقرأ من الخادم؛ لا حالة محلية مصدرها النموذج.

## 7. ما لا تحمله البطاقة

- توكنات أو مفاتيح أو نقاط نهاية داخلية.
- وصفًا خامًا من المزوّد (لا يُعرض HTML).
- سعرًا أو خصمًا أو شحنًا غير مُتحقَّق.
- إجراء دفع.

## 8. مسؤولية Google

العقد والبيانات جاهزان. العرض البصري (التخطيط، الاستجابة، RTL، إمكانية الوصول، الحركة) مسؤولية Google، بشرط ألا تغيّر `enabled` أو السلطة. التفاصيل في `CLAUDE_REVIEW_HANDOFF.md` §9.

## 9. الاختبار

`test/commerce-cards.test.ts`: تقييد الإجراءات، حالات المنتج، خمسة أنواع، ثبات `cardId`، الشعار البديل، غياب رابط المتجر.
