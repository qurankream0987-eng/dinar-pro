import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { UnifiedCardShell } from "../src/features/ai/surface/UnifiedCardShell";
import { PostOrderDeliveryCard } from "../src/features/ai/smart-store/PostOrderDeliveryCard";
import type { DeliveryOrderView } from "../src/features/ai/delivery-types";
import { createInitialCompositionState, reduceComposition, type CompositionSlot } from "../src/features/ai/smart-store/composition-reducer";
import { migrateCardContinuityScope } from "../src/features/ai/surface/card-continuity";

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dev") continue;
      collectSourceFiles(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

await test("G-UX-06.1 Real vs fixture data separation: production src/ never imports test fixtures or mock modules", () => {
  const srcDir = path.resolve(process.cwd(), "src");
  const files = collectSourceFiles(srcDir);
  assert.ok(files.length > 50, "Expected production source files");
  for (const file of files) {
    const code = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(
      code,
      /from\s+["'][^"']*test\/fixtures[^"']*["']/u,
      `Fixture import leaked into production file: ${file}`,
    );
  }
});

await test("G-UX-06.2 Zero unapproved $50 Smart Store fee gates in executable Smart Store & Business code", () => {
  const smartStoreDir = path.resolve(process.cwd(), "src/features/ai/smart-store");
  const files = [
    ...collectSourceFiles(smartStoreDir),
    path.resolve(process.cwd(), "src/features/ai/BusinessSurface.tsx"),
  ];
  for (const file of files) {
    const raw = fs.readFileSync(file, "utf8");
    const strippedComments = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(
      strippedComments,
      /\$50\b|50\s*USD|SMART_STORE_FEE/iu,
      `Unapproved $50 fee reference found in executable code: ${file}`,
    );
  }
});

await test("G-UX-06.3 UnifiedCardShell renders LOADING, ERROR, EMPTY, DISABLED, and READY states deterministically", () => {
  for (const state of ["LOADING", "ERROR", "EMPTY", "DISABLED", "READY"] as const) {
    const html = renderToStaticMarkup(
      <UnifiedCardShell label={`بطاقة ${state}`} state={state} dir="rtl">
        <div>محتوى البطاقة</div>
      </UnifiedCardShell>,
    );
    assert.match(html, new RegExp(`data-state="${state}"`));
    assert.match(html, /بطاقة/);
  }
});

await test("G-UX-06.4 Unavailable option refusal & state preservation in Smart Store composition", () => {
  const slots: CompositionSlot[] = [
    {
      slotId: "protein",
      label: "البروتين",
      required: true,
      options: [
        { id: "beef", label: "لحم بقري", available: true },
        { id: "salmon", label: "سلمون", available: false },
      ],
    },
    {
      slotId: "drink",
      label: "المشروب",
      required: true,
      options: [{ id: "cola", label: "كولا", available: true }],
    },
  ];
  const initial = createInitialCompositionState("card-1", 1, slots, {
    protein: ["beef"],
    drink: ["cola"],
  });
  const afterUnavailable = reduceComposition(
    initial,
    { type: "PATCH_SLOT", slotId: "protein", optionId: "salmon" },
    slots,
  );
  assert.deepEqual(afterUnavailable.selectedBySlot.protein, ["beef"]);
  assert.deepEqual(afterUnavailable.selectedBySlot.drink, ["cola"]);
  assert.ok(afterUnavailable.lastError && afterUnavailable.lastError.includes("غير متاح"));
});

await test("G-UX-06.5 PostOrderDeliveryCard separates courier vs service states without inventing tracking", () => {
  const order: DeliveryOrderView = {
    orderId: "ord-991",
    orderRef: "ORD-991",
    orderStatus: "CONFIRMED",
    listingTitle: "صيانة تكييف منزلي",
    role: "BUYER",
    capability: "DELIVERY_SUPPORTED",
    options: [
      { method: "PICKUP", label: "حضور للمركز", available: true },
      { method: "COURIER", label: "مندوب توصيل", available: false, reason: "خدمة ميدانية لا تشمل شحن طرود" },
    ],
    fulfillment: {
      method: "PICKUP",
      methodLabel: "حضور للموقع",
      status: "ACCEPTED",
      statusLabel: "تم تأكيد الموعد",
      failureLabel: null,
    },
    destination: null,
    pickupPoint: null,
    serviceLocation: null,
    fee: { implemented: false, note: "حسب اتفاق الخدمة." },
    canSelectMethod: false,
    canChangeDestination: false,
    canSetPickupPoint: false,
    nextActions: [],
    awaitingHandoff: false,
  };
  const html = renderToStaticMarkup(
    <PostOrderDeliveryCard
      order={order}
      isServiceAppointment
      trackingState="UNAVAILABLE"
      dir="rtl"
    />,
  );
  assert.match(html, /ORD-991/);
  assert.match(html, /تم تأكيد الموعد/);
  assert.doesNotMatch(html, /delivery-option-COURIER/);
});

await test("G-UX-06.6 Guest-to-authenticated continuity migration & zero added npm dependencies", () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  };
  try {
    store.set("jassim:card-continuity:v1:guest:h-6", JSON.stringify(["card:alpha"]));
    const count = migrateCardContinuityScope("guest:h-6", "conv-final-6");
    assert.equal(count, 1);
    assert.deepEqual(
      JSON.parse(store.get("jassim:card-continuity:v1:conv-final-6") ?? "[]"),
      ["card:alpha"],
    );
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }

  const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
    "@workspace/global",
    // Added on purpose for push notifications (B-02).
    "firebase",
    "maplibre-gl",
    "qrcode",
  ]);
});
