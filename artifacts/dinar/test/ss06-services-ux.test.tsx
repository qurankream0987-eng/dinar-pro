import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { ServiceSchedulerSection } from "../src/features/ai/smart-store/ServiceSchedulerSection";

test("SS06.1 ServiceSchedulerSection renders service packages, coverage area, verified slots, and never claims unconfirmed booking", () => {
  const html = renderToStaticMarkup(
    <ServiceSchedulerSection
      cardId="srv-1"
      providerName="مركز النور للصيانة الكهربائية"
      serviceTitle="فحص وصيانة كهرباء منزلية"
      coverageArea="عمّان الغربية"
      packages={[
        { id: "p1", title: "فحص شامل للوحة الكهربائية", priceLabel: "25.00 د.أ", pricingKind: "FIXED" },
      ]}
      selectedPackageId="p1"
      availableSlots={[
        { slotId: "s1", dateLabel: "غداً", timeLabel: "11:00 ص", available: true },
        { slotId: "s2", dateLabel: "غداً", timeLabel: "2:00 م", available: false },
      ]}
      selectedSlotId="s1"
      bookingStatus="IDLE"
      onRequestBooking={() => undefined}
      dir="rtl"
    />,
  );
  assert.match(html, /عمّان الغربية/);
  assert.match(html, /service-pkg-p1/);
  assert.match(html, /service-slot-s1/);
  assert.doesNotMatch(html, /service-slot-s2/);
  assert.match(html, /لا يُعتبر الموعد مؤكداً إلا بعد موافقة مزود الخدمة/);
});

test("SS06.2 ServiceSchedulerSection shows honest empty state when no provider slots exist", () => {
  const html = renderToStaticMarkup(
    <ServiceSchedulerSection
      cardId="srv-2"
      providerName="مركز النور"
      serviceTitle="صيانة تكييف"
      coverageArea="الزرقاء"
      packages={[]}
      availableSlots={[]}
      dir="rtl"
    />,
  );
  assert.match(html, /service-no-slots/);
});
