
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

const app = express();

app.use(helmet());


const allowedOrigins = process.env.FRONTEND_URL
  ? [process.env.FRONTEND_URL, "http://localhost:5173", "http://localhost:5174"]
  : ["http://localhost:5173", "http://localhost:5174"];
app.use(cors({ origin: allowedOrigins }));


app.use(express.json({
  limit: "1mb",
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


export default app;
