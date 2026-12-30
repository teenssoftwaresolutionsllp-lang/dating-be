import type { Request, Response } from "express";
import MessageService from "../services/message.service";
import ApiResponse from "../utils/response";
import { db } from "../db/index";
import { profiles } from "../db/schema";
import { eq } from "drizzle-orm";
import { sendPushNotification } from "../services/notification.service";
import { SocketService } from "../services/socket.service";

export class MessageController {
  /**
   * POST /api/v1/messages
   * Send a message to another user
   */
  static async sendMessage(req: Request, res: Response): Promise<Response> {
    const senderId = req.user?.id;
    const { receiverId, content, messageType } = req.body as {
      receiverId: string;
      content: string;
      messageType?: "text" | "image" | "audio";
    };

    if (!senderId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!receiverId || typeof receiverId !== "string") {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "receiverId is required",
        code: "VALIDATION_ERROR",
      });
    }

    if (!content || typeof content !== "string") {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "Message content is required",
        code: "VALIDATION_ERROR",
      });
    }

    const result = await MessageService.sendMessage({
      senderId,
      receiverId,
      content,
      messageType: messageType ?? "text",
    });

    // Real-time WebSocket delivery to recipient
    SocketService.emitToUser(receiverId, "new_message", result.message);

    // If earlier messages were retroactively redacted (split numbers / repeated template), sync both users
    if (result.redactedMessages && result.redactedMessages.length > 0) {
      const updatePayload = {
        conversationId: result.message.conversationId,
        updates: result.redactedMessages,
      };
      SocketService.emitToUser(senderId, "messages_updated", updatePayload);
      SocketService.emitToUser(receiverId, "messages_updated", updatePayload);
    }

    // Push notification to recipient (non-blocking) - ALWAYS use masked message content
    // Skip push banner if recipient is actively viewing this exact conversation right now (#10)
    const safeContent = result.message.content || "";
    const isRecipientViewingChat = SocketService.isUserViewingConversation(
      receiverId,
      result.message.conversationId,
    );
    if (!isRecipientViewingChat) {
      db.select({ name: profiles.name })
        .from(profiles)
        .where(eq(profiles.userId, senderId))
        .limit(1)
        .then(([senderProfile]) => {
          const senderName = senderProfile?.name || "New Message";
          const bodyPreview =
            messageType === "image"
              ? "📷 Sent you a photo"
              : messageType === "audio"
                ? "🎤 Sent you a voice message"
                : safeContent.length > 100
                  ? safeContent.slice(0, 97) + "..."
                  : safeContent;

          void sendPushNotification({
            userId: receiverId,
            title: senderName,
            body: bodyPreview,
            data: {
              type: "NEW_MESSAGE",
              senderId,
              conversationId: result.message.conversationId,
            },
          });
        })
        .catch((err) => {
          console.warn("[MessageController] Push notification dispatch failed:", err);
        });
    }

    return ApiResponse.success(res, {
      statusCode: 201,
      message: "Message sent successfully",
      data: result,
    });
  }

  /**
   * GET /api/v1/messages/:userId
   * Get paginated conversation with a specific user
   */
  static async getConversation(req: Request, res: Response): Promise<Response> {
    const currentUserId = req.user?.id;
    const otherUserId = String(req.params.userId);

    if (!currentUserId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!otherUserId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "Invalid user ID",
        code: "VALIDATION_ERROR",
      });
    }

    const page = parseInt((req.query.page as string) || "1", 10);
    const limit = parseInt((req.query.limit as string) || "50", 10);

    const result = await MessageService.getConversation({
      userId: currentUserId,
      otherUserId,
      page,
      limit,
    });

    SocketService.emitToUser(currentUserId, "messages_read", {
      partnerId: otherUserId,
    });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Conversation retrieved successfully",
      data: {
        items: result.items,
        matchId: result.matchId ?? null,
        isMatched: result.isMatched,
        messagesRemaining: result.messagesRemaining,
        isUnavailable: result.isUnavailable,
        unavailableReason: result.unavailableReason,
      },
      meta: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    });
  }

  /**
   * POST /api/v1/messages/:userId/like
   * Like a person who has sent a pre-match message and unlock the match.
   */
  static async likeConversation(
    req: Request,
    res: Response,
  ): Promise<Response> {
    const userId = req.user?.id;
    const partnerId = String(req.params.userId);
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }
    if (!partnerId || partnerId === "undefined") {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "Invalid user ID",
        code: "VALIDATION_ERROR",
      });
    }

    await MessageService.likeFromConversation(userId, partnerId);
    return ApiResponse.success(res, {
      statusCode: 200,
      message: "You matched! Unlimited messaging is now available.",
      data: { isMatched: true },
    });
  }

  /**
   * GET /api/v1/messages
   * Get all conversations (inbox) for the authenticated user
   */
  static async getConversations(req: Request, res: Response): Promise<Response> {
    const userId = req.user?.id;

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const conversations = await MessageService.getConversations(userId);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Conversations retrieved successfully",
      data: { conversations },
    });
  }

  /**
   * POST /api/v1/messages/:userId/read
   * Explicitly mark all incoming messages from a partner as read.
   */
  static async markAsRead(req: Request, res: Response): Promise<Response> {
    const currentUserId = req.user?.id;
    const otherUserId = String(req.params.userId);

    if (!currentUserId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!otherUserId || otherUserId === "undefined") {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "Invalid user ID",
        code: "VALIDATION_ERROR",
      });
    }

    const result = await MessageService.markConversationAsRead(
      currentUserId,
      otherUserId,
    );

    SocketService.emitToUser(currentUserId, "messages_read", {
      partnerId: otherUserId,
      conversationId: result.conversationId,
    });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Conversation marked as read",
      data: result,
    });
  }

  /**
   * DELETE /api/v1/messages/:messageId
   * Soft-delete a message (sender only)
   */
  static async deleteMessage(req: Request, res: Response): Promise<Response> {
    const userId = req.user?.id;
    const messageId = String(req.params.messageId);

    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    if (!messageId) {
      return ApiResponse.error(res, {
        statusCode: 400,
        message: "Invalid message ID",
        code: "VALIDATION_ERROR",
      });
    }

    await MessageService.deleteMessage({ messageId, userId });

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Message deleted successfully",
    });
  }
}

export default MessageController;
