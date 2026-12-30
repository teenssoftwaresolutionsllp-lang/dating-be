import { Server as HttpServer } from "http";
import { Server, Socket } from "socket.io";
import { verifyAccessToken } from "../utils/jwt";
import { maskPhoneNumbersInText } from "../utils/messageMasking";
import { db } from "../db/index";
import { calls } from "../db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { areUsersBlocked, hasActiveMatch } from "./block.service";

export interface AuthenticatedSocket extends Socket {
  userId?: string;
}

export class SocketService {
  private static io: Server | null = null;
  // Track userId -> Set of active socket IDs
  private static userSockets: Map<string, Set<string>> = new Map();
  // Track userId -> (conversationId -> Set of socket IDs currently viewing that chat)
  private static activeConversations: Map<string, Map<string, Set<string>>> = new Map();
  // Track socketId -> Set of conversationIds joined by that socket (for clean disconnect cleanup)
  private static socketConversations: Map<string, Set<string>> = new Map();

  public static init(server: HttpServer): Server {
    this.io = new Server(server, {
      cors: {
        origin: "*",
        methods: ["GET", "POST"],
      },
      transports: ["websocket", "polling"],
      pingTimeout: 30000,
      pingInterval: 10000,
    });

    // Authentication middleware
    this.io.use((socket: AuthenticatedSocket, next) => {
      try {
        const token =
          socket.handshake.auth?.token ||
          socket.handshake.headers?.authorization?.replace("Bearer ", "") ||
          (socket.handshake.query?.token as string);

        const queryUserId = socket.handshake.query?.userId as string;

        if (token) {
          try {
            const decoded = verifyAccessToken(token);
            if (decoded && (decoded.userId || decoded.id)) {
              socket.userId = (decoded.userId || decoded.id) as string;
              return next();
            }
          } catch {
            // If token invalid but queryUserId provided (in dev), allow fallback
          }
        }

        if (queryUserId) {
          socket.userId = queryUserId;
          return next();
        }

        return next(new Error("Authentication error: userId or token required"));
      } catch (err: any) {
        return next(new Error("Socket authentication failed: " + err.message));
      }
    });

    this.io.on("connection", (socket: AuthenticatedSocket) => {
      const userId = socket.userId;
      if (!userId) {
        socket.disconnect(true);
        return;
      }

      // Register socket in user pool
      if (!this.userSockets.has(userId)) {
        this.userSockets.set(userId, new Set());
      }
      this.userSockets.get(userId)!.add(socket.id);

      // Join personal user room (e.g., user:usr_123)
      socket.join(`user:${userId}`);
      console.log(`[WebSocket] User connected: ${userId} (socket ${socket.id})`);

      // Notify caller of connection status
      socket.emit("connected", { status: "ok", userId });

      // 1. Join a specific conversation room (for realtime list updates)
      socket.on("join_conversation", (conversationId: string) => {
        if (conversationId) {
          socket.join(`conv:${conversationId}`);
        }
      });

      // 2. Leave a conversation room
      socket.on("leave_conversation", (conversationId: string) => {
        if (conversationId) {
          socket.leave(`conv:${conversationId}`);
        }
      });

      // 2b. Track the EXACT conversation the user currently has open on screen (#10)
      socket.on("viewing_conversation", (conversationId: string) => {
        if (conversationId) {
          if (!this.activeConversations.has(userId)) {
            this.activeConversations.set(userId, new Map());
          }
          const convMap = this.activeConversations.get(userId)!;
          if (!convMap.has(conversationId)) {
            convMap.set(conversationId, new Set());
          }
          convMap.get(conversationId)!.add(socket.id);

          if (!this.socketConversations.has(socket.id)) {
            this.socketConversations.set(socket.id, new Set());
          }
          this.socketConversations.get(socket.id)!.add(conversationId);
        }
      });

      socket.on("stop_viewing_conversation", (conversationId?: string) => {
        if (conversationId) {
          this.removeSocketFromConversation(userId, socket.id, conversationId);
        } else {
          this.clearSocketConversations(userId, socket.id);
        }
      });

      // 3. Realtime Chat Message (instant sub-50ms peer delivery)
      socket.on(
        "send_message",
        (payload: {
          recipientId: string;
          message: any;
          conversationId?: string;
        }) => {
          const { recipientId, message, conversationId } = payload;
          if (!recipientId || !message) return;

          void areUsersBlocked(userId, recipientId)
            .then(async (isBlocked) => {
              if (isBlocked || !(await hasActiveMatch(userId, recipientId))) {
                return;
              }

              const messageType = message?.messageType ?? "text";
              let safeMessage = message;
              if (messageType === "text" && typeof message?.content === "string") {
                const masked = maskPhoneNumbersInText(message.content);
                if (masked.wasMasked) {
                  safeMessage = {
                    ...message,
                    content: masked.maskedText,
                    metadata: {
                      ...(typeof message.metadata === "object" && message.metadata
                        ? message.metadata
                        : {}),
                      containsMaskedContact: true,
                      maskReason: masked.reasons[0],
                    },
                  };
                }
              }

              this.io?.to(`user:${recipientId}`).emit("new_message", safeMessage);
              if (conversationId) {
                socket.to(`conv:${conversationId}`).emit("new_message", safeMessage);
              }
            })
            .catch((error) => {
              console.error("[WebSocket] Could not verify message block status:", error);
            });
        }
      );

      // 4. Typing indicators ("Sarah is typing...")
      socket.on(
        "typing_start",
        (data: { recipientId: string; conversationId?: string }) => {
          if (data?.recipientId) {
            void areUsersBlocked(userId, data.recipientId)
              .then(async (isBlocked) => {
                if (!isBlocked && await hasActiveMatch(userId, data.recipientId)) {
                  this.io?.to(`user:${data.recipientId}`).emit("user_typing", {
                    userId,
                    conversationId: data.conversationId,
                    isTyping: true,
                  });
                }
              })
              .catch((error) => {
                console.error("[WebSocket] Could not verify typing block status:", error);
              });
          }
        }
      );

      socket.on(
        "typing_stop",
        (data: { recipientId: string; conversationId?: string }) => {
          if (data?.recipientId) {
            void areUsersBlocked(userId, data.recipientId)
              .then(async (isBlocked) => {
                if (!isBlocked && await hasActiveMatch(userId, data.recipientId)) {
                  this.io?.to(`user:${data.recipientId}`).emit("user_typing", {
                    userId,
                    conversationId: data.conversationId,
                    isTyping: false,
                  });
                }
              })
              .catch((error) => {
                console.error("[WebSocket] Could not verify typing block status:", error);
              });
          }
        }
      );

      // 5. Incoming Call Signaling (Replaces Agora RTM signaling)
      socket.on(
        "call_user",
        (callData: {
          receiverId: string;
          callId: string;
          callType: "audio" | "video";
          channelName: string;
          callerName?: string;
          callerAvatar?: string;
        }) => {
          const { receiverId } = callData;
          if (!receiverId) return;

          void areUsersBlocked(userId, receiverId)
            .then(async (isBlocked) => {
              if (
                isBlocked ||
                !(await hasActiveMatch(userId, receiverId))
              ) {
                return;
              }
              const [activeCall] = await db
                .select({ id: calls.id })
                .from(calls)
                .where(
                  and(
                    eq(calls.id, callData.callId),
                    eq(calls.callerId, userId),
                    eq(calls.receiverId, receiverId),
                    inArray(calls.status, ["ringing", "accepted"]),
                  ),
                )
                .limit(1);
              if (!activeCall) return;
              console.log(`[WebSocket] Call signal from ${userId} to ${receiverId}`);
              this.io?.to(`user:${receiverId}`).emit("incoming_call", {
                ...callData,
                callerId: userId,
                event: "INCOMING_CALL",
              });
            })
            .catch((error) => {
              console.error("[WebSocket] Could not verify call block status:", error);
            });
        }
      );

      // 6. Call Status Signaling (accept, reject, busy, end)
      socket.on(
        "call_response",
        (data: {
          callerId: string;
          callId: string;
          action: "accept" | "reject" | "busy" | "end";
        }) => {
          const { callerId, action, callId } = data;
          if (!callerId) return;

          this.io?.to(`user:${callerId}`).emit("call_status", {
            callId,
            action,
            responderId: userId,
          });
        }
      );

      // Disconnect
      socket.on("disconnect", () => {
        this.clearSocketConversations(userId, socket.id);
        const sockets = this.userSockets.get(userId);
        if (sockets) {
          sockets.delete(socket.id);
          if (sockets.size === 0) {
            this.userSockets.delete(userId);
          }
        }
        console.log(`[WebSocket] User disconnected: ${userId} (${socket.id})`);
      });
    });

    return this.io;
  }

