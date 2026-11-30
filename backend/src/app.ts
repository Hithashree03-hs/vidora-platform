
import express from "express";
import cors from "cors";
import helmet from "helmet";
import courseRoutes from "./routes/course.routes.js";
import authRoutes from "./routes/auth.routes.js";
import subscriptionRoutes from "./routes/subscription.routes.js";
import downloadRoutes from "./routes/download.routes.js";
import commentRoutes from "./routes/comment.routes.js";
import securityRoutes from "./routes/security.routes.js";
import callRoutes from "./routes/call.routes.js";
import notificationRoutes from "./routes/notification.routes.js";
import videoRoutes from "./routes/video.routes.js";
import { resolveCorsOrigins } from "./config/cors.js";
import { errorHandler } from "./middleware/errorHandler.js";

/**
 * Resolves Express's `trust proxy` configuration from `TRUST_PROXY`.
 * Defaults strictly to `false` so arbitrary `X-Forwarded-For` headers are
 * never trusted unless the deployment environment explicitly configures them.
 */
export function resolveTrustProxySetting(rawValue: string | undefined): boolean | number | string {
  const trimmed = rawValue?.trim();
  if (!trimmed) return false;
  const lowered = trimmed.toLowerCase();
  if (lowered === "true") return true;
  if (lowered === "false") return false;
  if (/^\d+$/.test(lowered)) {
    const hops = Number(lowered);
    return hops === 0 ? false : hops;
  }
  return trimmed;
}

const app = express();

const trustProxySetting = resolveTrustProxySetting(process.env.TRUST_PROXY);
app.set("trust proxy", trustProxySetting);
if (process.env.NODE_ENV === "production") {
  if (trustProxySetting === false) {
    console.warn("[app] TRUST_PROXY is disabled in production; req.ip will reflect the immediate socket peer instead of forwarded client headers.");
  } else if (trustProxySetting === true) {
    console.warn("[app] TRUST_PROXY=true trusts all X-Forwarded-For hops; prefer an explicit hop count or trusted proxy CIDR.");
  }
}

app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));
app.use((_req, res, next) => {
  res.setHeader("Accept-CH", "Sec-CH-UA-Model");
  next();
});


const allowedOrigins = resolveCorsOrigins(process.env.FRONTEND_URL, process.env.NODE_ENV);
app.use(cors({
  origin: allowedOrigins,
  exposedHeaders: ["Content-Range", "Content-Length", "Accept-Ranges"],
}));


app.use(express.json({
  limit: "25mb",
  verify: (req, _res, body) => {
    if (req.url?.split("?", 1)[0] === "/api/v1/subscriptions/webhook") {
      (req as typeof req & { rawBody?: Buffer }).rawBody = Buffer.from(body);
    }
  },
}));

app.get("/api/v1/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Vidora API is running",
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/v1", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Welcome to the Vidora API",
    version: "1.0.0",
  });
});

app.use("/api/v1/courses", courseRoutes);
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/subscriptions", subscriptionRoutes);
app.use("/api/v1/downloads", downloadRoutes);
app.use("/api/v1/comments", commentRoutes);
app.use("/api/v1/security", securityRoutes);
app.use("/api/v1/calls", callRoutes);
app.use("/api/v1/notifications", notificationRoutes);
app.use("/api/v1/videos", videoRoutes);

app.use(errorHandler);

export default app;
