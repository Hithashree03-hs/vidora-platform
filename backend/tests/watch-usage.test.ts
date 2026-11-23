import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { txMock, prismaMock } = vi.hoisted(() => ({
  txMock: {
    $queryRaw: vi.fn(),
    dailyWatchUsage: { findUnique: vi.fn(), upsert: vi.fn() },
  },
  prismaMock: { $transaction: vi.fn() },
}));

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  createWatchUsageSnapshot,
  getNextWatchResetTime,
  getWatchSecondsToCredit,
  recordWatchActivity,
} from "../src/services/watch-usage.service.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  txMock.$queryRaw.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation((callback: (tx: typeof txMock) => Promise<unknown>) => callback(txMock));
  txMock.dailyWatchUsage.findUnique.mockResolvedValue(null);
  txMock.dailyWatchUsage.upsert.mockImplementation((args: { create: { watchedSeconds: number; lastHeartbeatAt: Date; lastPositionSeconds: number } }) => Promise.resolve(args.create));
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.DAILY_WATCH_MINUTES_FREE;
});

describe("daily watch usage", () => {
  it("resets usage at midnight IST", () => {
    const now = new Date("2026-10-22T18:29:00.000Z");
    expect(getNextWatchResetTime(now).toISOString()).toBe("2026-10-22T18:30:00.000Z");
  });

  it("credits active playback time only when progress advances during a fresh heartbeat", () => {
    const now = new Date("2026-10-22T12:00:10.000Z");
    const previous = { watchedSeconds: 20, lastHeartbeatAt: new Date("2026-10-22T12:00:00.000Z"), lastPositionSeconds: 100 };
    expect(getWatchSecondsToCredit(previous, 110, now)).toBe(10);
    expect(getWatchSecondsToCredit(previous, 100, now)).toBe(0);
    expect(getWatchSecondsToCredit({ ...previous, lastHeartbeatAt: new Date("2026-10-22T11:59:30.000Z") }, 110, now)).toBe(0);
  });

  it("serializes and clamps watch usage at the configured daily limit", async () => {
    process.env.DAILY_WATCH_MINUTES_FREE = "1";
    const now = new Date("2026-10-22T12:00:10.000Z");
    txMock.dailyWatchUsage.findUnique.mockResolvedValue({
      watchedSeconds: 55,
      lastHeartbeatAt: new Date("2026-10-22T12:00:00.000Z"),
      lastPositionSeconds: 100,
    });
    txMock.dailyWatchUsage.upsert.mockResolvedValue({
      watchedSeconds: 60,
      lastHeartbeatAt: now,
      lastPositionSeconds: 110,
    });

    const result = await recordWatchActivity("user-1", "FREE", 110, now);

    expect(txMock.$queryRaw).toHaveBeenCalledOnce();
    expect(txMock.dailyWatchUsage.upsert).toHaveBeenCalledOnce();
    expect(txMock.dailyWatchUsage.upsert.mock.calls[0][0].create.watchedSeconds).toBe(60);
    expect(result).toMatchObject({ plan: "FREE", watchedSeconds: 60, limitSeconds: 60, remainingSeconds: 0 });
  });

  it("reports unlimited plans without a progress bar quota", () => {
    expect(createWatchUsageSnapshot("GOLD", null, new Date("2026-10-22T12:00:00.000Z"))).toMatchObject({
      watchedSeconds: 0,
      limitSeconds: null,
      remainingSeconds: null,
    });
  });
});
