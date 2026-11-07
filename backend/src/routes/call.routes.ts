import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { controlCall, createCall, getCallIceConfiguration, getCallState, getSignals, joinCall, leaveCall, postSignal, updateCallState, updateScreenSharing } from "../controllers/call.controller.js";

const router = Router();
router.post("/", requireAuth, createCall);
router.post("/:roomId/join", requireAuth, joinCall);
router.get("/:roomId/state", requireAuth, getCallState);
router.get("/:roomId/ice-config", requireAuth, getCallIceConfiguration);
router.get("/:roomId/signals", requireAuth, getSignals);
router.post("/:roomId/signals", requireAuth, postSignal);
router.patch("/:roomId/state", requireAuth, updateCallState);
router.patch("/:roomId/screen-sharing", requireAuth, updateScreenSharing);
router.post("/:roomId/control", requireAuth, controlCall);
router.post("/:roomId/leave", requireAuth, leaveCall);
export default router;
