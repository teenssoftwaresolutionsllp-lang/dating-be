import test from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, pool } from "./db/index";
import { users } from "./db/schema";
import { SupportTicketService } from "./services/support-ticket.service";

test("SupportTicketService full lifecycle, duplicate prevention, reopen, and cross-user isolation against Neon PostgreSQL", async () => {
  const [userA] = await db
    .insert(users)
    .values({ phone: `+919999${Math.floor(100000 + Math.random() * 899999)}`, authProvider: "phone" })
    .returning();
  const [userB] = await db
    .insert(users)
    .values({ phone: `+918888${Math.floor(100000 + Math.random() * 899999)}`, authProvider: "phone" })
    .returning();

  try {
    // 1. Create a new support issue
    const c1 = await SupportTicketService.createOrContinueTicket(userA.id, {
      category: "messaging",
      subject: "Cannot send messages",
      description: "Messages fail to send in Chats tab.",
    });
    assert.equal(c1.continued, false);
    assert.equal(c1.ticket.status, "open");

    // 2. Follow-up / duplicate prevention updates the same ticket -> in_progress
    const c2 = await SupportTicketService.createOrContinueTicket(userA.id, {
      category: "messaging",
      subject: "Cannot send messages",
      description: "Still same issue after restarting.",
    });
    assert.equal(c2.continued, true);
    assert.equal(c2.ticket.id, c1.ticket.id);
    assert.equal(c2.ticket.status, "in_progress");

    // 3. Different issue creates a separate ticket
    const c3 = await SupportTicketService.createOrContinueTicket(userA.id, {
      category: "billing",
      subject: "Duplicate charge",
      description: "Paid twice for subscription.",
    });
    assert.equal(c3.continued, false);
    assert.notEqual(c3.ticket.id, c1.ticket.id);

    // 4. List active vs history
    const list1 = await SupportTicketService.listUserTickets(userA.id);
    assert.equal(list1.active.length, 2);
    assert.equal(list1.history.length, 0);

    // 5. Resolve ticket 1 -> moves from active to history
    const resolved = await SupportTicketService.transitionTicket(
      userA.id,
      c1.ticket.id,
      "resolved",
      "Confirmed working by user",
    );
    assert.equal(resolved.status, "resolved");
    assert.ok(resolved.closedAt);

    const list2 = await SupportTicketService.listUserTickets(userA.id);
    assert.equal(list2.active.length, 1);
    assert.equal(list2.history.length, 1);

    // 6. Reopen resolved ticket -> in_progress
    const reopened = await SupportTicketService.transitionTicket(
      userA.id,
      c1.ticket.id,
      "in_progress",
    );
    assert.equal(reopened.status, "in_progress");
    assert.equal(reopened.closedAt, null);

    // 7. Cross-user isolation: User B cannot transition User A's ticket
    await assert.rejects(
      () => SupportTicketService.transitionTicket(userB.id, c1.ticket.id, "closed"),
      (err: any) => err?.statusCode === 404 && err?.code === "TICKET_NOT_FOUND",
    );
  } finally {
    await db.delete(users).where(eq(users.id, userA.id));
    await db.delete(users).where(eq(users.id, userB.id));
    await pool.end();
  }
});
