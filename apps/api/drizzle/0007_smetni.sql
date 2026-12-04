CREATE TABLE "accounting_sync" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity" text NOT NULL,
	"local_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"idempotency_key" text,
	"external_id" text,
	"external_number" text,
	"external_net_cents" integer,
	"external_vat_cents" integer,
	"external_total_cents" integer,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"last_attempt_at" timestamp with time zone,
	"requested_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "smetni_client_id" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "smetni_client_hash" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "smetni_document_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_sync_record_uq" ON "accounting_sync" USING btree ("entity","local_id");--> statement-breakpoint
CREATE INDEX "accounting_sync_status_idx" ON "accounting_sync" USING btree ("status");