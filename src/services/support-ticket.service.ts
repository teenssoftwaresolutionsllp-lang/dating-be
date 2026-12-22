import { and, desc, eq, inArray } from "drizzle-orm";
import { db, pool } from "../db/index";
import { supportReports } from "../db/schema";

export type TicketStatus = "open" | "in_progress" | "resolved" | "closed";

const VALID_TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  open: ["in_progress", "resolved", "closed"],
  in_progress: ["resolved", "closed"],
  resolved: ["closed", "in_progress"],
  closed: ["in_progress"],
};

let ticketColumnsReadyPromise: Promise<void> | null = null;

export async function ensureSupportTicketColumns(): Promise<void> {
  if (!ticketColumnsReadyPromise) {
    ticketColumnsReadyPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS support_reports (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          category varchar(50) NOT NULL,
          subject varchar(150) NOT NULL,
          description text NOT NULL,
          status varchar(20) NOT NULL DEFAULT 'open',
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        ALTER TABLE support_reports ADD COLUMN IF NOT EXISTS resolution_notes text;
        ALTER TABLE support_reports ADD COLUMN IF NOT EXISTS closed_at timestamptz;
        ALTER TABLE support_reports ADD COLUMN IF NOT EXISTS public_ticket_id varchar(32);
        CREATE UNIQUE INDEX IF NOT EXISTS support_reports_public_ticket_id_idx ON support_reports(public_ticket_id) WHERE public_ticket_id IS NOT NULL;
        CREATE SEQUENCE IF NOT EXISTS support_reports_ticket_seq START 1;
        UPDATE support_reports
        SET public_ticket_id = 'TKT-' || EXTRACT(YEAR FROM created_at)::int || '-' || LPAD(nextval('support_reports_ticket_seq')::text, 5, '0')
        WHERE public_ticket_id IS NULL;
      `)
      .then(() => undefined)
      .catch((err) => {
        ticketColumnsReadyPromise = null;
        throw err;
      });
  }
  return ticketColumnsReadyPromise;
}

export class SupportTicketService {
  static async listUserTickets(userId: string) {
    await ensureSupportTicketColumns();
    const { rows } = await pool.query(
      `SELECT id, public_ticket_id AS "publicTicketId", category, subject, description, status,
              resolution_notes AS "resolutionNotes",
              created_at AS "createdAt", updated_at AS "updatedAt", closed_at AS "closedAt"
       FROM support_reports
       WHERE user_id = $1
       ORDER BY updated_at DESC`,
      [userId],
    );

    const active = rows.filter(
      (r) => r.status === "open" || r.status === "in_progress",
    );
    const history = rows.filter(
      (r) => r.status === "resolved" || r.status === "closed",
    );

    return { active, history };
  }

  static async createOrContinueTicket(
    userId: string,
    input: { category: string; subject: string; description: string; publicTicketId?: string },
  ) {
    await ensureSupportTicketColumns();
    const cleanSubject = input.subject.trim();
    const cleanDesc = input.description.trim();
    const cleanCat = input.category.trim() || "other";

    // Prevent duplicate active tickets for the same ongoing issue
    const existingActive = await db
      .select()
      .from(supportReports)
      .where(
        and(
          eq(supportReports.userId, userId),
          inArray(supportReports.status, ["open", "in_progress"]),
        ),
      )
      .orderBy(desc(supportReports.updatedAt));

    const match = existingActive.find(
      (t) =>
        t.subject.toLowerCase() === cleanSubject.toLowerCase() ||
        (cleanCat !== "other" && t.category.toLowerCase() === cleanCat.toLowerCase()),
    );

    if (match) {
      const updatedDesc = `${match.description}\n\n[Follow-up]: ${cleanDesc}`.slice(0, 4000);
      const [updated] = await db
        .update(supportReports)
        .set({
          description: updatedDesc,
          status: "in_progress",
          updatedAt: new Date(),
        })
        .where(and(eq(supportReports.id, match.id), eq(supportReports.userId, userId)))
        .returning();
      return { ticket: updated, continued: true };
    }

    const [created] = await db
      .insert(supportReports)
      .values({
        userId,
        category: cleanCat,
        subject: cleanSubject,
        description: cleanDesc,
        status: "open",
      })
      .returning();

    const year = new Date().getFullYear();
    const { rows: seqRows } = await pool.query(
      `SELECT nextval('support_reports_ticket_seq')::int AS seq`,
    );
    const seq = Number(seqRows[0]?.seq ?? 1);
    const publicId =
      input.publicTicketId?.trim() ||
      `TKT-${year}-${String(seq).padStart(5, "0")}`;

    await pool.query(
      `UPDATE support_reports SET public_ticket_id = $1 WHERE id = $2 AND public_ticket_id IS NULL`,
      [publicId, created.id],
    );

    return { ticket: { ...created, publicTicketId: publicId }, continued: false };
  }

  static async transitionTicket(
    userId: string,
    ticketId: string,
    nextStatus: TicketStatus,
    resolutionNotes?: string,
  ) {
    await ensureSupportTicketColumns();
    const [existing] = await db
      .select()
      .from(supportReports)
      .where(and(eq(supportReports.id, ticketId), eq(supportReports.userId, userId)))
      .limit(1);

    if (!existing) {
      const err = new Error("Support ticket not found") as Error & {
        statusCode?: number;
        code?: string;
      };
      err.statusCode = 404;
      err.code = "TICKET_NOT_FOUND";
      throw err;
    }

    const currentStatus = existing.status as TicketStatus;
    const allowed = VALID_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(nextStatus)) {
      const err = new Error(
        `Invalid status transition from '${currentStatus}' to '${nextStatus}'`,
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 400;
      err.code = "INVALID_STATUS_TRANSITION";
      throw err;
    }

    const now = new Date();
    const closedAt =
      nextStatus === "resolved" || nextStatus === "closed" ? now : null;

    const { rows } = await pool.query(
      `UPDATE support_reports
       SET status = $1,
           resolution_notes = COALESCE($2, resolution_notes),
           closed_at = $3,
           updated_at = $4
       WHERE id = $5 AND user_id = $6
       RETURNING id, category, subject, description, status,
                 resolution_notes AS "resolutionNotes",
                 created_at AS "createdAt", updated_at AS "updatedAt", closed_at AS "closedAt"`,
      [nextStatus, resolutionNotes ?? null, closedAt, now, ticketId, userId],
    );

    return rows[0];
  }
}
