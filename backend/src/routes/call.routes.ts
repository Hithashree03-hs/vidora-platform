import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import {
  controlCall,
  createCall,
  downloadCallFile,
  getCallChat,
  getCallDetails,
  getCallIceConfiguration,
  getCallState,
  getCallToken,
  getSignals,
  joinCall,
  leaveCall,
  listCallFiles,
  listCalls,
  postCallChat,
  postSignal,
  updateCallState,
  updateScreenSharing,
  uploadCallFile,
} from "../controllers/call.controller.js";
import { callControlRateLimiter, callCreateRateLimiter } from "../middleware/rateLimiter.js";

const router = Router();

router.post("/", requireAuth, callCreateRateLimiter, createCall);
router.get("/", requireAuth, listCalls);
router.get("/:roomId", requireAuth, getCallDetails);
router.post("/:roomId/join", requireAuth, joinCall);
router.get("/:roomId/token", requireAuth, getCallToken);
router.get("/:roomId/state", requireAuth, getCallState);
router.get("/:roomId/ice-config", requireAuth, getCallIceConfiguration);
router.get("/:roomId/signals", requireAuth, getSignals);
router.post("/:roomId/signals", requireAuth, postSignal);
router.patch("/:roomId/state", requireAuth, updateCallState);
router.patch("/:roomId/screen-sharing", requireAuth, updateScreenSharing);
router.post("/:roomId/control", requireAuth, callControlRateLimiter, controlCall);
router.post("/:roomId/leave", requireAuth, leaveCall);

// Chat history and posting
router.get("/:roomId/chat", requireAuth, getCallChat);
router.post("/:roomId/chat", requireAuth, postCallChat);

// Meeting file sharing
router.get("/:roomId/files", requireAuth, listCallFiles);
router.post("/:roomId/files", requireAuth, uploadCallFile);
router.get("/:roomId/files/:fileId/download", requireAuth, downloadCallFile);

export default router;
