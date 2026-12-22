-- Jassim Connect manual link (PR-4, 2026-12-22): a business with no system receives each confirmed
-- request through a signed short-lived link and answers through it (accept, decline, status, an
-- optional live location while out for delivery). The link is stored as its SHA-256 and sealed for
-- the owner's dashboard; it ends when the request closes or expires (a verification link closes once answered). Coordinates exist only while
-- the request is OUT_FOR_DELIVERY and open, and are cleared when it closes.
-- Additive only: one new table. Rollback: DROP TABLE "connect_manual_requests".
CREATE TABLE "connect_manual_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"integration_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"requester_id" text,
	"conversation_id" text,
	"purpose" text NOT NULL,
	"details" jsonb NOT NULL,
	"status" text DEFAULT 'SENT' NOT NULL,
	"link_sha256" text NOT NULL,
	"link_ciphertext" text NOT NULL,
	"link_expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"latitude" double precision,
	"longitude" double precision,
	"location_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connect_manual_requests_link_unique" UNIQUE ("link_sha256"),
	CONSTRAINT "connect_manual_requests_integration_fk" FOREIGN KEY ("integration_id") REFERENCES "connect_integrations"("id"),
	CONSTRAINT "connect_manual_requests_partner_fk" FOREIGN KEY ("partner_id") REFERENCES "connect_partners"("id"),
	CONSTRAINT "connect_manual_requests_requester_fk" FOREIGN KEY ("requester_id") REFERENCES "users"("id") ON DELETE SET NULL,
	CONSTRAINT "connect_manual_requests_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE SET NULL,
	CONSTRAINT "connect_manual_requests_valid" CHECK (
		"purpose" IN ('REQUEST','VERIFICATION')
		AND "status" IN ('SENT','ACCEPTED','DECLINED','PREPARING','READY','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')
		AND "link_sha256" ~ '^[0-9a-f]{64}$'
		AND ("status" NOT IN ('DECLINED','DELIVERED','CANCELLED') OR "closed_at" IS NOT NULL)
		AND ("purpose" = 'VERIFICATION' OR "status" IN ('DECLINED','DELIVERED','CANCELLED') OR "closed_at" IS NULL)
	),
	CONSTRAINT "connect_manual_requests_location_valid" CHECK (
		("latitude" IS NULL) = ("longitude" IS NULL) AND ("latitude" IS NULL) = ("location_at" IS NULL)
		AND ("latitude" IS NULL OR ("status" = 'OUT_FOR_DELIVERY' AND "closed_at" IS NULL))
		AND ("latitude" IS NULL OR ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180))
	)
);
--> statement-breakpoint
CREATE INDEX "connect_manual_requests_partner_idx" ON "connect_manual_requests" ("partner_id","created_at");
--> statement-breakpoint
CREATE INDEX "connect_manual_requests_requester_idx" ON "connect_manual_requests" ("requester_id","created_at");
