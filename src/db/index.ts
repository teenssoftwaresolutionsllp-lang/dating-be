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

    await pool.query(`
      CREATE TABLE IF NOT EXISTS notification_settings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        new_matches boolean NOT NULL DEFAULT true,
        new_messages boolean NOT NULL DEFAULT true,
        new_likes boolean NOT NULL DEFAULT true,
        profile_views boolean NOT NULL DEFAULT true,
        reminders boolean NOT NULL DEFAULT true,
        marketing boolean NOT NULL DEFAULT true,
        push_enabled boolean NOT NULL DEFAULT true,
        email_enabled boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE notification_settings
        ADD COLUMN IF NOT EXISTS profile_views boolean NOT NULL DEFAULT true;
      ALTER TABLE notification_settings
        ADD COLUMN IF NOT EXISTS reminders boolean NOT NULL DEFAULT true;
      CREATE UNIQUE INDEX IF NOT EXISTS notif_settings_user_id_unique_idx
        ON notification_settings(user_id);
    `);
  } catch (error) {
    console.warn("Could not verify users_preferred_language_check or notification_settings schema:", error);
  }
}

export type DbClient = typeof db;
export * from "./schema";
export * from "./relations";