-- Jassim Ride inside Connect (2027-01-01, item 10, DINAR_JASSIM_RIDE): a passenger asks one driver whose passenger
-- transport an admin verified (partner_registry_entries.ride_status = 'VERIFIED') for a trip from one place to
-- another. The driver accepts and offers a fare; the passenger accepts it before the trip starts. Jassim holds no
-- money: the fare is paid to the driver directly. Marks hold the times of each step.
-- Additive. Rollback: DROP TABLE "ride_requests";
CREATE TABLE "ride_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL REFERENCES "markets"("id"),
	"passenger_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"driver_profile_id" text NOT NULL REFERENCES "driver_profiles"("id") ON DELETE CASCADE,
	"pickup" jsonb NOT NULL,
	"dropoff" jsonb NOT NULL,
	"seats" smallint DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"fare_minor" integer,
	"fare_state" text,
	"currency_code" text NOT NULL,
	"minor_unit_scale" smallint NOT NULL,
	"answer_by" timestamp with time zone NOT NULL,
	"marks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ride_requests_status_valid" CHECK ("status" IN ('REQUESTED','ACCEPTED','ARRIVED','STARTED','COMPLETED','DECLINED','EXPIRED','CANCELLED')),
	CONSTRAINT "ride_requests_fare_valid" CHECK (("fare_minor" IS NULL AND "fare_state" IS NULL) OR ("fare_minor" > 0 AND "fare_state" IN ('PROPOSED','ACCEPTED'))),
	CONSTRAINT "ride_requests_seats_valid" CHECK ("seats" BETWEEN 1 AND 8)
);--> statement-breakpoint
CREATE INDEX "ride_requests_passenger_idx" ON "ride_requests" ("passenger_id","created_at");--> statement-breakpoint
CREATE INDEX "ride_requests_driver_idx" ON "ride_requests" ("driver_profile_id","status");
