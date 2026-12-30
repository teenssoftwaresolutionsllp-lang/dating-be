import { and, count, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { OTP_CONFIG } from "../config/constants";
import { db } from "../db/index";
import {
  otpVerifications,
  type NewOtpVerification,
  type OtpVerification,
  userDevices,
  userSessions,
  type NewUserSession,
  type UserSession,
  users,
  type NewUser,
  type User,
} from "../db/schema/index";

class AuthRepository {
  async findLatestActiveOtp(
    phone: string,
    purpose: string,
  ): Promise<OtpVerification | undefined> {
    const [otp] = await db
      .select()
      .from(otpVerifications)
      .where(
        and(
          eq(otpVerifications.identifier, phone),
          eq(otpVerifications.purpose, purpose),
          isNull(otpVerifications.verifiedAt),
        ),
      )
      .orderBy(desc(otpVerifications.createdAt))
      .limit(1);

    return otp;
  }

  async createOtp(values: NewOtpVerification): Promise<void> {
    await db.insert(otpVerifications).values(values);
  }

  async getOtpUsageStats(
    identifier: string,
    purpose: string,
    now: Date,
  ): Promise<{
    latestCreatedAt: Date | null;
    hourlyCount: number;
    dailyCount: number;
    oldestHourlyCreatedAt: Date | null;
    oldestDailyCreatedAt: Date | null;
  }> {
    const shortWindowAgo = new Date(
      now.getTime() - OTP_CONFIG.PHONE_WINDOW_MINUTES * 60 * 1000,
    );
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [[latestOtp], [hourlyRow], [dailyRow]] = await Promise.all([
      db
        .select({ createdAt: otpVerifications.createdAt })
        .from(otpVerifications)
        .where(
          and(
            eq(otpVerifications.identifier, identifier),
            eq(otpVerifications.purpose, purpose),
            isNull(otpVerifications.verifiedAt),
          ),
        )
        .orderBy(desc(otpVerifications.createdAt))
        .limit(1),
      db
        .select({
          total: count(),
          oldestCreatedAt: sql<Date | null>`MIN(${otpVerifications.createdAt})`,
        })
        .from(otpVerifications)
        .where(
          and(
            eq(otpVerifications.identifier, identifier),
            eq(otpVerifications.purpose, purpose),
            gte(otpVerifications.createdAt, shortWindowAgo),
          ),
        ),
      db
        .select({
          total: count(),
          oldestCreatedAt: sql<Date | null>`MIN(${otpVerifications.createdAt})`,
        })
        .from(otpVerifications)
        .where(
          and(
            eq(otpVerifications.identifier, identifier),
            eq(otpVerifications.purpose, purpose),
            gte(otpVerifications.createdAt, oneDayAgo),
          ),
        ),
    ]);

    return {
      latestCreatedAt: latestOtp?.createdAt ?? null,
      hourlyCount: Number(hourlyRow?.total ?? 0),
      dailyCount: Number(dailyRow?.total ?? 0),
      oldestHourlyCreatedAt: hourlyRow?.oldestCreatedAt ?? null,
      oldestDailyCreatedAt: dailyRow?.oldestCreatedAt ?? null,
    };
  }

  async incrementOtpAttempts(
    otpId: string,
    maxAttempts: number,
    updatedAt: Date,
  ): Promise<{ attempts: number } | undefined> {
    const [otp] = await db
      .update(otpVerifications)
      .set({ attempts: sql`${otpVerifications.attempts} + 1` })
      .where(
        and(
          eq(otpVerifications.id, otpId),
          lt(otpVerifications.attempts, maxAttempts),
        ),
      )
      .returning({ attempts: otpVerifications.attempts });

    return otp;
  }

  async markOtpVerified(otpId: string, updatedAt: Date): Promise<void> {
    await db
      .update(otpVerifications)
      .set({ verifiedAt: updatedAt })
      .where(eq(otpVerifications.id, otpId));
  }

  async associateOtpWithUser(otpId: string, userId: string): Promise<void> {
    await db
      .update(otpVerifications)
      .set({ userId })
      .where(eq(otpVerifications.id, otpId));
  }

  async findUserByPhone(phone: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.phone, phone));

    return user;
  }

  async findUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email));

    return user;
  }

  async createUser(values: NewUser): Promise<User> {
    const [user] = await db.insert(users).values(values).returning();
    return user;
  }

  async markUserPhoneVerified(userId: string, updatedAt: Date): Promise<User> {
    const [user] = await db
      .update(users)
      .set({ phoneVerified: true, updatedAt })
      .where(eq(users.id, userId))
      .returning();

    return user;
  }

  async markUserLogin(userId: string, updatedAt: Date): Promise<User> {
    const [user] = await db
      .update(users)
      .set({ lastLoginAt: updatedAt, lastActiveAt: updatedAt, updatedAt })
      .where(eq(users.id, userId))
      .returning();

    return user;
  }

  async findUserById(userId: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, userId));

    return user;
  }

  async updateUserLanguage(userId: string, language: string): Promise<User | undefined> {
    const [user] = await db
      .update(users)
      .set({ preferredLanguage: language, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();

    return user;
  }

  async createSession(values: NewUserSession): Promise<void> {
    await db.insert(userSessions).values(values);
  }

  async findActiveSessionByRefreshTokenHash(
    refreshTokenHash: string,
  ): Promise<UserSession | undefined> {
    const [session] = await db
      .select()
      .from(userSessions)
      .where(
        and(
          eq(userSessions.refreshTokenHash, refreshTokenHash),
          isNull(userSessions.revokedAt),
        ),
      );

    return session;
  }

  async findActiveSessionById(
    sessionId: string,
  ): Promise<UserSession | undefined> {
    const [session] = await db
      .select()
      .from(userSessions)
      .where(
        and(eq(userSessions.id, sessionId), isNull(userSessions.revokedAt)),
      );

    return session;
  }

  async updateSession(
    sessionId: string,
    values: Partial<NewUserSession>,
  ): Promise<void> {
    await db
      .update(userSessions)
      .set(values)
      .where(eq(userSessions.id, sessionId));
  }

  async rotateSessionRefreshToken(
    sessionId: string,
    oldRefreshTokenHash: string,
    values: Partial<NewUserSession>,
  ): Promise<boolean> {
    const rotated = await db
      .update(userSessions)
      .set(values)
      .where(
        and(
          eq(userSessions.id, sessionId),
          eq(userSessions.refreshTokenHash, oldRefreshTokenHash),
          isNull(userSessions.revokedAt),
        ),
      )
      .returning({ id: userSessions.id });

    return rotated.length === 1;
  }

  async findSessionByRefreshTokenHash(
    refreshTokenHash: string,
  ): Promise<UserSession | undefined> {
    const [session] = await db
      .select()
      .from(userSessions)
      .where(eq(userSessions.refreshTokenHash, refreshTokenHash));

    return session;
  }

  async revokeSessionByRefreshTokenHash(
    refreshTokenHash: string,
  ): Promise<void> {
    await db
      .update(userSessions)
      .set({ revokedAt: new Date() })
      .where(eq(userSessions.refreshTokenHash, refreshTokenHash));
  }

  async revokeDeviceTokens({
    userId,
    pushToken,
  }: {
    userId?: string;
    pushToken?: string;
  }): Promise<void> {
    const now = new Date();
    const cleanToken = pushToken?.trim();

    if (cleanToken) {
      await db
        .update(userDevices)
        .set({ revokedAt: now })
        .where(
          userId
            ? and(
              eq(userDevices.deviceToken, cleanToken),
              eq(userDevices.userId, userId),
              isNull(userDevices.revokedAt),
            )
            : and(
              eq(userDevices.deviceToken, cleanToken),
              isNull(userDevices.revokedAt),
            ),
        );
      return;
    }

    if (userId) {
      await db
        .update(userDevices)
        .set({ revokedAt: now })
        .where(
          and(eq(userDevices.userId, userId), isNull(userDevices.revokedAt)),
        );
    }
  }

  async revokeAllSessions(userId: string): Promise<void> {
    await db
      .update(userSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt)),
      );
  }
}

export default new AuthRepository();
