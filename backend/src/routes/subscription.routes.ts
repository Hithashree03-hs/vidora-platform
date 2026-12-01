
import { Router } from "express";
import {
  createOrder,
  abandonOrder,
  cancelMySubscription,
  demoPayment,
  getMySubscription,
  getMySubscriptionHistory,
  listPlans,
  verifyPayment,
  handleRazorpayWebhook,
  retryMySubscriptionReceipt,
  downloadMySubscriptionInvoice,
} from "../controllers/subscription.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { billingReceiptRateLimiter } from "../middleware/rateLimiter.js";

const router = Router();

router.get("/plans", listPlans);
router.post("/webhook", handleRazorpayWebhook);
router.get("/me", requireAuth, getMySubscription);
router.get("/history", requireAuth, getMySubscriptionHistory);
router.get("/:subscriptionId/invoice", requireAuth, downloadMySubscriptionInvoice);
router.post("/:subscriptionId/receipt", requireAuth, billingReceiptRateLimiter, retryMySubscriptionReceipt);
router.post("/orders", requireAuth, createOrder);
router.post("/orders/:subscriptionId/abandon", requireAuth, abandonOrder);
router.post("/verify", requireAuth, verifyPayment);
router.post("/cancel", requireAuth, cancelMySubscription);
router.post("/demo-payment", requireAuth, demoPayment);
export default router;

