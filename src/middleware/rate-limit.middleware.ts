import type { NextFunction, Request, RequestHandler, Response } from "express";
import { OTP_CONFIG } from "../config/constants";
import ApiResponse from "../utils/response";

export interface RateLimiterOptions {
  keyPrefix: string;
  windowSeconds: number;
  maxRequests: number;
  message?: string;
  now?: () => number;
  keyGenerator?: (req: Request) => string;
}

interface BucketEntry {
  count: number;
  resetAtMs: number;
}

export function getClientIpKey(req: Request): string {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

export function getDeviceRateLimitKey(req: Request): string {
  const rawHeader = req.headers?.["x-device-id"];
  const rawValue = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const cleaned =
    typeof rawValue === "string"
      ? rawValue.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 128)
      : "";

  if (cleaned.length >= 8) {
    return `device:${cleaned}`;
  }
  return `ip-fallback:${getClientIpKey(req)}`;
}

export function formatWaitDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(1, Math.ceil(totalSeconds));
  if (safeSeconds < 60) {
    return `${safeSeconds} ${safeSeconds === 1 ? "second" : "seconds"}`;
  }
  if (safeSeconds < 3600) {
    const mins = Math.ceil(safeSeconds / 60);
    return `${mins} ${mins === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.ceil(safeSeconds / 3600);
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/**
 * Create an in-memory fixed-window rate limiter middleware (keyed by IP or Device ID).
 */
export function createRateLimiter({
  keyPrefix,
  windowSeconds,
  maxRequests,
  message = "Too many requests. Please wait {wait} before trying again.",
  now = () => Date.now(),
  keyGenerator = getClientIpKey,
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
    const identifier = keyGenerator(req);
    const key = `${keyPrefix}:${identifier}`;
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
      const waitLabel = formatWaitDuration(retryAfterSeconds);
      const formattedMessage = message.includes("{wait}")
        ? message.replace(/\{wait\}/g, waitLabel)
        : message;
      res.setHeader("Retry-After", String(retryAfterSeconds));
      return ApiResponse.error(res, {
        statusCode: 429,
        message: formattedMessage,
        code: "RATE_LIMIT_EXCEEDED",
        errors: {
          retryAfterSeconds,
          remainingSeconds: retryAfterSeconds,
        },
      });
    }

    existing.count += 1;
    return next();
  };
}

export const otpSendDeviceLimiter = createRateLimiter({
  keyPrefix: "otp-send-device",
  windowSeconds: OTP_CONFIG.DEVICE_SEND_WINDOW_SECONDS,
  maxRequests: OTP_CONFIG.DEVICE_SEND_MAX_REQUESTS,
  keyGenerator: getDeviceRateLimitKey,
  message:
    "Too many OTP requests from this device. Please wait {wait} to get a new OTP.",
});

export const otpVerifyDeviceLimiter = createRateLimiter({
  keyPrefix: "otp-verify-device",
  windowSeconds: OTP_CONFIG.DEVICE_VERIFY_WINDOW_SECONDS,
  maxRequests: OTP_CONFIG.DEVICE_VERIFY_MAX_REQUESTS,
  keyGenerator: getDeviceRateLimitKey,
  message:
    "Too many OTP verification attempts from this device. Please wait {wait} before trying again.",
});

export const otpSendIpLimiter = createRateLimiter({
  keyPrefix: "otp-send",
  windowSeconds: OTP_CONFIG.IP_SEND_WINDOW_SECONDS,
  maxRequests: OTP_CONFIG.IP_SEND_MAX_REQUESTS,
  message:
    "Too many OTP requests from this network. Please wait {wait} to get a new OTP.",
});

export const otpVerifyIpLimiter = createRateLimiter({
  keyPrefix: "otp-verify",
  windowSeconds: OTP_CONFIG.IP_VERIFY_WINDOW_SECONDS,
  maxRequests: OTP_CONFIG.IP_VERIFY_MAX_REQUESTS,
  message:
    "Too many OTP verification attempts from this network. Please wait {wait} before trying again.",
});
