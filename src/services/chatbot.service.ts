import crypto from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { db, pool } from "../db/index";
import { payments, profiles, subscriptions, supportReports, users } from "../db/schema";
import { SupportTicketService } from "./support-ticket.service";

export class ChatbotUnavailableError extends Error {
  public readonly statusCode = 503;
  public readonly code = "CHATBOT_UNAVAILABLE";

  constructor(
    message = "Customer support assistant is temporarily unavailable. Please try again shortly.",
  ) {
    super(message);
    this.name = "ChatbotUnavailableError";
  }
}

export function getChatbotServiceUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (env.CHATBOT_SERVICE_URL?.trim() || "http://127.0.0.1:8001").replace(
    /\/+$/,
    "",
  );
}

/**
 * Derive a deterministic, user-scoped session ID from the verified JWT userId.
 * Never accept or trust client-supplied session_id or userId values.
 */
export function deriveSupportSessionId(userId: string): string {
  const hash = crypto.createHash("sha256").update(userId).digest("hex");
  return `support_u_${hash}`;
}

export function normalizePhoneForMatch(raw: string): string | null {
  const cleaned = (raw || "").replace(/[\s()-]/g, "");
  if (!cleaned) return null;
  if (/^\+91\d{10}$/.test(cleaned)) return cleaned;
  if (/^91\d{10}$/.test(cleaned)) return `+${cleaned}`;
  if (/^\d{10}$/.test(cleaned)) return `+91${cleaned}`;
  if (/^\+\d{7,15}$/.test(cleaned)) return cleaned;
  return null;
}

export function maskPhoneNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4) return "****";
  return `******${digits.slice(-4)}`;
}

