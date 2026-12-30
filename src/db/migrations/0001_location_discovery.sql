CREATE EXTENSION IF NOT EXISTS postgis;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"accuracy_meters" double precision,
	"sharing_enabled" boolean DEFAULT false NOT NULL,
	"location" geography(Point, 4326),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_locations_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "user_locations"
	ADD CONSTRAINT "user_locations_user_id_users_id_fk"
	FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_locations_user_id_unique_idx"
ON "user_locations" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_locations_sharing_updated_idx"
ON "user_locations" ("sharing_enabled", "updated_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_locations_geography_gist_idx"
ON "user_locations" USING GIST ("location");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "profile_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"viewer_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"viewed_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"viewed_at" timestamptz DEFAULT now() NOT NULL,
	"seen_at" timestamptz,
	CONSTRAINT "profile_views_prevent_self_view_check"
		CHECK ("viewer_id" <> "viewed_user_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "profile_views_viewer_viewed_unique_idx"
ON "profile_views" ("viewer_id", "viewed_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "profile_views_owner_viewed_at_idx"
ON "profile_views" ("viewed_user_id", "viewed_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "profile_views_owner_seen_at_idx"
ON "profile_views" ("viewed_user_id", "seen_at");
