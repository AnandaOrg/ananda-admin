ALTER TYPE "public"."approval_type" ADD VALUE 'claim';--> statement-breakpoint
ALTER TYPE "public"."approval_type" ADD VALUE 'take_over';--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "sellers" text DEFAULT 'brokers' NOT NULL;