ALTER TABLE "open_campaigns" ADD COLUMN "kind" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "open_campaigns" ADD COLUMN "keywords" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "open_campaigns" ADD COLUMN "entries_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "open_campaigns" ADD COLUMN "results_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "open_campaigns" ADD COLUMN "results_hash" text;--> statement-breakpoint
ALTER TABLE "open_campaigns" ADD COLUMN "duels" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "open_claims" ADD COLUMN "proof_text" text;--> statement-breakpoint
ALTER TABLE "open_claims" ADD COLUMN "judgement" jsonb;--> statement-breakpoint
ALTER TABLE "open_claims" ADD COLUMN "judged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "open_claims" ADD COLUMN "rank" integer;