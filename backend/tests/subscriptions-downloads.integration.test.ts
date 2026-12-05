import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  hasNoDisposablePostgresSetup,
  validateDisposablePostgresConfig,
  verifyDisposablePostgresIdentity,
  type DisposablePostgresIdentity,
} from "./helpers/accountSecurityDbSafety.js";

const suiteOptIn = "VIDORA_SUBSCRIPTIONS_DOWNLOADS_TEST_DB_DISPOSABLE";
const databaseSafetyOptions = {
  disposableMarker: suiteOptIn,
  databaseNamePrefix: "vidora_subscriptions_downloads_it_",
  suiteLabel: "subscriptions-downloads",
  dataDirectoryLabel: "subscriptions-downloads-it",
} as const;
const databaseSafety = validateDisposablePostgresConfig(process.env, databaseSafetyOptions);
const skipForMissingOptIn = !databaseSafety.ok && hasNoDisposablePostgresSetup(process.env, databaseSafetyOptions);
if (!databaseSafety.ok && !skipForMissingOptIn) {
  throw new Error(`Subscriptions/downloads integration tests blocked: ${databaseSafety.reason}`);
}

if (skipForMissingOptIn) {
  describe.skip("subscriptions/downloads disposable database setup", () => {
    it.skip("requires the explicit suite and global disposable-database opt-ins", () => {});
  });
}

const guardedDescribe: typeof describe = skipForMissingOptIn
  ? ((_: string, __: () => void) => {}) as typeof describe
  : describe;

let prisma = undefined as unknown as PrismaClient;
let SubscriptionPlan = undefined as unknown as typeof import("@prisma/client").SubscriptionPlan;
let SubscriptionStatus = undefined as unknown as typeof import("@prisma/client").SubscriptionStatus;
type SubscriptionService = typeof import("../src/services/subscription.service.js");
type DownloadService = typeof import("../src/services/download.service.js");
let applySubscriptionPlanChange = undefined as unknown as SubscriptionService["applySubscriptionPlanChange"];
let getCurrentSubscription = undefined as unknown as SubscriptionService["getCurrentSubscription"];
let expireSubscriptions = undefined as unknown as SubscriptionService["expireSubscriptions"];
let DownloadLimitError = undefined as unknown as DownloadService["DownloadLimitError"];
let getDownloadUsage = undefined as unknown as DownloadService["getDownloadUsage"];
let recordLessonDownload = undefined as unknown as DownloadService["recordLessonDownload"];

if (databaseSafety.ok) {
  const { default: verifiedPrisma } = await import("../src/config/prisma.js");
  try {
    await verifiedPrisma.$connect();
    const rows = await verifiedPrisma.$queryRaw<DisposablePostgresIdentity[]>`
      SELECT current_database() AS "databaseName",
             inet_server_addr()::text AS address,
             inet_server_port() AS port,
             current_setting('data_directory') AS "dataDirectory"
    `;
    const identityCheck = verifyDisposablePostgresIdentity(databaseSafety.config, rows[0]);
    if (!identityCheck.ok) throw new Error("Database identity mismatch.");
  } catch {
    await verifiedPrisma.$disconnect().catch(() => undefined);
    throw new Error("Subscriptions/downloads integration tests blocked: live PostgreSQL identity could not be verified. No test records were written.");
  }
  prisma = verifiedPrisma;
  const [prismaClient, subscriptionService, downloadService] = await Promise.all([
    import("@prisma/client"),
    import("../src/services/subscription.service.js"),
    import("../src/services/download.service.js"),
  ]);
  SubscriptionPlan = prismaClient.SubscriptionPlan;
  SubscriptionStatus = prismaClient.SubscriptionStatus;
  ({ applySubscriptionPlanChange, getCurrentSubscription, expireSubscriptions } = subscriptionService);
  ({ DownloadLimitError, getDownloadUsage, recordLessonDownload } = downloadService);
}

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let userId = "";
let courseId = "";
let lessonId = "";
let lessonIds: string[] = [];

function verifiedPayment(label: string) {
  const paymentSuffix = `${userId}-${label}-${Date.now()}`;
  return {
    razorpayOrderId: `order_${paymentSuffix}`,
    razorpayPaymentId: `pay_${paymentSuffix}`,
    invoiceNumber: `VID-${paymentSuffix.toUpperCase()}`,
  };
}

let originalAllowedHosts: string | undefined;

