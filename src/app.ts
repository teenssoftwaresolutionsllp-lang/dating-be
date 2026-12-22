import path from "node:path";
import express, { type Express, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";

import authRoutes from "./routes/auth.routes";
import accountRoutes from "./routes/account.routes";
import profileRoutes from "./routes/profile.routes";
import locationRoutes from "./routes/location.routes";
import matchRoutes from "./routes/match.routes";
import messageRoutes from "./routes/message.routes";
import { notFoundHandler, errorHandler } from "./middleware/error.middleware";

const app: Express = express();

// Security and utility middleware
const configuredCorsOrigins = (process.env.CORS_ORIGIN || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (
        !origin ||
        configuredCorsOrigins.includes("*") ||
        configuredCorsOrigins.includes(origin) ||
        (process.env.NODE_ENV !== "production" &&
          /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
      ) {
        callback(null, true);
        return;
      }

      callback(null, false);
    },
  }),
);
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);
// Keep request logging enabled locally and in normal application runs.
app.use(morgan("dev"));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static uploads
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));

// Root & Health Check
app.get("/", (_req: Request, res: Response) => {
  res.json({
    success: true,
    message: "Dating App Backend is running 🚀",
    version: "1.0.0",
    docs: "/api/v1/matches",
  });
});

app.get(["/api/health", "/api/v1/health"], (_req: Request, res: Response) => {
  res.json({
    success: true,
    message: "API is healthy ❤️",
    timestamp: new Date().toISOString(),
  });
});

app.get("/favicon.ico", (_req: Request, res: Response) => {
  res.status(204).end();
});

// =================================================================
// API Routes (v1)
// =================================================================
// Authentication
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/account", accountRoutes);

// Profile & Onboarding
app.use("/api/v1/profile", profileRoutes);
app.use("/api/v1", locationRoutes);

// Matches, Discovery & Swiping
app.use("/api/v1/matches", matchRoutes);

// Messaging & Chat
app.use("/api/v1/messages", messageRoutes);

// =================================================================
// Error Handling
// =================================================================
// 404 and Global Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
