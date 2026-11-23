import "dotenv/config";
import http from "node:http";
import app from "./app.js";
import { startSubscriptionScheduler } from "./services/subscription.scheduler.js";
import { startNotificationScheduler } from "./services/notification.service.js";
import { setupCallWebSocketServer } from "./services/call-socket.service.js";

const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || "0.0.0.0";
const server = http.createServer(app);

setupCallWebSocketServer(server);

server.listen(PORT, HOST, () => {
  console.log(`Vidora API running at http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
  console.log(`WebRTC WebSocket signaling active at ws://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}/api/v1/calls/ws`);
  startSubscriptionScheduler();
  startNotificationScheduler();
});

export default server;
