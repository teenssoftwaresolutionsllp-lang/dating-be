import type { Request, Response, NextFunction } from "express";
import { verifyAccessToken } from "../utils/jwt";
import { db } from "../db/index";
import { users } from "../db/schema";
import { eq } from "drizzle-orm";
import ApiResponse from "../utils/response";
import type { TokenPayload, SafeUser } from "../types/index";

const toSafeUser = (user: {
  id: string;
  email: string | null;
  phone: string | null;
  role: string;
  status: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  authProvider: string;
  lastLoginAt: Date | null;
  lastActiveAt: Date | null;
  onboardingCompletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): SafeUser => ({
  id: user.id,
  userId: user.id,
  phone: user.phone,
  countryCode: "IN",
  preferredLanguage: "en",
  role: user.role,
  isVerified: user.emailVerified || user.phoneVerified,
  profileCompleted: user.onboardingCompletedAt !== null,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

/**
 * Authenticate JWT access tokens in every environment.
 */
export const authenticate = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.split(" ")[1];

      if (!token) {
        return ApiResponse.error(res, {
          statusCode: 401,
          message: "Malformed Bearer token",
          code: "UNAUTHORIZED",
        });
      }

      const decoded = verifyAccessToken(token) as TokenPayload;

      const [user] = await db
        .select({
          id: users.id,
          email: users.email,
          phone: users.phone,
          role: users.role,
          status: users.status,
          emailVerified: users.emailVerified,
          phoneVerified: users.phoneVerified,
          authProvider: users.authProvider,
          lastLoginAt: users.lastLoginAt,
          lastActiveAt: users.lastActiveAt,
          onboardingCompletedAt: users.onboardingCompletedAt,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .where(eq(users.id, decoded.id));

      if (!user) {
        return ApiResponse.error(res, {
          statusCode: 401,
          message: "User account not found or deleted",
          code: "USER_NOT_FOUND",
        });
      }

      if (user.status !== "active") {
        return ApiResponse.error(res, {
          statusCode: 403,
          message: "User account is suspended or deactivated",
          code: "ACCOUNT_INACTIVE",
        });
      }

      // Keep user online presence active (throttled to once per minute)
      if (
        !user.lastActiveAt ||
        Date.now() - new Date(user.lastActiveAt).getTime() > 60 * 1000
      ) {
        db.update(users)
          .set({ lastActiveAt: new Date() })
          .where(eq(users.id, user.id))
          .catch(() => {});
      }

      req.user = toSafeUser(user);
      return next();
    }

    return ApiResponse.error(res, {
      statusCode: 401,
      message: "Authorization token required",
      code: "UNAUTHORIZED",
    });
  } catch (error: unknown) {
    const err = error as { name?: string };
    if (err.name === "TokenExpiredError") {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Access token has expired. Please refresh your token.",
        code: "TOKEN_EXPIRED",
      });
    }

    return ApiResponse.error(res, {
      statusCode: 401,
      message: "Invalid or corrupt access token",
      code: "INVALID_TOKEN",
    });
  }
};

/**
 * Optional Authentication (Attaches req.user if valid token present)
 */
export const optionalAuth = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  try {
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.split(" ")[1];
      if (token) {
        const decoded = verifyAccessToken(token) as TokenPayload;

        const [user] = await db
          .select({
            id: users.id,
            email: users.email,
            phone: users.phone,
            role: users.role,
            status: users.status,
            emailVerified: users.emailVerified,
            phoneVerified: users.phoneVerified,
            authProvider: users.authProvider,
            lastLoginAt: users.lastLoginAt,
            lastActiveAt: users.lastActiveAt,
            onboardingCompletedAt: users.onboardingCompletedAt,
            createdAt: users.createdAt,
            updatedAt: users.updatedAt,
          })
          .from(users)
          .where(eq(users.id, decoded.id));

        if (user && user.status === "active") {
          req.user = toSafeUser(user);
        }
      }
    }
    return next();
  } catch {
    return next();
  }
};

/**
 * Admin authorization check
 */
export const requireAdmin = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  if (!req.user || req.user.role !== "admin") {
    return ApiResponse.error(res, {
      statusCode: 403,
      message: "Forbidden: Admin privileges required",
      code: "FORBIDDEN",
    });
  }
  return next();
};
