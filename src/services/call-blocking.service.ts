import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "../db/index";
import { calls } from "../db/schema";
import { SocketService } from "./socket.service";

const ACTIVE_CALL_STATUSES = ["initiated", "ringing", "accepted"];

export async function endCallsBetweenUsers(
  firstUserId: string,
  secondUserId: string,
): Promise<void> {
  const activeCalls = await db
    .select({
      id: calls.id,
      callerId: calls.callerId,
      receiverId: calls.receiverId,
      status: calls.status,
      startedAt: calls.startedAt,
      durationSeconds: calls.durationSeconds,
    })
    .from(calls)
    .where(
      and(
        or(
          and(
            eq(calls.callerId, firstUserId),
            eq(calls.receiverId, secondUserId),
          ),
          and(
            eq(calls.callerId, secondUserId),
            eq(calls.receiverId, firstUserId),
          ),
        ),
        inArray(calls.status, ACTIVE_CALL_STATUSES),
      ),
    );

  for (const call of activeCalls) {
    let durationSeconds = call.durationSeconds;
    if (call.status === "accepted" && call.startedAt) {
      durationSeconds = Math.max(
        durationSeconds,
        Math.floor((Date.now() - call.startedAt.getTime()) / 1000),
      );
    }

    const [endedCall] = await db
      .update(calls)
      .set({
        status: "ended",
        durationSeconds,
        endedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(calls.id, call.id),
          inArray(calls.status, ACTIVE_CALL_STATUSES),
        ),
      )
      .returning({ id: calls.id });

    if (!endedCall) continue;

    const event = {
      callId: call.id,
      action: "end" as const,
      responderId: firstUserId,
      reason: "blocked",
    };
    SocketService.emitToUser(call.callerId, "call_status", event);
    SocketService.emitToUser(call.receiverId, "call_status", event);
  }
}