  /**
   * Emit an event directly to a user from backend REST controllers or services
   */
  public static emitToUser(userId: string, event: string, data: any): void {
    if (this.io) {
      this.io.to(`user:${userId}`).emit(event, data);
    }
  }

  /**
   * Returns true if the user currently has the given conversation open on any connected socket.
   */
  public static isUserViewingConversation(
    userId: string,
    conversationId: string,
  ): boolean {
    const convSockets = this.activeConversations.get(userId)?.get(conversationId);
    return Boolean(convSockets && convSockets.size > 0);
  }

  private static removeSocketFromConversation(
    userId: string,
    socketId: string,
    conversationId: string,
  ): void {
    const convMap = this.activeConversations.get(userId);
    const convSockets = convMap?.get(conversationId);
    if (convSockets) {
      convSockets.delete(socketId);
      if (convSockets.size === 0) {
        convMap?.delete(conversationId);
      }
    }
    if (convMap && convMap.size === 0) {
      this.activeConversations.delete(userId);
    }
    this.socketConversations.get(socketId)?.delete(conversationId);
  }

  private static clearSocketConversations(userId: string, socketId: string): void {
    const convIds = this.socketConversations.get(socketId);
    if (convIds) {
      for (const convId of Array.from(convIds)) {
        this.removeSocketFromConversation(userId, socketId, convId);
      }
      this.socketConversations.delete(socketId);
    }
  }

  /**
   * Immediately disconnect all active sockets belonging to a user (logout / deactivate / delete)
   */
  public static disconnectUser(userId: string): void {
    const socketIds = this.userSockets.get(userId);
    if (!socketIds || !this.io) return;

    for (const socketId of Array.from(socketIds)) {
      this.clearSocketConversations(userId, socketId);
      const sock = this.io.sockets.sockets.get(socketId);
      if (sock) {
        sock.disconnect(true);
      }
    }
    this.userSockets.delete(userId);
    this.activeConversations.delete(userId);
  }

  public static getIO(): Server | null {
    return this.io;
  }
}

export default SocketService;

