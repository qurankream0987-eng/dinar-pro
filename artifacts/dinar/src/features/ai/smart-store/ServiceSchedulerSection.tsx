import React, { memo } from "react";
import { Calendar, CheckCircle2, Clock, MapPin, Wrench } from "lucide-react";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";
import { StoreThemeScope } from "./StoreThemeScope";

export interface ServicePackageOption {
  id: string;
  title: string;
  description?: string;
  /** Authoritative server price label (fixed or estimated, explicitly disclosed). */
  priceLabel: string;
  pricingKind: "FIXED" | "ESTIMATED";
}

export interface ServiceTimeSlot {
  slotId: string;
  dateLabel: string;
  timeLabel: string;
  available: boolean;
}

export interface ServiceSchedulerSectionProps {
  cardId: string;
  providerName: string;
  serviceTitle: string;
  coverageArea: string;
  packages: readonly ServicePackageOption[];
  selectedPackageId?: string;
  /** Only real provider-confirmed available slots; empty means show honest unavailable state. */
  availableSlots: readonly ServiceTimeSlot[];
  selectedSlotId?: string;
  bookingStatus?: "IDLE" | "REQUESTED" | "CONFIRMED" | "REJECTED";
  dir?: "rtl" | "ltr";
  onSelectPackage?: (packageId: string) => void;
  onSelectSlot?: (slotId: string) => void;
  onRequestBooking?: () => void;
}

/**
 * SS06 — Services Store Scheduler Section.
 *
 * - Dedicated to SERVICES (maintenance, electrical, plumbing, cleaning, consulting, clinics).
 * - Never forces physical product stock or shipping fields.
 * - Never fabricates available appointment slots or claims a booking is confirmed without server approval.
 */
export const ServiceSchedulerSection = memo(function ServiceSchedulerSection({
  cardId,
  providerName,
  serviceTitle,
  coverageArea,
  packages,
  selectedPackageId,
  availableSlots,
  selectedSlotId,
  bookingStatus = "IDLE",
  dir = "rtl",
  onSelectPackage,
  onSelectSlot,
  onRequestBooking,
}: ServiceSchedulerSectionProps) {
  const isEn = dir === "ltr";
  const realOpenSlots = availableSlots.filter((s) => s.available);
  const canRequest =
    bookingStatus === "IDLE" &&
    Boolean(selectedPackageId) &&
    Boolean(selectedSlotId) &&
    realOpenSlots.some((s) => s.slotId === selectedSlotId) &&
    Boolean(onRequestBooking);

  return (
    <StoreThemeScope sector="SERVICES" dir={dir}>
      <UnifiedCardShell
        label={serviceTitle}
        size="WIDE"
        dir={dir}
        state={bookingStatus === "REJECTED" ? "ERROR" : "READY"}
        header={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">{serviceTitle}</h3>
              <p className="text-xs text-muted-foreground">{providerName}</p>
            </div>
            <span
              data-testid="service-coverage-badge"
              className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2.5 py-0.5 text-[11px] font-semibold"
            >
              <MapPin size={12} aria-hidden="true" />
              {coverageArea}
            </span>
          </div>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground" data-testid="service-booking-status-note">
              {bookingStatus === "CONFIRMED"
                ? isEn
                  ? "Booking confirmed by the service provider."
                  : "تم تأكيد الحجز من مزود الخدمة."
                : bookingStatus === "REQUESTED"
                  ? isEn
                    ? "Booking request sent — awaiting provider confirmation."
                    : "أُرسل طلب الحجز — بانتظار تأكيد مزود الخدمة."
                  : isEn
                    ? "A booking is only confirmed after provider approval."
                    : "لا يُعتبر الموعد مؤكداً إلا بعد موافقة مزود الخدمة."}
            </span>
            <button
              type="button"
              disabled={!canRequest}
              data-testid="service-request-booking-btn"
              onClick={() => onRequestBooking?.()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
              style={{
                backgroundColor: "var(--store-accent)",
                color: "var(--store-accent-fg)",
              }}
            >
              <CheckCircle2 size={14} aria-hidden="true" />
              {isEn ? "Request Appointment" : "طلب حجز الموعد"}
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs" data-testid="service-scheduler-section">
          {/* Service Packages */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-foreground">
              <Wrench size={13} aria-hidden="true" />
              {isEn ? "Service Packages" : "باقات الخدمة"}
            </div>
            <div className="space-y-1.5">
              {packages.map((pkg) => {
                const selected = pkg.id === selectedPackageId;
                return (
                  <button
                    key={pkg.id}
                    type="button"
                    aria-pressed={selected}
                    data-testid={`service-pkg-${pkg.id}`}
                    onClick={() => onSelectPackage?.(pkg.id)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start transition"
                    style={
                      selected
                        ? {
                            backgroundColor: "var(--store-surface-tint)",
                            borderColor: "var(--store-accent)",
                          }
                        : undefined
                    }
                  >
                    <div>
                      <div className="font-bold text-foreground">{pkg.title}</div>
                      {pkg.description && (
                        <div className="text-[11px] text-muted-foreground">{pkg.description}</div>
                      )}
                    </div>
                    <div className="shrink-0 text-end">
                      <div className="font-bold tabular-nums text-foreground">
                        <bdi>{pkg.priceLabel}</bdi>
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {pkg.pricingKind === "FIXED"
                          ? isEn
                            ? "Fixed"
                            : "سعر ثابت"
                          : isEn
                            ? "Estimated"
                            : "سعر تقديري"}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Verified Available Slots */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-foreground">
              <Calendar size={13} aria-hidden="true" />
              {isEn ? "Available Appointments (Provider Verified)" : "المواعيد المتاحة فعلياً لدى المزود"}
            </div>
            {realOpenSlots.length === 0 ? (
              <p
                role="status"
                data-testid="service-no-slots"
                className="rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-muted-foreground"
              >
                {isEn
                  ? "No verified appointment slots are currently available from this provider."
                  : "لا توجد مواعيد متاحة وموثّقة من هذا المزود حالياً."}
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {realOpenSlots.map((slot) => {
                  const selected = slot.slotId === selectedSlotId;
                  return (
                    <button
                      key={slot.slotId}
                      type="button"
                      aria-pressed={selected}
                      data-testid={`service-slot-${slot.slotId}`}
                      onClick={() => onSelectSlot?.(slot.slotId)}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition"
                      style={
                        selected
                          ? {
                              backgroundColor: "var(--store-accent)",
                              color: "var(--store-accent-fg)",
                              borderColor: "var(--store-accent)",
                            }
                          : undefined
                      }
                    >
                      <Clock size={12} aria-hidden="true" />
                      <span>
                        {slot.dateLabel} — {slot.timeLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </UnifiedCardShell>
    </StoreThemeScope>
  );
});
