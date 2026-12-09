CREATE TABLE "warehouses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"is_main" boolean DEFAULT false NOT NULL,
	"operator" text,
	"address" text,
	"contact_name" text,
	"contact_phone" text,
	"used_for" text,
	"contract_signed_on" date,
	"contract_renews_on" date,
	"contract_fees" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD COLUMN "best_before_on" date;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "warehouses_main_uq" ON "warehouses" USING btree ("is_main") WHERE "warehouses"."is_main";--> statement-breakpoint
-- Until now there was one warehouse. It becomes the main one, named after the company's city, and holds everything recorded so far.
INSERT INTO "warehouses" ("name", "is_main", "used_for") VALUES (COALESCE(NULLIF((SELECT "value"->>'city' FROM "settings" WHERE "key" = 'company'), ''), 'Main warehouse'), true, 'All orders, all year');--> statement-breakpoint
UPDATE "purchases" SET "warehouse_id" = (SELECT "id" FROM "warehouses" WHERE "is_main");--> statement-breakpoint
UPDATE "stock_counts" SET "warehouse_id" = (SELECT "id" FROM "warehouses" WHERE "is_main");--> statement-breakpoint
UPDATE "stock_movements" SET "warehouse_id" = (SELECT "id" FROM "warehouses" WHERE "is_main");--> statement-breakpoint
UPDATE "orders" SET "warehouse_id" = (SELECT "id" FROM "warehouses" WHERE "is_main") WHERE "sent_to_warehouse_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "purchases" ALTER COLUMN "warehouse_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_counts" ALTER COLUMN "warehouse_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ALTER COLUMN "warehouse_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_warehouse_idx" ON "stock_movements" USING btree ("warehouse_id");