export class ChatbotService {
  static async verifyRegisteredPhone(
    userId: string,
    candidatePhone: string,
  ): Promise<{ matches: boolean }> {
    const normCandidate = normalizePhoneForMatch(candidatePhone);
    if (!normCandidate) {
      return { matches: false };
    }
    const [user] = await db
      .select({ phone: users.phone })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const normStored = user?.phone ? normalizePhoneForMatch(user.phone) : null;
    return {
      matches: Boolean(normStored && normStored === normCandidate),
    };
  }
  static async getAuthenticatedUserContext(userId: string): Promise<Record<string, unknown>> {
    try {
      const [user] = await db
        .select({
          phone: users.phone,
          status: users.status,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      const [profile] = await db
        .select({
          name: profiles.name,
          gender: profiles.gender,
        })
        .from(profiles)
        .where(eq(profiles.userId, userId))
        .limit(1);

      const [subscription] = await db
        .select({
          status: subscriptions.status,
          provider: subscriptions.provider,
          expiresAt: subscriptions.expiresAt,
        })
        .from(subscriptions)
        .where(eq(subscriptions.userId, userId))
        .orderBy(desc(subscriptions.createdAt))
        .limit(1);

      const recentPayments = await db
        .select({
          amount: payments.amount,
          currency: payments.currency,
          status: payments.status,
          provider: payments.provider,
          createdAt: payments.createdAt,
        })
        .from(payments)
        .where(eq(payments.userId, userId))
        .orderBy(desc(payments.createdAt))
        .limit(3);

      let tickets: Array<{ ticketId: string; category: string; subject: string; status: string }> = [];
      try {
        const { rows } = await pool.query(
          `SELECT COALESCE(public_ticket_id, 'TKT-PENDING') AS "ticketId", category, subject, status
           FROM support_reports
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 5`,
          [userId],
        );
        tickets = rows;
      } catch {
        // support_reports table may not be initialized yet
      }

      const normPhone = user?.phone ? normalizePhoneForMatch(user.phone) : null;
      const registeredPhoneHash = normPhone
        ? crypto.createHash("sha256").update(normPhone).digest("hex")
        : null;

      return {
        authenticated: true,
        accountStatus: user?.status ?? null,
        registeredPhone: maskPhoneNumber(user?.phone),
        registeredPhoneHash,
        profile: profile ?? null,
        subscription: subscription ?? null,
        recentPayments,
        supportTickets: tickets,
      };
    } catch {
      return { authenticated: true };
    }
  }

  static async sendMessage(
    userId: string,
    message: string,
    fetchImpl: typeof fetch = fetch,
  ): Promise<{ reply: string; sessionId: string }> {
    const baseUrl = getChatbotServiceUrl();
    const sessionId = deriveSupportSessionId(userId);
    const correlationId = crypto.randomUUID().slice(0, 8);
    const startedAt = Date.now();
    const accountContext =
      fetchImpl === fetch ? await ChatbotService.getAuthenticatedUserContext(userId) : undefined;

    try {
      const response = await fetchImpl(`${baseUrl}/api/v1/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Correlation-Id": correlationId },
        body: JSON.stringify({
          message,
          session_id: sessionId,
          ...(accountContext ? { account_context: accountContext } : {}),
        }),
        signal: AbortSignal.timeout(25000),
      });

      if (!response.ok) {
        console.warn(
          JSON.stringify({
            correlationId,
            service: "ChatbotService",
            operation: "sendMessage",
            errorCategory: "FLASK_HTTP_ERROR",
            status: response.status,
            durationMs: Date.now() - startedAt,
          }),
        );
        throw new ChatbotUnavailableError();
      }

      const data = (await response.json()) as {
        reply?: string;
        response?: string;
        answer?: string;
      };

      const reply = data.reply ?? data.response ?? data.answer;
      if (typeof reply !== "string" || !reply.trim()) {
        console.warn(
          JSON.stringify({
            correlationId,
            service: "ChatbotService",
            operation: "sendMessage",
            errorCategory: "MALFORMED_RESPONSE",
            status: response.status,
            durationMs: Date.now() - startedAt,
          }),
        );
        throw new ChatbotUnavailableError();
      }

      // Persist chatbot-created ticket into Neon support_reports for the verified userId
      const tktMatch = reply.match(/\b(TKT-\d{4}-\d+)\b/i);
      if (fetchImpl === fetch && tktMatch) {
        const catMatch = reply.match(/Category:\s*([^\n\r]+)/i);
        const issueMatch = reply.match(/Issue:\s*([^\n\r]+)/i);
        const category = (catMatch?.[1] || "general").trim().slice(0, 50);
        const subject = (issueMatch?.[1] || message).trim().slice(0, 150);
        await SupportTicketService.createOrContinueTicket(userId, {
          category,
          subject: subject.length >= 3 ? subject : "Support Request",
          description: message.trim().slice(0, 2000),
          publicTicketId: tktMatch[1].toUpperCase(),
        }).catch(() => {});
      }

      return { reply, sessionId };
    } catch (err) {
      if (err instanceof ChatbotUnavailableError) {
        throw err;
      }
      console.error(
        JSON.stringify({
          correlationId,
          service: "ChatbotService",
          operation: "sendMessage",
          errorCategory: err instanceof Error && err.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR",
          durationMs: Date.now() - startedAt,
        }),
      );
      throw new ChatbotUnavailableError();
    }
  }

  static async getHistory(
    userId: string,
    fetchImpl: typeof fetch = fetch,
  ): Promise<{ sessionId: string; history: unknown[]; accountVerified: boolean }> {
    const baseUrl = getChatbotServiceUrl();
    const sessionId = deriveSupportSessionId(userId);

    try {
      const response = await fetchImpl(
        `${baseUrl}/history?session_id=${encodeURIComponent(sessionId)}`,
        {
          method: "GET",
          signal: AbortSignal.timeout(10000),
        },
      );

      if (!response.ok) {
        throw new ChatbotUnavailableError();
      }

      const data = (await response.json()) as {
        history?: unknown[];
        account_verified?: boolean;
      };

      return {
        sessionId,
        history: Array.isArray(data.history) ? data.history : [],
        accountVerified: Boolean(data.account_verified),
      };
    } catch (err) {
      if (err instanceof ChatbotUnavailableError) {
        throw err;
      }
      throw new ChatbotUnavailableError();
    }
  }

  static async endSession(
    userId: string,
    fetchImpl: typeof fetch = fetch,
  ): Promise<{ status: string; sessionId: string }> {
    const baseUrl = getChatbotServiceUrl();
    const sessionId = deriveSupportSessionId(userId);

    try {
      const response = await fetchImpl(`${baseUrl}/end-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        throw new ChatbotUnavailableError();
      }

      return { status: "closed", sessionId };
    } catch (err) {
      if (err instanceof ChatbotUnavailableError) {
        throw err;
      }
      throw new ChatbotUnavailableError();
    }
  }
}
