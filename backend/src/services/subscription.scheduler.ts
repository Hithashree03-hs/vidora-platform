
import cron from "node-cron";
import prisma from "../config/prisma.js";
import { sendSubscriptionLifecycleNotification } from "./email.service.js";
import { expireSubscriptions } from "./subscription.service.js";

export function startSubscriptionScheduler(): void {
  // Run every day at 00:05 India Standard Time.
  cron.schedule(
    "5 0 * * *",
    async () => {
      try {
        const result = await expireSubscriptions();

        for (const subscription of result.expiredSubscriptions) {
          if (!subscription.expiresAt) continue;
          try {
            const user = await prisma.user.findUnique({
              where: { id: subscription.userId },
              select: { name: true, email: true },
            });
            if (!user) continue;
            const notification = await sendSubscriptionLifecycleNotification({
              ...user,
              plan: subscription.plan,
              event: "EXPIRED",
              expiresAt: subscription.expiresAt,
            });
            if (!notification.sent) console.error("[Subscription scheduler] Expiry email was not delivered.");
          } catch {
            console.error("[Subscription scheduler] Expiry email was not delivered.");
          }
        }

        console.log(
          `[Subscription scheduler] Expired subscriptions: ${result.expiredCount}`,
        );
      } catch (error) {
        console.error("[Subscription scheduler] Failed:", error);
      }
    },
    {
      timezone: "Asia/Kolkata",
    },
  );

  console.log("[Subscription scheduler] Scheduled for 00:05 IST daily.");
}