guardedDescribe("subscriptions and download quotas (database integration)", () => {
  beforeAll(async () => {
    originalAllowedHosts = process.env.DOWNLOAD_ALLOWED_HOSTS;
    // Allow the MDN sample video host used as test fixture media.
    process.env.DOWNLOAD_ALLOWED_HOSTS = "interactive-examples.mdn.mozilla.net";

    const user = await prisma.user.create({
      data: {
        name: "Quota Integration",
        username: `quota-${suffix}`,
        email: `quota-${suffix}@example.test`,
        passwordHash: "integration-test-only",
      },
    });
    userId = user.id;

    const course = await prisma.course.create({
      data: {
        title: `Quota integration ${suffix}`,
        description: "Temporary course fixture",
        category: "Testing",
        published: true,
        lessons: {
          create: Array.from({ length: 21 }, (_, index) => ({
            title: `Download fixture ${index + 1}`,
            position: index + 1,
            videoUrl:
              "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4",
          })),
        },
      },
      include: { lessons: true },
    });
    courseId = course.id;
    lessonIds = course.lessons.map((lesson) => lesson.id);
    lessonId = lessonIds[0];
    await prisma.enrollment.create({ data: { userId, courseId } });
  });

  afterAll(async () => {
    if (originalAllowedHosts === undefined) {
      delete process.env.DOWNLOAD_ALLOWED_HOSTS;
    } else {
      process.env.DOWNLOAD_ALLOWED_HOSTS = originalAllowedHosts;
    }
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    if (courseId) await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.$disconnect();
  });

  it.each([
    [SubscriptionPlan.FREE, 1],
    [SubscriptionPlan.BRONZE, 5],
    [SubscriptionPlan.SILVER, 15],
    [SubscriptionPlan.GOLD, null],
  ] as const)("reports the right daily quota for %s", async (plan, limit) => {
    await prisma.download.deleteMany({ where: { userId } });
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.user.update({ where: { id: userId }, data: { plan } });

    if (plan !== SubscriptionPlan.FREE) {
      const startedAt = new Date();
      const expiresAt = new Date(startedAt.getTime() + 30 * 86_400_000);
      await prisma.subscription.create({
        data: {
          userId,
          plan,
          status: SubscriptionStatus.ACTIVE,
          amountPaise: 19900,
          ...verifiedPayment(String(plan)),
          startedAt,
          expiresAt,
        },
      });
    }

    const usage = await getDownloadUsage(userId);
    expect(usage.plan).toBe(plan);
    expect(usage.limit).toBe(limit);
  });

  it.each([
    [SubscriptionPlan.FREE, 1],
    [SubscriptionPlan.BRONZE, 5],
    [SubscriptionPlan.SILVER, 15],
    [SubscriptionPlan.GOLD, 20],
  ] as const)("enforces the %s daily quota at its boundary", async (plan, allowed) => {
    await prisma.download.deleteMany({ where: { userId } });
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.user.update({ where: { id: userId }, data: { plan } });

    if (plan !== SubscriptionPlan.FREE) {
      const now = new Date();
      await prisma.subscription.create({
        data: {
          userId,
          plan,
          status: SubscriptionStatus.ACTIVE,
          amountPaise: 19900,
          ...verifiedPayment(String(plan)),
          startedAt: now,
          expiresAt: new Date(now.getTime() + 30 * 86_400_000),
        },
      });
    }

    for (let index = 0; index < allowed; index += 1) {
      await recordLessonDownload(userId, lessonIds[index]);
    }

    if (plan !== SubscriptionPlan.GOLD) {
      await expect(recordLessonDownload(userId, lessonIds[allowed])).rejects.toMatchObject({
        statusCode: 429,
      });
    } else {
      await recordLessonDownload(userId, lessonIds[allowed]);
    }

    expect((await getDownloadUsage(userId)).used).toBe(
      plan === SubscriptionPlan.GOLD ? allowed + 1 : allowed,
    );
  });

  it("reuses one daily authorization for repeated download and Range requests", async () => {
    await prisma.download.deleteMany({ where: { userId } });
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.user.update({ where: { id: userId }, data: { plan: SubscriptionPlan.FREE } });

    const first = await recordLessonDownload(userId, lessonId);
    const retry = await recordLessonDownload(userId, lessonId);
    const records = await prisma.download.findMany({ where: { userId, lessonId } });

    expect(first.duplicate).toBe(false);
    expect(retry.duplicate).toBe(true);
    expect(records).toHaveLength(1);
    expect((await getDownloadUsage(userId)).used).toBe(1);
  });

  it("prevents simultaneous downloads from exceeding the Bronze limit", async () => {
    await prisma.download.deleteMany({ where: { userId } });
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.user.update({
      where: { id: userId },
      data: { plan: SubscriptionPlan.BRONZE },
    });
    const now = new Date();
    await prisma.subscription.create({
      data: {
        userId,
        plan: SubscriptionPlan.BRONZE,
        status: SubscriptionStatus.ACTIVE,
        amountPaise: 19900,
        ...verifiedPayment("concurrent"),
        startedAt: now,
        expiresAt: new Date(now.getTime() + 30 * 86_400_000),
      },
    });

    const results = await Promise.allSettled(
      lessonIds.slice(0, 10).map((id) => recordLessonDownload(userId, id)),
    );
    const failures = results.filter((result) => result.status === "rejected");
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(5);
    expect(failures).toHaveLength(5);
    expect(
      failures.every(
        (result) =>
          result.status === "rejected" &&
          result.reason instanceof DownloadLimitError &&
          result.reason.statusCode === 429,
      ),
    ).toBe(true);
    expect((await getDownloadUsage(userId)).used).toBe(5);
  });

  it("expires stale access and resets the account to Free", async () => {
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.user.update({
      where: { id: userId },
      data: { plan: SubscriptionPlan.GOLD },
    });
    await prisma.subscription.create({
      data: {
        userId,
        plan: SubscriptionPlan.GOLD,
        status: SubscriptionStatus.ACTIVE,
        amountPaise: 69900,
        startedAt: new Date(Date.now() - 40 * 86_400_000),
        expiresAt: new Date(Date.now() - 10_000),
      },
    });

    // The scheduler must run first — getCurrentSubscription() is read-only.
    const expiryRun = await expireSubscriptions();
    expect(expiryRun.expiredCount).toBe(1);
    expect(expiryRun.expiredSubscriptions).toEqual([
      expect.objectContaining({ userId, plan: SubscriptionPlan.GOLD, expiresAt: expect.any(Date) }),
    ]);

    const current = await getCurrentSubscription(userId);
    expect(current.plan).toBe(SubscriptionPlan.FREE);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).plan,
    ).toBe(SubscriptionPlan.FREE);
    expect(
      (await prisma.subscription.findFirstOrThrow({ where: { userId } })).status,
    ).toBe(SubscriptionStatus.EXPIRED);

    const repeatedRun = await expireSubscriptions();
    expect(repeatedRun.expiredCount).toBe(0);
    expect(repeatedRun.expiredSubscriptions).toEqual([]);
  });

  it("keeps cancelled subscription access until its expiry", async () => {
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.user.update({
      where: { id: userId },
      data: { plan: SubscriptionPlan.GOLD },
    });
    const now = new Date();
    await prisma.subscription.create({
      data: {
        userId,
        plan: SubscriptionPlan.GOLD,
        status: SubscriptionStatus.CANCELLED,
        amountPaise: 69900,
        ...verifiedPayment("cancelled-gold"),
        startedAt: new Date(now.getTime() - 5 * 86_400_000),
        expiresAt: new Date(now.getTime() + 25 * 86_400_000),
        cancelledAt: now,
      },
    });

    expect((await getCurrentSubscription(userId)).plan).toBe(SubscriptionPlan.GOLD);
    expect((await getDownloadUsage(userId)).limit).toBeNull();
  });

  it("applies a paid plan change immediately and retires prior access", async () => {
    await prisma.subscription.deleteMany({ where: { userId } });
    const now = new Date();
    await prisma.user.update({
      where: { id: userId },
      data: { plan: SubscriptionPlan.BRONZE },
    });
    await prisma.subscription.create({
      data: {
        userId,
        plan: SubscriptionPlan.BRONZE,
        status: SubscriptionStatus.ACTIVE,
        amountPaise: 19900,
        ...verifiedPayment("active-bronze"),
        startedAt: now,
        expiresAt: new Date(now.getTime() + 30 * 86_400_000),
      },
    });

    await prisma.$transaction((tx) =>
      applySubscriptionPlanChange(tx, userId, SubscriptionPlan.SILVER, now),
    );
    const statuses = await prisma.subscription.findMany({
      where: { userId },
      select: { plan: true, status: true },
    });
    expect(statuses[0].status).toBe(SubscriptionStatus.EXPIRED);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).plan,
    ).toBe(SubscriptionPlan.SILVER);
  });
});
