import type { NextFunction, Request, RequestHandler, Response } from "express";
import { OTP_CONFIG } from "../config/constants";
import ApiResponse from "../utils/response";

export interface RateLimiterOptions {
  keyPrefix: string;
  windowSeconds: number;
  maxRequests: number;
  message?: string;
  now?: () => number;
}

interface BucketEntry {
  count: number;
  resetAtMs: number;
}

/**
 * Create an in-memory fixed-window IP rate limiter middleware.
 */
export function createRateLimiter({
  keyPrefix,
  windowSeconds,
  maxRequests,
  message = "Too many requests. Please try again later.",
  now = () => Date.now(),
}: RateLimiterOptions): RequestHandler {
  const buckets = new Map<string, BucketEntry>();
  const windowMs = Math.max(1, windowSeconds) * 1000;

  const cleanupTimer = setInterval(() => {
    const currentMs = now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAtMs <= currentMs) {
        buckets.delete(key);
      }
    }
  }, Math.min(windowMs, 5 * 60 * 1000));
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
    const key = `${keyPrefix}:${clientIp}`;
    const currentMs = now();

    const existing = buckets.get(key);
    if (!existing || existing.resetAtMs <= currentMs) {
      buckets.set(key, { count: 1, resetAtMs: currentMs + windowMs });
      return next();
    }

    if (existing.count >= maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((existing.resetAtMs - currentMs) / 1000),
      );
      res.setHeader("Retry-After", String(retryAfterSeconds));
      return ApiResponse.error(res, {
        statusCode: 429,
        message,
        code: "RATE_LIMIT_EXCEEDED",
        errors: { retryAfterSeconds },
      });
    }

    existing.count += 1;
    return next();
  };
}

export const otpSendIpLimiter = createRateLimiter({
  keyPrefix: "otp-send",
  windowSeconds: OTP_CONFIG.IP_SEND_WINDOW_SECONDS,
  maxRequests: OTP_CONFIG.IP_SEND_MAX_REQUESTS,
  message:
    "Too many OTP requests from this IP address. Please wait before trying again.",
});

export const otpVerifyIpLimiter = createRateLimiter({
  keyPrefix: "otp-verify",
  windowSeconds: OTP_CONFIG.IP_VERIFY_WINDOW_SECONDS,
  maxRequests: OTP_CONFIG.IP_VERIFY_MAX_REQUESTS,
  message:
    "Too many OTP verification attempts from this IP address. Please wait before trying again.",
});
