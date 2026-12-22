import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "./app";
import {
  ChatbotService,
  ChatbotUnavailableError,
  deriveSupportSessionId,
} from "./services/chatbot.service";
import { supportChatMessageSchema, supportChatUserLimiter } from "./routes/support.routes";

test("1. Unauthenticated requests to /api/v1/support/* are rejected with 401", async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const resChat = await fetch(`${baseUrl}/api/v1/support/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Hello" }),
    });
    assert.equal(resChat.status, 401);

    const resHist = await fetch(`${baseUrl}/api/v1/support/history`);
    assert.equal(resHist.status, 401);

    const resEnd = await fetch(`${baseUrl}/api/v1/support/end-chat`, {
      method: "POST",
    });
    assert.equal(resEnd.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("2-5. User-scoped session isolation: User A and User B get isolated, collision-free sessions", async () => {
  const sessionA = deriveSupportSessionId("user-A");
  const sessionA2 = deriveSupportSessionId("user-A");
  const sessionB = deriveSupportSessionId("user-B");
  assert.equal(sessionA, sessionA2);
  assert.notEqual(sessionA, sessionB);
  assert.match(sessionA, /^support_u_[0-9a-f]{64}$/);
  assert.match(sessionB, /^support_u_[0-9a-f]{64}$/);

  // Collision-safety for distinct user IDs differing only by special characters
  const sDot = deriveSupportSessionId("user.1");
  const sAt = deriveSupportSessionId("user@1");
  const sUnderscore = deriveSupportSessionId("user_1");
  assert.notEqual(sDot, sAt);
  assert.notEqual(sDot, sUnderscore);
  assert.notEqual(sAt, sUnderscore);

  let capturedBody: any = null;
  const mockFetch = (async (_url: any, init?: RequestInit) => {
    capturedBody = init?.body ? JSON.parse(String(init.body)) : null;
    return new Response(
      JSON.stringify({ reply: "Hello! How can I help you today?", history: [], account_verified: false }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const chatRes = await ChatbotService.sendMessage("user-A", "How do I verify?", mockFetch);
  assert.equal(chatRes.sessionId, sessionA);
  assert.equal(capturedBody.session_id, sessionA);
  assert.equal(chatRes.reply, "Hello! How can I help you today?");

  let capturedUrl = "";
  const mockHistFetch = (async (url: any) => {
    capturedUrl = String(url);
    return new Response(JSON.stringify({ history: [{ role: "user", content: "hi" }], account_verified: false }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const histRes = await ChatbotService.getHistory("user-A", mockHistFetch);
  assert.ok(capturedUrl.includes(`session_id=${sessionA}`));
  assert.equal(histRes.sessionId, sessionA);

  const endRes = await ChatbotService.endSession("user-B", mockFetch);
  assert.equal(endRes.sessionId, sessionB);
  assert.equal(capturedBody.session_id, sessionB);
});

test("6. Message validation rejects empty and oversized messages", () => {
  assert.equal(supportChatMessageSchema.safeParse({ message: "   " }).success, false);
  assert.equal(supportChatMessageSchema.safeParse({ message: "a".repeat(2001) }).success, false);
  assert.equal(supportChatMessageSchema.safeParse({ message: "Valid question" }).success, true);
});

test("7. Flask service unavailable returns ChatbotUnavailableError (503) without leaking internal details", async () => {
  const failingFetch = (async () => {
    throw new Error("ECONNREFUSED 127.0.0.1:8001");
  }) as typeof fetch;

  await assert.rejects(
    () => ChatbotService.sendMessage("user-A", "Hello", failingFetch),
    (err: any) => {
      assert.ok(err instanceof ChatbotUnavailableError);
      assert.equal(err.statusCode, 503);
      assert.doesNotMatch(err.message, /8001|127\.0\.0\.1|ECONNREFUSED/);
      return true;
    },
  );
});

test("8. Support chat rate limiter enforces per-user limit (20 req/min)", async () => {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let nextCount = 0;
  const req: any = { ip: "127.0.0.1", user: { id: "rl-support-user" } };
  const res: any = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  };

  for (let i = 0; i < 20; i++) {
    await supportChatUserLimiter(req, res, () => {
      nextCount += 1;
    });
  }
  assert.equal(nextCount, 20);

  await supportChatUserLimiter(req, res, () => {
    nextCount += 1;
  });
  assert.equal(nextCount, 20);
  assert.equal(statusCode, 429);
  assert.ok(Number(headers["retry-after"]) >= 1);
});
