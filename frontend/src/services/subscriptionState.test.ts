import { describe, expect, it, vi } from "vitest";
import { getCurrentPlanAction, isCurrentSubscriptionSnapshot, persistSubscriptionPlan } from "./subscriptionState";

describe("subscription display state", () => {
  it("ignores an older current-plan response after a verified plan update", () => {
    expect(isCurrentSubscriptionSnapshot(2, 3)).toBe(false);
    expect(isCurrentSubscriptionSnapshot(3, 3)).toBe(true);
  });

  it("allows manual renewal of the current paid plan while keeping Free selected", () => {
    expect(getCurrentPlanAction("BRONZE", "BRONZE")).toEqual({ label: "Renew plan", disabled: false });
    expect(getCurrentPlanAction("FREE", "FREE")).toEqual({ label: "Current plan", disabled: true });
    expect(getCurrentPlanAction("SILVER", "BRONZE")).toEqual({ label: "Choose Plan", disabled: false });
  });

  it("persists the verified plan while preserving the signed-in session", () => {
    const storage = { setItem: vi.fn() };
    const auth = {
      token: "existing-session-token",
      user: { id: "user-1", name: "Learner", email: "learner@example.test", plan: "SILVER" },
      theme: "DARK" as const,
    };

    const updated = persistSubscriptionPlan(auth, "BRONZE", storage);

    expect(updated).toEqual({ ...auth, user: { ...auth.user, plan: "BRONZE" } });
    expect(storage.setItem).toHaveBeenCalledWith("vidora-auth", JSON.stringify(updated));
    expect(persistSubscriptionPlan(null, "BRONZE", storage)).toBeNull();
  });
});
