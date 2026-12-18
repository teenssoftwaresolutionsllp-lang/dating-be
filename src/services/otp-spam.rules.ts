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
  oldestHourlyCreatedAt?: Date | null;
  oldestDailyCreatedAt?: Date | null;
  resendCooldownSeconds?: number;
  shortWindowMinutes?: number;
  hourlyLimit?: number;
  dailyLimit?: number;
}

function formatQuotaWait(totalSeconds: number): string {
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
 * Evaluate whether a phone number is allowed to request a new OTP based on
 * resend cooldown, short-window cap (30 min), and 24-hour cap.
 */
export function evaluateOtpQuota({
  now,
  latestCreatedAt,
  hourlyCount,
  dailyCount,
  oldestHourlyCreatedAt,
  oldestDailyCreatedAt,
  resendCooldownSeconds = OTP_CONFIG.RESEND_COOLDOWN_SECONDS,
  shortWindowMinutes = OTP_CONFIG.PHONE_WINDOW_MINUTES,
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
        message: `Please wait ${remainingSeconds} ${remainingSeconds === 1 ? "second" : "seconds"} to get a new OTP.`,
      };
    }
  }

  if (hourlyCount >= hourlyLimit) {
    const remainingSeconds = oldestHourlyCreatedAt
      ? Math.max(
        1,
        Math.ceil(
          (new Date(oldestHourlyCreatedAt).getTime() +
            shortWindowMinutes * 60 * 1000 -
            now.getTime()) /
          1000,
        ),
      )
      : shortWindowMinutes * 60;
    return {
      allowed: false,
      code: "OTP_HOURLY_LIMIT_EXCEEDED",
      remainingSeconds,
      message: `Too many OTP requests for this phone number. Please wait ${formatQuotaWait(remainingSeconds)} to get a new OTP.`,
    };
  }

  if (dailyCount >= dailyLimit) {
    const remainingSeconds = oldestDailyCreatedAt
      ? Math.max(
        1,
        Math.ceil(
          (new Date(oldestDailyCreatedAt).getTime() +
            24 * 60 * 60 * 1000 -
            now.getTime()) /
          1000,
        ),
      )
      : 24 * 60 * 60;
    return {
      allowed: false,
      code: "OTP_DAILY_LIMIT_EXCEEDED",
      remainingSeconds,
      message: `Daily OTP limit reached for this phone number. Please wait ${formatQuotaWait(remainingSeconds)} to get a new OTP.`,
    };
  }

  return { allowed: true };
}
