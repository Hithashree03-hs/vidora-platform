
import cron from "node-cron";
import { expireSubscriptions } from "./subscription.service.js";

export function startSubscriptionScheduler(): void {
  // Run every day at 00:05 India Standard Time.
  cron.schedule(
    "5 0 * * *",
    async () => {
      try {
        const result = await expireSubscriptions();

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
