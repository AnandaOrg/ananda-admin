ALTER TABLE "expenses" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "paid_on" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "paid_via" text;--> statement-breakpoint
-- Expenses recorded before statuses: paid ones were paid on their date (how is unknown); unpaid ones are due 14 days after it.
UPDATE "expenses" SET "paid_on" = "spent_on" WHERE "paid" = true AND "paid_on" IS NULL;--> statement-breakpoint
UPDATE "expenses" SET "due_on" = "spent_on" + 14 WHERE "paid" = false AND "due_on" IS NULL;--> statement-breakpoint
-- Two-step sign-in only for the people who can see IBANs, Admins and Finance (Royi, 7 Dec 2026). Brokers and the warehouse are never asked for a code.
UPDATE "roles" SET "two_step_required" = ("base_role" IN ('system_admin', 'admin', 'finance'));
