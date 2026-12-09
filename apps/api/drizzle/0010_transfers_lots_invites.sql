ALTER TYPE "public"."movement_kind" ADD VALUE 'transfer';--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "pending_broker_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "best_before_on" date;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
-- Best-before dates already entered on purchases go onto the stock they brought in.
UPDATE "stock_movements" m SET "best_before_on" = pl."best_before_on" FROM "purchase_lines" pl WHERE m."kind" = 'purchase_receipt' AND pl."purchase_id" = m."purchase_id" AND pl."flavour" = m."flavour" AND pl."best_before_on" IS NOT NULL;
