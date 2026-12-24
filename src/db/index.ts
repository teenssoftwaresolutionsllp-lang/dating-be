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
  } catch (error) {
    console.warn("Could not verify users_preferred_language_check constraint:", error);
  }
}

export type DbClient = typeof db;
export * from "./schema";
export * from "./relations";