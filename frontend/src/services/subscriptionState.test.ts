import { describe, expect, it, vi } from "vitest";
import { isCurrentSubscriptionSnapshot, persistSubscriptionPlan } from "./subscriptionState";

describe("subscription display state", () => {
  it("ignores an older current-plan response after a verified plan update", () => {
    expect(isCurrentSubscriptionSnapshot(2, 3)).toBe(false);
    expect(isCurrentSubscriptionSnapshot(3, 3)).toBe(true);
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
