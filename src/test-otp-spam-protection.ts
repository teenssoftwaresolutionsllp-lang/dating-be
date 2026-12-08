import assert from "node:assert/strict";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";
import { createRateLimiter } from "./middleware/rate-limit.middleware";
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
  }

  // Blocked by hourly limit once cooldown elapsed
  const hourlyResult = evaluateOtpQuota({
    now,
    latestCreatedAt: new Date(now.getTime() - 60 * 1000),
    hourlyCount: 5,
    dailyCount: 5,
    resendCooldownSeconds: 30,
    hourlyLimit: 5,
    dailyLimit: 10,
  });
  assert.equal(hourlyResult.allowed, false);
  if (!hourlyResult.allowed) {
    assert.equal(hourlyResult.code, "OTP_HOURLY_LIMIT_EXCEEDED");
  }

  // Blocked by daily limit even when hourly count is below hourly cap
  const dailyResult = evaluateOtpQuota({
    now,
    latestCreatedAt: null,
    hourlyCount: 2,
    dailyCount: 10,
    resendCooldownSeconds: 30,
    hourlyLimit: 5,
    dailyLimit: 10,
  });
  assert.equal(dailyResult.allowed, false);
  if (!dailyResult.allowed) {
    assert.equal(dailyResult.code, "OTP_DAILY_LIMIT_EXCEEDED");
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
