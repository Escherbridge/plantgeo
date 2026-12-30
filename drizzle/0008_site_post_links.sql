-- Additive links for Site-as-a-Post: attach AI conversations and site plans to a site feature,
-- plus an optional rich JSONB dossier on site_plans.

ALTER TABLE "public"."ai_conversations"
  ADD COLUMN IF NOT EXISTS "site_feature_id" uuid REFERENCES "geo"."features"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_conversations_site_feature_idx"
  ON "public"."ai_conversations" ("site_feature_id");
--> statement-breakpoint
ALTER TABLE "public"."site_plans"
  ADD COLUMN IF NOT EXISTS "site_feature_id" uuid REFERENCES "geo"."features"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "public"."site_plans"
  ADD COLUMN IF NOT EXISTS "dossier" jsonb;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "site_plans_site_feature_idx"
  ON "public"."site_plans" ("site_feature_id");
