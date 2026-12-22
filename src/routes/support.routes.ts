import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { authenticate } from "../middleware/auth.middleware";
import { asyncHandler } from "../middleware/error.middleware";
import { createRateLimiter } from "../middleware/rate-limit.middleware";
import { validateBody } from "../middleware/validation.middleware";
import { ChatbotService } from "../services/chatbot.service";
import {
  SupportTicketService,
  type TicketStatus,
} from "../services/support-ticket.service";
import ApiResponse from "../utils/response";

const router = Router();

router.use(authenticate);

export const supportChatMessageSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(2000, "Message must be 2000 characters or less"),
});

export const supportChatUserLimiter = createRateLimiter({
  keyPrefix: "support-chat",
  windowSeconds: 60,
  maxRequests: 20,
  keyBy: "user",
  message: "Too many support chat messages. Please slow down.",
});

router.post(
  "/chat",
  supportChatUserLimiter,
  validateBody(supportChatMessageSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const { message } = req.body as z.infer<typeof supportChatMessageSchema>;
    const result = await ChatbotService.sendMessage(userId, message);

    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Support response generated",
      data: result,
    });
  }),
);

router.get(
  "/history",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const result = await ChatbotService.getHistory(userId);
    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Support chat history retrieved",
      data: result,
    });
  }),
);

router.post(
  "/end-chat",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }

    const result = await ChatbotService.endSession(userId);
    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Support chat session closed",
      data: result,
    });
  }),
);

const createTicketSchema = z.object({
  category: z.string().trim().min(1).max(50).default("other"),
  subject: z.string().trim().min(3).max(150),
  description: z.string().trim().min(5).max(2000),
});

const transitionTicketSchema = z.object({
  status: z.enum(["open", "in_progress", "resolved", "closed"]),
  resolutionNotes: z.string().trim().max(1000).optional(),
});

router.get(
  "/tickets",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }
    const data = await SupportTicketService.listUserTickets(userId);
    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Support tickets retrieved",
      data,
    });
  }),
);

router.post(
  "/tickets",
  validateBody(createTicketSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }
    const body = req.body as z.infer<typeof createTicketSchema>;
    const result = await SupportTicketService.createOrContinueTicket(userId, body);
    return ApiResponse.success(res, {
      statusCode: result.continued ? 200 : 201,
      message: result.continued
        ? "Existing support ticket updated"
        : "Support ticket created",
      data: result,
    });
  }),
);

router.patch(
  "/tickets/:ticketId",
  validateBody(transitionTicketSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }
    const ticketId = String(req.params.ticketId);
    const { status, resolutionNotes } = req.body as z.infer<typeof transitionTicketSchema>;
    const updated = await SupportTicketService.transitionTicket(
      userId,
      ticketId,
      status as TicketStatus,
      resolutionNotes,
    );
    return ApiResponse.success(res, {
      statusCode: 200,
      message: "Support ticket updated",
      data: updated,
    });
  }),
);

const verifyPhoneSchema = z.object({
  phone: z.string().trim().min(1, "Phone number is required").max(30),
});

router.post(
  "/verify-phone",
  validateBody(verifyPhoneSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) {
      return ApiResponse.error(res, {
        statusCode: 401,
        message: "Unauthorized",
        code: "UNAUTHORIZED",
      });
    }
    const { phone } = req.body as z.infer<typeof verifyPhoneSchema>;
    const result = await ChatbotService.verifyRegisteredPhone(userId, phone);
    return ApiResponse.success(res, {
      statusCode: 200,
      message: result.matches
        ? "Mobile number matches your registered account"
        : "Mobile number does not match your registered account",
      data: result,
    });
  }),
);

export default router;
