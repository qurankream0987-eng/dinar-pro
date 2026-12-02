import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { PostOrderDeliveryCard } from "../src/features/ai/smart-store/PostOrderDeliveryCard";
import type { DeliveryOrderView } from "../src/features/ai/delivery-types";

const baseOrder: DeliveryOrderView = {
  orderId: "ord-101",
  orderRef: "JM-101",
  orderStatus: "CONFIRMED",
  listingTitle: "وجبة مندي لحم مع بيبسي",
  role: "BUYER",
  capability: "DELIVERY_SUPPORTED",
  options: [
    { method: "PICKUP", label: "استلام شخصي", available: true },
    { method: "SELLER_DELIVERY", label: "توصيل من البائع", available: true },
    { method: "COURIER", label: "مندوب توصيل", available: false, reason: "لا يوجد مندوب متاح في المنطقة الآن" },
  ],
  fulfillment: {
    method: "SELLER_DELIVERY",
    methodLabel: "توصيل من البائع",
    status: "ACCEPTED",
    statusLabel: "تم قبول التوصيل",
    failureLabel: null,
  },
  destination: {
    id: "loc-1",
    purpose: "DELIVERY_DESTINATION",
    purposeLabel: "عنوان التوصيل",
    source: "MANUAL",
    latitude: 31.99,
    longitude: 35.85,
    accuracyMeters: null,
    accuracyNote: null,
    city: "عمّان",
    area: "خلدا",
    addressText: null,
    note: null,
    redacted: false,
    sharedByRole: "BUYER",
    updatedAt: "2026-12-02T05:00:00Z",
  },
  pickupPoint: null,
  serviceLocation: null,
  fee: { implemented: false, note: "يُتفق على رسوم التوصيل حسب سياسة البائع." },
  canSelectMethod: true,
  canChangeDestination: true,
  canSetPickupPoint: false,
  nextActions: [],
  awaitingHandoff: false,
};

test("SS07.1 PostOrderDeliveryCard renders authoritative delivery options, honest unavailable courier reason, tracking state, and never exposes raw coordinates", () => {
  const html = renderToStaticMarkup(
    <PostOrderDeliveryCard
      order={baseOrder}
      trackingState="UNAVAILABLE"
      trackingNote="لم يُسجّل مندوب توصيل معتمد لهذا الطلب بعد."
      dir="rtl"
    />,
  );
  assert.match(html, /JM-101/);
  assert.match(html, /استلام شخصي/);
  assert.match(html, /لا يوجد مندوب متاح في المنطقة الآن/);
  assert.match(html, /data-tracking-state="UNAVAILABLE"/);
  assert.match(html, /عمّان، خلدا/);
  assert.doesNotMatch(html, /31\.99|35\.85/);
});

test("SS07.2 PostOrderDeliveryCard hides courier shipping option for pure service appointments", () => {
  const html = renderToStaticMarkup(
    <PostOrderDeliveryCard order={baseOrder} isServiceAppointment dir="rtl" />,
  );
  assert.doesNotMatch(html, /delivery-option-COURIER/);
  assert.match(html, /خيارات تنفيذ الخدمة المتاحة/);
});
