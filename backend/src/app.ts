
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
import { createCorsOriginValidator } from "./config/cors.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { CLOUDFLARE_PROXY_CIDRS } from "./services/geolocation.service.js";

const TRUSTED_PROXY_PRESETS = new Set(["loopback", "linklocal", "uniquelocal"]);

/**
 * Resolves Express's `trust proxy` configuration from `TRUST_PROXY`.
 * Defaults strictly to `false` so arbitrary `X-Forwarded-For` headers are
 * never trusted unless the deployment environment explicitly configures them.
 * Supports expanding the `cloudflare` token into verified Cloudflare edge CIDRs.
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
  const tokens = trimmed.split(",").map((part) => part.trim()).filter(Boolean);
  if (tokens.length === 0) return false;

  const expanded: string[] = [];
  for (const token of tokens) {
    const normalizedToken = token.toLowerCase();
    if (normalizedToken === "cloudflare") {
      expanded.push(...CLOUDFLARE_PROXY_CIDRS);
    } else if (TRUSTED_PROXY_PRESETS.has(normalizedToken)) {
      expanded.push(normalizedToken);
    } else {
      expanded.push(token);
    }
  }
  return expanded.join(", ");
}

const app = express();

const rawTrustProxy = process.env.TRUST_PROXY;
const trustProxySetting = resolveTrustProxySetting(rawTrustProxy);
app.set("trust proxy", trustProxySetting);
if (process.env.NODE_ENV === "production") {
  if (trustProxySetting === false) {
    console.warn("[app] TRUST_PROXY is disabled in production; req.ip will reflect the immediate socket peer instead of forwarded client headers.");
  } else if (trustProxySetting === true) {
    console.warn("[app] TRUST_PROXY=true trusts all X-Forwarded-For hops; prefer an explicit hop count or trusted proxy CIDR.");
  } else if (typeof rawTrustProxy === "string") {
    const configuredTokens = rawTrustProxy.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
    const hasCloudflare = configuredTokens.includes("cloudflare");
    const hasInternalPeer = configuredTokens.some((token) =>
      token === "loopback" || token === "linklocal" || token === "uniquelocal"
      || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|::1|fc|fd|fe80)/iu.test(token));
    if (hasCloudflare && !hasInternalPeer) {
      console.warn("[app] TRUST_PROXY includes cloudflare without internal proxy ranges (uniquelocal/loopback); internal reverse-proxy socket peers may stop forwarded-IP traversal.");
    }
  }
}

app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));
app.use((_req, res, next) => {
  res.setHeader("Accept-CH", "Sec-CH-UA-Model");
  next();
});


const originValidator = createCorsOriginValidator(
  process.env.FRONTEND_URL,
  process.env.NODE_ENV,
  process.env.FRONTEND_URLS,
);
app.use(cors({
  origin: originValidator,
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
