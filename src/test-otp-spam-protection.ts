import assert from "node:assert/strict";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";
import { OTP_CONFIG } from "./config/constants";
import {
  createRateLimiter,
  getDeviceRateLimitKey,
} from "./middleware/rate-limit.middleware";
import { evaluateOtpQuota } from "./services/otp-spam.rules";

test("evaluateOtpQuota enforces 30s cooldown, hourly cap, and daily cap", () => {
  const now = new Date("2026-11-30T10:00:00.000Z");

  // Allowed when under all thresholds
  assert.deepEqual(
    evaluateOtpQuota({
      now,
      latestCreatedAt: new Date(now.getTime() - 45 * 1000),
      hourlyCount: 2,
      dailyCount: 4,
      resendCooldownSeconds: 30,
      hourlyLimit: 5,
      dailyLimit: 10,
    }),
    { allowed: true },
  );

  // Blocked by 30s cooldown
  const cooldownResult = evaluateOtpQuota({
    now,
    latestCreatedAt: new Date(now.getTime() - 12 * 1000),
    hourlyCount: 1,
    dailyCount: 1,
    resendCooldownSeconds: 30,
    hourlyLimit: 5,
    dailyLimit: 10,
  });
  assert.equal(cooldownResult.allowed, false);
  if (!cooldownResult.allowed) {
    assert.equal(cooldownResult.code, "OTP_COOLDOWN_ACTIVE");
    assert.equal(cooldownResult.remainingSeconds, 18);
    assert.match(cooldownResult.message, /18 seconds/i);
  }

  // Blocked by 30-min limit with exact wait time
  const hourlyResult = evaluateOtpQuota({
    now,
    latestCreatedAt: new Date(now.getTime() - 60 * 1000),
    hourlyCount: 5,
    dailyCount: 5,
    oldestHourlyCreatedAt: new Date(now.getTime() - 10 * 60 * 1000),
    resendCooldownSeconds: 30,
    shortWindowMinutes: 30,
    hourlyLimit: 5,
    dailyLimit: 20,
  });
  assert.equal(hourlyResult.allowed, false);
  if (!hourlyResult.allowed) {
    assert.equal(hourlyResult.code, "OTP_HOURLY_LIMIT_EXCEEDED");
    assert.equal(hourlyResult.remainingSeconds, 20 * 60);
    assert.match(hourlyResult.message, /20 minutes/i);
  }

  // Blocked by daily limit even when short-window count is below cap
  const dailyResult = evaluateOtpQuota({
    now,
    latestCreatedAt: null,
    hourlyCount: 2,
    dailyCount: 20,
    oldestDailyCreatedAt: new Date(now.getTime() - 18 * 60 * 60 * 1000),
    resendCooldownSeconds: 30,
    hourlyLimit: 5,
    dailyLimit: 20,
  });
  assert.equal(dailyResult.allowed, false);
  if (!dailyResult.allowed) {
    assert.equal(dailyResult.code, "OTP_DAILY_LIMIT_EXCEEDED");
    assert.equal(dailyResult.remainingSeconds, 6 * 3600);
    assert.match(dailyResult.message, /6 hours/i);
  }
});

test("createRateLimiter blocks requests past maxRequests and resets after window", () => {
  let currentMs = 1_000_000;
  const limiter = createRateLimiter({
    keyPrefix: "test-otp",
    windowSeconds: 60,
    maxRequests: 2,
    now: () => currentMs,
  });

  const invoke = (ip: string) => {
    let nextCalled = false;
    let statusCode: number | undefined;
    let body: Record<string, unknown> | undefined;
    const headers: Record<string, string> = {};

    const req = { ip } as Request;
    const res = {
      setHeader(name: string, value: string) {
        headers[name] = value;
      },
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: Record<string, unknown>) {
        body = payload;
        return this;
      },
    } as unknown as Response;
    const next: NextFunction = () => {
      nextCalled = true;
    };

    limiter(req, res, next);
    return { nextCalled, statusCode, body, headers };
  };

  assert.equal(invoke("203.0.113.10").nextCalled, true);
  assert.equal(invoke("203.0.113.10").nextCalled, true);

  // 3rd request from same IP within window gets 429
  const blocked = invoke("203.0.113.10");
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.body?.code, "RATE_LIMIT_EXCEEDED");
  assert.equal(blocked.headers["Retry-After"], "60");

  // Different IP is unaffected
  assert.equal(invoke("203.0.113.11").nextCalled, true);

  // After window elapses, original IP can make requests again
  currentMs += 61_000;
  assert.equal(invoke("203.0.113.10").nextCalled, true);
});

test("OTP_CONFIG defaults enforce 30s, 5/30min, 20/day, 6/15min device, and 60/15min IP", () => {
  assert.equal(OTP_CONFIG.RESEND_COOLDOWN_SECONDS, 30);
  assert.equal(OTP_CONFIG.PHONE_WINDOW_MINUTES, 30);
  assert.equal(OTP_CONFIG.HOURLY_LIMIT_PER_PHONE, 5);
  assert.equal(OTP_CONFIG.DAILY_LIMIT_PER_PHONE, 20);
  assert.equal(OTP_CONFIG.DEVICE_SEND_MAX_REQUESTS, 6);
  assert.equal(OTP_CONFIG.DEVICE_SEND_WINDOW_SECONDS, 900);
  assert.equal(OTP_CONFIG.IP_SEND_MAX_REQUESTS, 60);
  assert.equal(OTP_CONFIG.IP_SEND_WINDOW_SECONDS, 900);
});

test("Device ID limiter isolates students on shared Wi-Fi while blocking one spamming device", () => {
  let currentMs = 2_000_000;
  const deviceLimiter = createRateLimiter({
    keyPrefix: "test-device",
    windowSeconds: 900,
    maxRequests: 6,
    keyGenerator: getDeviceRateLimitKey,
    now: () => currentMs,
  });

  const invokeWithDevice = (ip: string, deviceId?: string) => {
    let nextCalled = false;
    let statusCode: number | undefined;
    const headers: Record<string, string> = {};

    const req = {
      ip,
      headers: deviceId ? { "x-device-id": deviceId } : {},
    } as unknown as Request;
    const res = {
      setHeader(name: string, value: string) {
        headers[name] = value;
      },
      status(code: number) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    } as unknown as Response;
    deviceLimiter(req, res, () => {
      nextCalled = true;
    });
    return { nextCalled, statusCode };
  };

  // Same shared Wi-Fi IP, device A makes 6 requests -> allowed, 7th -> blocked
  for (let i = 0; i < 6; i += 1) {
    assert.equal(invokeWithDevice("198.51.100.1", "dev_student_vikram").nextCalled, true);
  }
  const seventh = invokeWithDevice("198.51.100.1", "dev_student_vikram");
  assert.equal(seventh.nextCalled, false);
  assert.equal(seventh.statusCode, 429);

  // Another student on the exact same shared Wi-Fi IP is unaffected
  assert.equal(invokeWithDevice("198.51.100.1", "dev_student_priya").nextCalled, true);

  // Missing x-device-id falls back to IP-based 6-request limit
  for (let i = 0; i < 6; i += 1) {
    assert.equal(invokeWithDevice("198.51.100.99").nextCalled, true);
  }
  assert.equal(invokeWithDevice("198.51.100.99").statusCode, 429);
});
