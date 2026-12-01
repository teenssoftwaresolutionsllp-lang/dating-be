import { OTP_CONFIG } from "../config/constants";

export type OtpQuotaCode =
  | "OTP_COOLDOWN_ACTIVE"
  | "OTP_HOURLY_LIMIT_EXCEEDED"
  | "OTP_DAILY_LIMIT_EXCEEDED";

export type OtpQuotaResult =
  | { allowed: true }
  | {
      allowed: false;
      code: OtpQuotaCode;
      message: string;
      remainingSeconds?: number;
    };

export interface OtpQuotaInput {
  now: Date;
  latestCreatedAt?: Date | null;
  hourlyCount: number;
  dailyCount: number;
  resendCooldownSeconds?: number;
  hourlyLimit?: number;
  dailyLimit?: number;
}

/**
 * Evaluate whether a phone number is allowed to request a new OTP based on
 * resend cooldown, hourly cap, and 24-hour cap.
 */
export function evaluateOtpQuota({
  now,
  latestCreatedAt,
  hourlyCount,
  dailyCount,
  resendCooldownSeconds = OTP_CONFIG.RESEND_COOLDOWN_SECONDS,
  hourlyLimit = OTP_CONFIG.HOURLY_LIMIT_PER_PHONE,
  dailyLimit = OTP_CONFIG.DAILY_LIMIT_PER_PHONE,
}: OtpQuotaInput): OtpQuotaResult {
  if (latestCreatedAt) {
    const cooldownUntilMs =
      new Date(latestCreatedAt).getTime() + resendCooldownSeconds * 1000;
    const remainingMs = cooldownUntilMs - now.getTime();
    if (remainingMs > 0) {
      const remainingSeconds = Math.ceil(remainingMs / 1000);
      return {
        allowed: false,
        code: "OTP_COOLDOWN_ACTIVE",
        remainingSeconds,
        message: `Please wait ${remainingSeconds} second(s) before requesting a new OTP.`,
      };
    }
  }

  if (hourlyCount >= hourlyLimit) {
    return {
      allowed: false,
      code: "OTP_HOURLY_LIMIT_EXCEEDED",
      message:
        "Too many OTP requests for this phone number. Please try again in an hour.",
    };
  }

  if (dailyCount >= dailyLimit) {
    return {
      allowed: false,
      code: "OTP_DAILY_LIMIT_EXCEEDED",
      message:
        "Daily OTP request limit reached for this phone number. Please try again tomorrow.",
    };
  }

  return { allowed: true };
}
