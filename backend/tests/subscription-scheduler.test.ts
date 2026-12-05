import { beforeEach, describe, expect, it, vi } from "vitest";

const { scheduleMock, userFindUniqueMock, lifecycleNotificationMock, expireSubscriptionsMock } = vi.hoisted(() => ({
  scheduleMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  lifecycleNotificationMock: vi.fn(),
  expireSubscriptionsMock: vi.fn(),
}));

vi.mock("node-cron", () => ({ default: { schedule: scheduleMock } }));
vi.mock("../src/config/prisma.js", () => ({ default: { user: { findUnique: userFindUniqueMock } } }));
vi.mock("../src/services/email.service.js", () => ({ sendSubscriptionLifecycleNotification: lifecycleNotificationMock }));
vi.mock("../src/services/subscription.service.js", () => ({ expireSubscriptions: expireSubscriptionsMock }));

import { startSubscriptionScheduler } from "../src/services/subscription.scheduler.js";

describe("subscription expiry scheduler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userFindUniqueMock.mockResolvedValue({ name: "Learner", email: "learner@example.test" });
    lifecycleNotificationMock.mockResolvedValue({ sent: true });
    expireSubscriptionsMock.mockResolvedValue({
      expiredCount: 1,
      expiredSubscriptions: [{ userId: "user-1", plan: "BRONZE", expiresAt: new Date("2026-12-01T00:00:00.000Z") }],
    });
  });

  it("sends an expiry notice only for rows expired by the scheduler", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    startSubscriptionScheduler();
    const task = scheduleMock.mock.calls[0][1] as () => Promise<void>;
    await task();

    expect(scheduleMock.mock.calls[0][2]).toMatchObject({ timezone: "Asia/Kolkata" });
    expect(userFindUniqueMock).toHaveBeenCalledWith({ where: { id: "user-1" }, select: { name: true, email: true } });
    expect(lifecycleNotificationMock).toHaveBeenCalledWith({
      name: "Learner", email: "learner@example.test", plan: "BRONZE", event: "EXPIRED",
      expiresAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    expect(log).toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
