import { and, eq, or } from "drizzle-orm";
import { db } from "../db/index";
import { blocks, matches } from "../db/schema";

export async function getBlockedUserIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ blockerId: blocks.userId, blockedUserId: blocks.blockedUserId })
    .from(blocks)
    .where(or(eq(blocks.userId, userId), eq(blocks.blockedUserId, userId)));

  return rows.map((row) =>
    row.blockerId === userId ? row.blockedUserId : row.blockerId,
  );
}

export async function areUsersBlocked(
  firstUserId: string,
  secondUserId: string,
): Promise<boolean> {
  const [block] = await db
    .select({ id: blocks.id })
    .from(blocks)
    .where(
      or(
        and(
          eq(blocks.userId, firstUserId),
          eq(blocks.blockedUserId, secondUserId),
        ),
        and(
          eq(blocks.userId, secondUserId),
          eq(blocks.blockedUserId, firstUserId),
        ),
      ),
    )
    .limit(1);

  return Boolean(block);
}

export async function hasActiveMatch(
  firstUserId: string,
  secondUserId: string,
): Promise<boolean> {
  const user1Id =
    firstUserId < secondUserId ? firstUserId : secondUserId;
  const user2Id =
    firstUserId < secondUserId ? secondUserId : firstUserId;
  const [match] = await db
    .select({ id: matches.id })
    .from(matches)
    .where(
      and(
        eq(matches.user1Id, user1Id),
        eq(matches.user2Id, user2Id),
        eq(matches.status, "active"),
      ),
    )
    .limit(1);

  return Boolean(match);
}
