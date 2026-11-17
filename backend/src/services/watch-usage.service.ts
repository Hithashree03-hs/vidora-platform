import type { Prisma } from "@prisma/client";
import prisma from "../config/prisma.js";
import { getIstDayStart, getPlanEntitlements } from "./plan-entitlements.js";

type WatchDb = typeof prisma | Prisma.TransactionClient;

export type WatchUsageSnapshot = {
  plan: string;
  watchedSeconds: number;
  limitSeconds: number | null;
  remainingSeconds: number | null;
  nextResetTime: string;
};

type WatchUsageRecord = {
  watchedSeconds: number;
  lastHeartbeatAt: Date | null;
  lastPositionSeconds: number | null;
};

export function getNextWatchResetTime(now = new Date()): Date {
  return new Date(getIstDayStart(now).getTime() + 24 * 60 * 60 * 1000);
}

export function createWatchUsageSnapshot(
  plan: string,
  record: WatchUsageRecord | null,
  now = new Date(),
): WatchUsageSnapshot {
  const limitSeconds = getPlanEntitlements(plan).dailyWatchSeconds;
  const watchedSeconds = record?.watchedSeconds ?? 0;
  return {
    plan,
    watchedSeconds,
    limitSeconds,
    remainingSeconds: limitSeconds === null ? null : Math.max(0, limitSeconds - watchedSeconds),
    nextResetTime: getNextWatchResetTime(now).toISOString(),
  };
}

export function getWatchSecondsToCredit(
  previous: WatchUsageRecord | null,
  positionSeconds: number,
  now: Date,
): number {
  if (!previous?.lastHeartbeatAt || previous.lastPositionSeconds === null) return 0;
  const elapsedMs = now.getTime() - previous.lastHeartbeatAt.getTime();
  if (elapsedMs <= 0 || elapsedMs > 30_000 || positionSeconds <= previous.lastPositionSeconds) return 0;
  return Math.min(15, Math.floor(elapsedMs / 1_000));
}

export async function getWatchUsageForUser(
  userId: string,
  plan: string,
  db: WatchDb = prisma,
  now = new Date(),
): Promise<WatchUsageSnapshot> {
  const dayStart = getIstDayStart(now);
  const record = await db.dailyWatchUsage.findUnique({
    where: { userId_dayStart: { userId, dayStart } },
    select: { watchedSeconds: true, lastHeartbeatAt: true, lastPositionSeconds: true },
  });
  return createWatchUsageSnapshot(plan, record, now);
}

export async function recordWatchActivity(
  userId: string,
  plan: string,
  positionSeconds: number,
  now = new Date(),
): Promise<WatchUsageSnapshot> {
  const dayStart = getIstDayStart(now);
  const dayKey = dayStart.toISOString();
  const limitSeconds = getPlanEntitlements(plan).dailyWatchSeconds;
  const position = Math.max(0, Math.floor(positionSeconds));

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${dayKey}))::text`;
    const previous = await tx.dailyWatchUsage.findUnique({
      where: { userId_dayStart: { userId, dayStart } },
      select: { watchedSeconds: true, lastHeartbeatAt: true, lastPositionSeconds: true },
    });
    const creditedSeconds = getWatchSecondsToCredit(previous, position, now);
    const nextWatchedSeconds = limitSeconds === null
      ? (previous?.watchedSeconds ?? 0) + creditedSeconds
      : Math.min(limitSeconds, (previous?.watchedSeconds ?? 0) + creditedSeconds);
    const record = await tx.dailyWatchUsage.upsert({
      where: { userId_dayStart: { userId, dayStart } },
      create: { userId, dayStart, watchedSeconds: nextWatchedSeconds, lastHeartbeatAt: now, lastPositionSeconds: position },
      update: { watchedSeconds: nextWatchedSeconds, lastHeartbeatAt: now, lastPositionSeconds: position },
      select: { watchedSeconds: true, lastHeartbeatAt: true, lastPositionSeconds: true },
    });
    return createWatchUsageSnapshot(plan, record, now);
  });
}

