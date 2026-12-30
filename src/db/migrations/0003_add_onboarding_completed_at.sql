ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "onboarding_completed_at" timestamp with time zone;

UPDATE "users"
SET "onboarding_completed_at" = "updated_at"
WHERE "onboarding_completed_at" IS NULL
  AND EXISTS (
    SELECT 1
    FROM "profiles" p
    WHERE p."user_id" = "users"."id"
      AND p."name" IS NOT NULL
      AND p."gender" IS NOT NULL
      AND p."date_of_birth" IS NOT NULL
      AND p."height_cm" IS NOT NULL
      AND p."location_id" IS NOT NULL
      AND p."relationship_status" IS NOT NULL
  )
  AND EXISTS (SELECT 1 FROM "education" e WHERE e."user_id" = "users"."id")
  AND EXISTS (
    SELECT 1
    FROM "kyc_verifications" k
    WHERE k."user_id" = "users"."id"
      AND k."status" = 'verified'
  )
  AND EXISTS (
    SELECT 1
    FROM "profile_photos" pp
    WHERE pp."user_id" = "users"."id"
      AND pp."deleted_at" IS NULL
  )
  AND EXISTS (
    SELECT 1
    FROM "profile_languages" pl
    JOIN "profiles" p ON p."id" = pl."profile_id"
    WHERE p."user_id" = "users"."id"
      AND cardinality(pl."language_ids") > 0
  )
  AND EXISTS (
    SELECT 1
    FROM "profile_interests" pi
    JOIN "profiles" p ON p."id" = pi."profile_id"
    WHERE p."user_id" = "users"."id"
      AND cardinality(pi."interest_ids") > 0
  )
  AND EXISTS (
    SELECT 1
    FROM "dating_preferences" dp
    WHERE dp."user_id" = "users"."id"
  );

CREATE INDEX IF NOT EXISTS "users_onboarding_completed_at_idx"
  ON "users" ("onboarding_completed_at");
