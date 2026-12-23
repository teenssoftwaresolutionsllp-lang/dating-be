import type { Request, Response } from "express";
import MatchService from "../services/match.service";
import { SocketService } from "../services/socket.service";
import ApiResponse from "../utils/response";
import type { SwipeDirection } from "../types/index";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

/**
 * Resolve the current user ID from the authenticated request context.
 */
async function resolveUserId(req: Request): Promise<string | null> {
  return req.user?.id ?? null;
}

export class MatchController {
  /**
   * GET /api/v1/matches/feed
   * Get discovery candidate cards for the Explore/People tab
   */
  static async getDiscoveryFeed(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "No active user found in database. Please run 'npm run db:seed' first.",
        code: "NO_USER_FOUND",
      });
    }

    const page = parseInt((req.query.page as string) || "1", 10);
    const limit = parseInt((req.query.limit as string) || "10", 10);

    const result = await MatchService.getDiscoveryFeed({ userId, page, limit });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Discovery feed retrieved successfully",
      data: result.items,
      meta: {
        activeUserId: userId,
        total: result.total,
        page: result.page,
        limit: result.limit,
      },
    });
  }

  /**
   * POST /api/v1/matches/swipe
   * Record a swipe (like / dislike / superlike)
   */
  static async swipe(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    const { targetUserId, direction } = (req.body ?? {}) as {
      targetUserId?: unknown;
      direction?: SwipeDirection;
    };

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!isValidUuid(targetUserId)) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message:
          "targetUserId must be a valid UUID (copy a candidate userId from GET /api/v1/matches/feed)",
        code: "VALIDATION_ERROR",
      });
    }

    const validDirections: SwipeDirection[] = ["like", "dislike", "superlike"];
    if (!direction || !validDirections.includes(direction)) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: `direction must be one of: ${validDirections.join(", ")}`,
        code: "VALIDATION_ERROR",
      });
    }

    const result = await MatchService.swipe({
      userId,
      targetUserId: targetUserId.trim(),
      direction,
    });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: result.isMatch
        ? "🎉 It's a match! You can now find them in your Matches tab."
        : `Swipe recorded: ${direction}`,
      data: result,
    });
  }

  /**
   * GET /api/v1/matches
   * Get all mutual matches for the user (Matches tab)
   */
  static async getMatches(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "No active user found in database.",
        code: "NO_USER_FOUND",
      });
    }

    const page = parseInt((req.query.page as string) || "1", 10);
    const limit = parseInt((req.query.limit as string) || "20", 10);

    const result = await MatchService.getMatches({ userId, page, limit });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Matches retrieved successfully",
      data: result.items,
      meta: {
        activeUserId: userId,
        total: result.total,
        page: result.page,
        limit: result.limit,
      },
    });
  }

  /**
   * GET /api/v1/matches/likes
   * Get list of users who liked the user (Likes tab)
   */
  static async getLikesReceived(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "No active user found in database.",
        code: "NO_USER_FOUND",
      });
    }

    const page = parseInt((req.query.page as string) || "1", 10);
    const limit = parseInt((req.query.limit as string) || "20", 10);

    const result = await MatchService.getLikesReceived({ userId, page, limit });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Likes received retrieved successfully",
      data: result.items,
      meta: {
        activeUserId: userId,
        total: result.total,
        unreadCount: result.unreadCount,
        page: result.page,
        limit: result.limit,
      },
    });
  }

  /**
   * POST /api/v1/matches/likes/mark-seen
   * Mark all currently received likes as seen by the user
   */
  static async markLikesSeen(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const updatedCount = await MatchService.markLikesSeen(userId);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Received likes marked as seen",
      data: { updatedCount },
    });
  }

  /**
   * GET /api/v1/matches/sent-likes
   * Get list of users the current user liked (You Liked tab)
   */
  static async getSentLikes(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "No active user found in database.",
        code: "NO_USER_FOUND",
      });
    }

    const page = parseInt((req.query.page as string) || "1", 10);
    const limit = parseInt((req.query.limit as string) || "20", 10);

    const result = await MatchService.getSentLikes({ userId, page, limit });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Sent likes retrieved successfully",
      data: result.items,
      meta: {
        activeUserId: userId,
        total: result.total,
        page: result.page,
        limit: result.limit,
      },
    });
  }

  /**
   * GET /api/v1/matches/people-categories
   * Get categorized candidates for People screen (Active, Near You, You May Like, etc.)
   */
  static async getPeopleCategories(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "No active user found in database.",
        code: "NO_USER_FOUND",
      });
    }

    const result = await MatchService.getPeopleCategories({ userId });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "People categories retrieved successfully",
      data: result,
      meta: {
        activeUserId: userId,
      },
    });
  }

  /**
   * POST /api/v1/matches/:matchId/chat
   * Voluntarily initiate / get a chat conversation with a match
   */
  static async startChat(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    const matchId = String(req.params.matchId);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "No active user found in database.",
        code: "NO_USER_FOUND",
      });
    }

    if (!isValidUuid(matchId)) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "matchId must be a valid UUID",
        code: "VALIDATION_ERROR",
      });
    }

    const result = await MatchService.startChat({ userId, matchId });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Chat session ready",
      data: result,
    });
  }

  /**
   * DELETE /api/v1/matches/:matchId
   * Unmatch a user
   */
  static async unmatch(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    const matchId = String(req.params.matchId);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "No active user found in database.",
        code: "NO_USER_FOUND",
      });
    }

    if (!isValidUuid(matchId)) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "matchId must be a valid UUID",
        code: "VALIDATION_ERROR",
      });
    }

    await MatchService.unmatch(userId, matchId);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Unmatched successfully",
    });
  }

  /**
   * POST /api/v1/matches/block
   * Block a user
   */
  static async blockUser(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    const { targetUserId } = (req.body ?? {}) as { targetUserId?: unknown };

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!isValidUuid(targetUserId)) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "targetUserId must be a valid UUID",
        code: "VALIDATION_ERROR",
      });
    }

    await MatchService.blockUser(userId, targetUserId.trim());
    SocketService.emitToUser(userId, "relationship_changed", {
      otherUserId: targetUserId.trim(),
      action: "blocked",
    });
    SocketService.emitToUser(targetUserId.trim(), "relationship_changed", {
      otherUserId: userId,
      action: "blocked",
    });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "User blocked successfully",
    });
  }

  /**
   * GET /api/v1/matches/blocked
   * Get list of users blocked by the authenticated user
   */
  static async getBlockedUsers(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const blockedUsers = await MatchService.getBlockedUsers(userId);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Blocked users retrieved successfully",
      data: blockedUsers,
    });
  }

  /**
   * DELETE /api/v1/matches/block/:targetUserId
   * Unblock a previously blocked user
   */
  static async unblockUser(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    const targetUserId = req.params.targetUserId;

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!isValidUuid(targetUserId)) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "targetUserId must be a valid UUID",
        code: "VALIDATION_ERROR",
      });
    }

    await MatchService.unblockUser(userId, targetUserId.trim());
    SocketService.emitToUser(userId, "relationship_changed", {
      otherUserId: targetUserId.trim(),
      action: "unblocked",
    });
    SocketService.emitToUser(targetUserId.trim(), "relationship_changed", {
      otherUserId: userId,
      action: "unblocked",
    });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "User unblocked successfully",
    });
  }

  /**
   * POST /api/v1/matches/report
   * Report a user
   */
  static async reportUser(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    const { targetUserId, reason, description, details } = (req.body ?? {}) as {
      targetUserId?: unknown;
      reason?: string;
      description?: string;
      details?: string;
    };

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!isValidUuid(targetUserId) || !reason || typeof reason !== "string") {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "targetUserId (valid UUID) and reason are required in request body",
        code: "VALIDATION_ERROR",
      });
    }

    await MatchService.reportUser({
      userId,
      targetUserId: targetUserId.trim(),
      reason,
      description: description ?? details,
    });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Report submitted successfully. Our safety team will review it.",
    });
  }

  /**
   * POST /api/v1/matches/reset-feed
   * Clear swipe history for the current user to reload discovery feed
   */
  static async resetFeed(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    await MatchService.resetUserSwipes(userId);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Swipe history reset successfully. Discovery feed is refreshed.",
    });
  }

  /**
   * POST /api/v1/matches/profile-view
   * Record a profile visit and notify the profile owner in real time
   */
  static async recordProfileView(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);
    const { viewedUserId, targetUserId } = (req.body ?? {}) as {
      viewedUserId?: unknown;
      targetUserId?: unknown;
    };
    const target = viewedUserId ?? targetUserId;

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!isValidUuid(target)) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "viewedUserId must be a valid UUID",
        code: "VALIDATION_ERROR",
      });
    }

    const result = await MatchService.recordProfileView(userId, target.trim());

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Profile view recorded successfully",
      data: result,
    });
  }

  /**
   * GET /api/v1/matches/profile-viewers
   * Retrieve list of recent users who viewed current user's profile
   */
  static async getProfileViewers(req: Request, res: Response): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const viewers = await MatchService.getProfileViewers(userId);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Profile viewers retrieved successfully",
      data: viewers,
    });
  }

  /**
   * POST /api/v1/matches/profile-viewers/mark-seen
   * Mark all unseen profile views as seen by the owner
   */
  static async markProfileViewersSeen(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = await resolveUserId(req);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const updatedCount = await MatchService.markProfileViewersSeen(userId);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Profile viewers marked as seen",
      data: { updatedCount },
    });
  }
}

export default MatchController;
