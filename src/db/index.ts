import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import * as relations from "./relations";

const { Pool } = pg;

const isCloudDb =
  process.env.DATABASE_URL?.includes("neon.tech") ||
  process.env.DATABASE_URL?.includes("render.com") ||
  process.env.NODE_ENV === "production";

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isCloudDb ? { rejectUnauthorized: false } : undefined,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
});

pool.on("error", (error) => {
  console.error("[DatabasePool] Idle client connection error:", error.message);
});

export const db = drizzle(pool, {
  schema: { ...schema, ...relations },
});

export async function ensureDatabaseSchema(): Promise<void> {
  try {
    await pool.query(`CREATE EXTENSION IF NOT EXISTS postgis`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "profile_views" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "viewer_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "viewed_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "viewed_at" timestamptz DEFAULT now() NOT NULL,
        "seen_at" timestamptz,
        CONSTRAINT "profile_views_prevent_self_view_check"
          CHECK ("viewer_id" <> "viewed_user_id")
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "profile_views_viewer_viewed_unique_idx"
        ON "profile_views" ("viewer_id", "viewed_user_id");
      CREATE INDEX IF NOT EXISTS "profile_views_owner_viewed_at_idx"
        ON "profile_views" ("viewed_user_id", "viewed_at");
      CREATE INDEX IF NOT EXISTS "profile_views_owner_seen_at_idx"
        ON "profile_views" ("viewed_user_id", "seen_at");
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "user_locations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "latitude" double precision NOT NULL,
        "longitude" double precision NOT NULL,
        "accuracy_meters" double precision,
        "sharing_enabled" boolean DEFAULT false NOT NULL,
        "location" geography(Point, 4326),
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "user_locations_user_id_unique" UNIQUE("user_id")
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "user_locations_user_id_unique_idx"
        ON "user_locations" ("user_id");
      CREATE INDEX IF NOT EXISTS "user_locations_sharing_updated_idx"
        ON "user_locations" ("sharing_enabled", "updated_at");
      CREATE INDEX IF NOT EXISTS "user_locations_geography_gist_idx"
        ON "user_locations" USING GIST ("location");
    `);
    await pool.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'users_preferred_language_check'
        ) THEN
          ALTER TABLE "users" DROP CONSTRAINT "users_preferred_language_check";
        END IF;
        ALTER TABLE "users" ADD CONSTRAINT "users_preferred_language_check" CHECK ("preferred_language" IN ('en', 'te', 'hi'));
      END $$;
    `);
    console.log("Database schema: verified users_preferred_language_check allows ('en', 'te', 'hi').");
  } catch (error) {
    console.warn("Could not verify users_preferred_language_check constraint:", error);
  }
}
export type DbClient = typeof db;
export * from "./schema";
export * from "./relations";