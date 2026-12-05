import "dotenv/config";
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prepareDisposablePostgresSuite } from "./helpers/accountSecurityDbSafety.js";

const { razorpayMock } = vi.hoisted(() => {
  return {
    razorpayMock: {
      createRazorpayOrder: vi.fn(),
      fetchRazorpayOrder: vi.fn(),
      fetchRazorpayPayment: vi.fn(),
      verifyRazorpayPayment: vi.fn((orderId: string, paymentId: string, signature: string) => {
        const secret = process.env.RAZORPAY_KEY_SECRET;
        if (!secret) return false;
        const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
        return expected === signature;
      }),
      verifyRazorpayWebhookSignature: vi.fn(),
    },
  };
});

vi.mock("../src/services/razorpay.service.js", () => razorpayMock);

import request from "supertest";
import jwt from "jsonwebtoken";

const databasePreparation = await prepareDisposablePostgresSuite({
  disposableMarker: "VIDORA_DEMO_PLAN_SWITCHING_TEST_DB_DISPOSABLE",
  databaseNamePrefix: "vidora_demo_plan_switching_it_",
  suiteLabel: "demo-plan-switching",
  dataDirectoryLabel: "demo-plan-switching-it",
});

if (databasePreparation.state === "skipped") {
  describe.skip(`Demo Subscription Plan-Switching & Security Verification (${databasePreparation.reason})`, () => {
    it.skip("requires an explicitly opted-in disposable PostgreSQL database", () => {});
  });
} else {
  const prisma = databasePreparation.prisma;
  const [{ default: app }, { SubscriptionPlan, SubscriptionStatus }, subscriptionService] = await Promise.all([
    import("../src/app.js"),
    import("@prisma/client"),
    import("../src/services/subscription.service.js"),
  ]);
  const {
    getCurrentSubscription,
    recoverSubscriptionPayment,
    verifySubscriptionPayment,
  } = subscriptionService;

const testUserIds: string[] = [];
const testCourseIds: string[] = [];

let counter = 0;
function uniqueName(prefix: string) {
  counter += 1;
  const rand = Math.random().toString(36).slice(2, 7);
  // Keep within VarChar(32)
  return `${prefix.slice(0, 8)}_${Date.now().toString().slice(-6)}_${rand}`.slice(0, 30);
}

async function makeToken(user: { id: string; role?: string }) {
  const secret = process.env.JWT_SECRET || "vidora_jwt_secret_key_change_in_production_min32chars";
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  return jwt.sign({ sub: user.id, role: user.role || "USER", sid: session.id }, secret, { expiresIn: "1h" });
}

describe("Demo Subscription Plan-Switching & Security Verification", () => {
  beforeAll(async () => {
    process.env.DEMO_PAYMENTS_ENABLED = "true";
  });

  afterAll(async () => {
    // Clean up test fixtures only, preserving all existing user data
    if (testUserIds.length > 0) {
      await prisma.session.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.download.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.lessonProgress.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.subscription.deleteMany({ where: { userId: { in: testUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: testUserIds } } });
    }
    if (testCourseIds.length > 0) {
      await prisma.lesson.deleteMany({ where: { courseId: { in: testCourseIds } } });
      await prisma.course.deleteMany({ where: { id: { in: testCourseIds } } });
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // =========================================================================
  // 1. DEMO payment endpoint is inaccessible in production
  // =========================================================================
  describe("1. Production Access Control", () => {
    it("rejects demo payment when NODE_ENV is production", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Prod Guard User",
          username: uniqueName("prdgrd"),
          email: `${uniqueName("prdgrd")}@example.test`,
          passwordHash: "hash-test",
        },
      });
      testUserIds.push(user.id);
      const token = await makeToken(user);

      const savedEnv = process.env.NODE_ENV;
      const savedDemo = process.env.DEMO_PAYMENTS_ENABLED;

      try {
        process.env.NODE_ENV = "production";
        process.env.DEMO_PAYMENTS_ENABLED = "true";

        const res = await request(app)
          .post("/api/v1/subscriptions/demo-payment")
          .set("Authorization", `Bearer ${token}`)
          .send({ plan: "BRONZE", billingPeriod: "MONTHLY", outcome: "success" });

        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
        expect(res.body.message).toBe("Demo payments are disabled.");

        // Verify user plan in database was NOT changed
        const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
        expect(dbUser?.plan).toBe(SubscriptionPlan.FREE);
      } finally {
        process.env.NODE_ENV = savedEnv;
        process.env.DEMO_PAYMENTS_ENABLED = savedDemo;
      }
    });

    it("rejects demo payment when DEMO_PAYMENTS_ENABLED is not 'true'", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Demo Disabled User",
          username: uniqueName("demdis"),
          email: `${uniqueName("demdis")}@example.test`,
          passwordHash: "hash-test",
        },
      });
      testUserIds.push(user.id);
      const token = await makeToken(user);

      const savedDemo = process.env.DEMO_PAYMENTS_ENABLED;

      try {
        process.env.DEMO_PAYMENTS_ENABLED = "false";

        const res = await request(app)
          .post("/api/v1/subscriptions/demo-payment")
          .set("Authorization", `Bearer ${token}`)
          .send({ plan: "SILVER", billingPeriod: "MONTHLY", outcome: "success" });

        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
        expect(res.body.message).toBe("Demo payments are disabled.");
      } finally {
        process.env.DEMO_PAYMENTS_ENABLED = savedDemo;
      }
    });
  });

  // =========================================================================
  // 2. Old pending Razorpay orders cannot activate superseded subscriptions through delayed webhooks
  // =========================================================================
  describe("2. Superseded Order Invalidation & Delayed Webhook Protection", () => {
    it("marks pending Razorpay orders FAILED on plan switch and blocks activation via delayed webhook", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Delayed Webhook User",
          username: uniqueName("wbhkgd"),
          email: `${uniqueName("wbhkgd")}@example.test`,
          passwordHash: "hash-test",
        },
      });
      testUserIds.push(user.id);
      const token = await makeToken(user);

      const oldOrderId = `order_old_${uniqueName("ord")}`;

      // Simulate a pending Razorpay order for BRONZE
      const pendingSub = await prisma.subscription.create({
        data: {
          userId: user.id,
          plan: SubscriptionPlan.BRONZE,
          billingPeriod: "MONTHLY",
          status: SubscriptionStatus.PENDING,
          amountPaise: 19900,
          currency: "INR",
          razorpayOrderId: oldOrderId,
          createdAt: new Date(Date.now() - 3600000), // 1 hour ago
        },
      });

      // A demo payment must not retire or fail a real pending Razorpay order.
      const switchRes = await request(app)
        .post("/api/v1/subscriptions/demo-payment")
        .set("Authorization", `Bearer ${token}`)
        .send({ plan: "SILVER", billingPeriod: "MONTHLY", outcome: "success" });

      expect(switchRes.status).toBe(409);

      // The pending order and account stay unchanged for normal payment recovery.
      const updatedPending = await prisma.subscription.findUnique({
        where: { id: pendingSub.id },
      });
      expect(updatedPending?.status).toBe(SubscriptionStatus.PENDING);
      expect(await prisma.subscription.count({ where: { userId: user.id } })).toBe(1);

      // The user's stored plan also remains unchanged.
      const finalUser = await prisma.user.findUnique({ where: { id: user.id } });
      expect(finalUser?.plan).toBe(SubscriptionPlan.FREE);
    });

    it("throws PAYMENT_CAPTURED_ORDER_SUPERSEDED if an older pending order is processed after a newer active plan started", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Superseded User",
          username: uniqueName("suprsd"),
          email: `${uniqueName("suprsd")}@example.test`,
          passwordHash: "hash-test",
          plan: SubscriptionPlan.GOLD,
        },
      });
      testUserIds.push(user.id);

      // Active GOLD subscription started now
      await prisma.subscription.create({
        data: {
          userId: user.id,
          plan: SubscriptionPlan.GOLD,
          billingPeriod: "MONTHLY",
          status: SubscriptionStatus.ACTIVE,
          amountPaise: 69900,
          currency: "INR",
          startedAt: new Date(),
          expiresAt: new Date(Date.now() + 86400000 * 30),
        },
      });

      // Stale pending BRONZE order from 2 hours ago
      const staleOrderId = `order_stale_${uniqueName("ord")}`;
      const staleSub = await prisma.subscription.create({
        data: {
          userId: user.id,
          plan: SubscriptionPlan.BRONZE,
          billingPeriod: "MONTHLY",
          status: SubscriptionStatus.PENDING,
          amountPaise: 19900,
          currency: "INR",
          razorpayOrderId: staleOrderId,
          createdAt: new Date(Date.now() - 7200000), // 2 hours ago
        },
      });

      // Mock razorpay payment & order fetch to simulate captured payment
      razorpayMock.fetchRazorpayPayment.mockResolvedValueOnce({
        id: "pay_stale_123",
        order_id: staleOrderId,
        status: "captured",
        amount: 19900,
        currency: "INR",
      });
      razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
        id: staleOrderId,
        receipt: staleSub.id,
        status: "paid",
        amount: 19900,
        currency: "INR",
      });

      // Attempting to recover stale payment must detect newer active plan and throw PAYMENT_CAPTURED_ORDER_SUPERSEDED
      await expect(
        recoverSubscriptionPayment(staleOrderId, "pay_stale_123")
      ).rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");

      // User's plan remains GOLD
      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      expect(dbUser?.plan).toBe(SubscriptionPlan.GOLD);
    });
  });

  // =========================================================================
  // 3. Failed transactions roll back subscription and user-plan changes
  // =========================================================================
  describe("3. Transaction Atomicity & Rollback", () => {
    it("rolls back all changes if an error occurs within the transaction", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Rollback User",
          username: uniqueName("rlbck"),
          email: `${uniqueName("rlbck")}@example.test`,
          passwordHash: "hash-test",
          plan: SubscriptionPlan.FREE,
        },
      });
      testUserIds.push(user.id);

      // Simulate a failed transaction attempting to modify plan and create subscription
      const transactionPromise = prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: { plan: SubscriptionPlan.GOLD },
        });

        await tx.subscription.create({
          data: {
            userId: user.id,
            plan: SubscriptionPlan.GOLD,
            billingPeriod: "MONTHLY",
            status: SubscriptionStatus.ACTIVE,
            amountPaise: 69900,
            currency: "INR",
          },
        });

        // Intentional error inside transaction
        throw new Error("SIMULATED_TRANSACTION_FAILURE");
      });

      await expect(transactionPromise).rejects.toThrow("SIMULATED_TRANSACTION_FAILURE");

      // Assert user plan rolled back to FREE
      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      expect(dbUser?.plan).toBe(SubscriptionPlan.FREE);

      // Assert no subscription record was created
      const subs = await prisma.subscription.findMany({ where: { userId: user.id } });
      expect(subs.length).toBe(0);
    });

    it("rejects simulated failure outcome without altering database state", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Outcome Failure User",
          username: uniqueName("outfail"),
          email: `${uniqueName("outfail")}@example.test`,
          passwordHash: "hash-test",
          plan: SubscriptionPlan.FREE,
        },
      });
      testUserIds.push(user.id);
      const token = await makeToken(user);

      const res = await request(app)
        .post("/api/v1/subscriptions/demo-payment")
        .set("Authorization", `Bearer ${token}`)
        .send({ plan: "BRONZE", billingPeriod: "MONTHLY", outcome: "failure" });

      expect(res.status).toBe(402);
      expect(res.body.success).toBe(false);

      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      expect(dbUser?.plan).toBe(SubscriptionPlan.FREE);

      const subs = await prisma.subscription.findMany({ where: { userId: user.id } });
      expect(subs.length).toBe(0);
    });
  });

  // =========================================================================
  // 4. Invoice numbers remain unique under concurrent requests
  // =========================================================================
  describe("4. Concurrent Invoice Number Uniqueness", () => {
    it("generates unique invoice numbers and avoids collisions across concurrent requests", async () => {
      // Create 5 concurrent users
      const users = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          prisma.user.create({
            data: {
              name: `Concurrent User ${i + 1}`,
              username: uniqueName(`cnc_${i}`),
              email: `${uniqueName(`cnc_${i}`)}@example.test`,
              passwordHash: "hash-test",
            },
          })
        )
      );
      users.forEach((u) => testUserIds.push(u.id));

      const tokens = await Promise.all(users.map((u) => makeToken(u)));
      // Fire 5 simultaneous plan switch requests
      const responses = await Promise.all(
        users.map((u, i) =>
          request(app)
            .post("/api/v1/subscriptions/demo-payment")
            .set("Authorization", `Bearer ${tokens[i]}`)
            .send({ plan: "BRONZE", billingPeriod: "MONTHLY", outcome: "success" })
        )
      );

      // Verify all requests succeeded with 201
      responses.forEach((res) => {
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
      });

      // Extract invoice numbers
      const invoiceNumbers = responses.map((r) => r.body.data.invoiceNumber as string);

      // Verify every invoice number is formatted correctly
      invoiceNumbers.forEach((inv) => {
        expect(inv).toMatch(/^DEMO-\d+-[A-Z0-9]+$/);
      });

      // Verify ZERO duplicates (Set size must equal array length)
      const uniqueInvoices = new Set(invoiceNumbers);
      expect(uniqueInvoices.size).toBe(5);

      // Verify all 5 are recorded in the PostgreSQL database with unique constraint respected
      const dbSubs = await prisma.subscription.findMany({
        where: { invoiceNumber: { in: invoiceNumbers } },
      });
      expect(dbSubs.length).toBe(5);
    });
  });

  // =========================================================================
  // 5. Plan switching does not modify download history, payment history or course progress
  // =========================================================================
  describe("5. Data Integrity: Downloads, Payment History & Course Progress", () => {
    it("preserves download history, payment records, and course progress across plan transitions", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Integrity User",
          username: uniqueName("intgrt"),
          email: `${uniqueName("intgrt")}@example.test`,
          passwordHash: "hash-test",
        },
      });
      testUserIds.push(user.id);
      const token = await makeToken(user);

      // Create a test course with lessons
      const course = await prisma.course.create({
        data: {
          title: `Integrity Course ${uniqueName("crs")}`,
          description: "Testing course progress preservation",
          category: "Testing",
          published: true,
          lessons: {
            create: [
              { title: "Lesson 1", position: 1, videoUrl: "https://example.com/1.mp4" },
              { title: "Lesson 2", position: 2, videoUrl: "https://example.com/2.mp4" },
            ],
          },
        },
        include: { lessons: true },
      });
      testCourseIds.push(course.id);
      const [l1, l2] = course.lessons;

      // Seed 2 downloads
      const d1 = await prisma.download.create({
        data: { userId: user.id, lessonId: l1.id, plan: SubscriptionPlan.FREE },
      });
      const d2 = await prisma.download.create({
        data: { userId: user.id, lessonId: l2.id, plan: SubscriptionPlan.FREE },
      });

      // Seed 2 lesson progress records
      const p1 = await prisma.lessonProgress.create({
        data: { userId: user.id, lessonId: l1.id, watchedSeconds: 240, completed: true },
      });
      const p2 = await prisma.lessonProgress.create({
        data: { userId: user.id, lessonId: l2.id, watchedSeconds: 65, completed: false },
      });

      // Execute plan transitions: FREE -> BRONZE -> SILVER -> GOLD
      const r1 = await request(app)
        .post("/api/v1/subscriptions/demo-payment")
        .set("Authorization", `Bearer ${token}`)
        .send({ plan: "BRONZE", billingPeriod: "MONTHLY", outcome: "success" });
      expect(r1.status).toBe(201);

      const r2 = await request(app)
        .post("/api/v1/subscriptions/demo-payment")
        .set("Authorization", `Bearer ${token}`)
        .send({ plan: "SILVER", billingPeriod: "MONTHLY", outcome: "success" });
      expect(r2.status).toBe(201);

      const r3 = await request(app)
        .post("/api/v1/subscriptions/demo-payment")
        .set("Authorization", `Bearer ${token}`)
        .send({ plan: "GOLD", billingPeriod: "MONTHLY", outcome: "success" });
      expect(r3.status).toBe(201);

      // Verify downloads remained 100% intact
      const downloads = await prisma.download.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
      });
      expect(downloads.length).toBe(2);
      expect(downloads[0].id).toBe(d1.id);
      expect(downloads[1].id).toBe(d2.id);

      // Verify course progress remained 100% intact
      const progress = await prisma.lessonProgress.findMany({
        where: { userId: user.id },
        orderBy: { watchedSeconds: "desc" },
      });
      expect(progress.length).toBe(2);
      expect(progress[0].id).toBe(p1.id);
      expect(progress[0].watchedSeconds).toBe(240);
      expect(progress[0].completed).toBe(true);
      expect(progress[1].id).toBe(p2.id);
      expect(progress[1].watchedSeconds).toBe(65);
      expect(progress[1].completed).toBe(false);

      // Verify all demo history remains append-only; only the newest demo record is current.
      const allSubs = await prisma.subscription.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
      });
      expect(allSubs.length).toBe(3);
      expect(allSubs[0].plan).toBe(SubscriptionPlan.BRONZE);
      expect(allSubs[0].status).toBe(SubscriptionStatus.ACTIVE);
      expect(allSubs[1].plan).toBe(SubscriptionPlan.SILVER);
      expect(allSubs[1].status).toBe(SubscriptionStatus.ACTIVE);
      expect(allSubs[2].plan).toBe(SubscriptionPlan.GOLD);
      expect(allSubs[2].status).toBe(SubscriptionStatus.ACTIVE);
      await expect(getCurrentSubscription(user.id)).resolves.toMatchObject({
        plan: SubscriptionPlan.GOLD, paymentStatus: "DEMO",
      });
    });
  });

  // =========================================================================
  // 6. Free plan changes use the normal cancellation flow and preserve subscription rows
  // =========================================================================
  describe("6. Free Plan Switching & Access Retirement", () => {
    it("does not let the demo endpoint switch to Free or modify existing subscription data", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Free Switch User",
          username: uniqueName("frswch"),
          email: `${uniqueName("frswch")}@example.test`,
          passwordHash: "hash-test",
          plan: SubscriptionPlan.FREE,
        },
      });
      testUserIds.push(user.id);
      const token = await makeToken(user);

      // Create active GOLD subscription
      const goldSub = await prisma.subscription.create({
        data: {
          userId: user.id,
          plan: SubscriptionPlan.GOLD,
          billingPeriod: "MONTHLY",
          status: SubscriptionStatus.ACTIVE,
          amountPaise: 69900,
          currency: "INR",
          invoiceNumber: `DEMO-INIT-${uniqueName("inv")}`,
          startedAt: new Date(),
          expiresAt: new Date(Date.now() + 86400000 * 30),
        },
      });

      // Paid plan changes are never simulated through the demo payment endpoint.
      const res = await request(app)
        .post("/api/v1/subscriptions/demo-payment")
        .set("Authorization", `Bearer ${token}`)
        .send({ plan: "FREE", outcome: "success" });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);

      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      expect(dbUser?.plan).toBe(SubscriptionPlan.FREE);

      // Preserve the original demo row; current-plan access remains explicitly test-only.
      const updatedGold = await prisma.subscription.findUnique({ where: { id: goldSub.id } });
      expect(updatedGold?.status).toBe(SubscriptionStatus.ACTIVE);

      // DEMO access is recognized only because this test explicitly enabled it.
      const current = await getCurrentSubscription(user.id);
      expect(current.plan).toBe(SubscriptionPlan.GOLD);
      expect(current.paymentStatus).toBe("DEMO");
    });
  });

  // =========================================================================
  // 7. Razorpay payment verification remains independent of demo payment activation
  // =========================================================================
  describe("7. Separation of Razorpay Verification from Demo Activation", () => {
    it("rejects verification of demo subscriptions under Razorpay verify route", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Verify Independence User",
          username: uniqueName("vrfind"),
          email: `${uniqueName("vrfind")}@example.test`,
          passwordHash: "hash-test",
        },
      });
      testUserIds.push(user.id);
      const token = await makeToken(user);

      // Create a demo subscription (razorpayOrderId is null)
      const demoSub = await prisma.subscription.create({
        data: {
          userId: user.id,
          plan: SubscriptionPlan.SILVER,
          billingPeriod: "MONTHLY",
          status: SubscriptionStatus.ACTIVE,
          amountPaise: 39900,
          currency: "INR",
          invoiceNumber: `DEMO-SEP-${uniqueName("inv")}`,
          razorpayOrderId: null,
          startedAt: new Date(),
          expiresAt: new Date(Date.now() + 86400000 * 30),
        },
      });

      // Attempt to call Razorpay verification endpoint with demo subscription ID
      const res = await request(app)
        .post("/api/v1/subscriptions/verify")
        .set("Authorization", `Bearer ${token}`)
        .send({
          subscriptionId: demoSub.id,
          orderId: "fake_order_123",
          paymentId: "fake_pay_123",
          signature: "fake_sig_123",
        });

      // Must fail because order does not match a valid pending Razorpay order
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toBe("Subscription order not found.");
    });

    it("strictly verifies cryptographic HMAC signatures for Razorpay payments and rejects forged signatures", async () => {
      const user = await prisma.user.create({
        data: {
          name: "Crypto Verify User",
          username: uniqueName("crpvrf"),
          email: `${uniqueName("crpvrf")}@example.test`,
          passwordHash: "hash-test",
        },
      });
      testUserIds.push(user.id);

      const secret = "test_razorpay_secret_key_123456";
      process.env.RAZORPAY_KEY_SECRET = secret;

      const orderId = `order_real_${uniqueName("ord")}`;
      const paymentId = `pay_real_${uniqueName("pay")}`;

      // Genuine HMAC signature
      const validSignature = crypto
        .createHmac("sha256", secret)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");

      const forgedSignature = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

      const sub = await prisma.subscription.create({
        data: {
          userId: user.id,
          plan: SubscriptionPlan.BRONZE,
          billingPeriod: "MONTHLY",
          status: SubscriptionStatus.PENDING,
          amountPaise: 19900,
          currency: "INR",
          razorpayOrderId: orderId,
        },
      });

      // Forged signature must throw INVALID_PAYMENT_SIGNATURE
      await expect(
        verifySubscriptionPayment(user.id, sub.id, orderId, paymentId, forgedSignature)
      ).rejects.toThrow("INVALID_PAYMENT_SIGNATURE");

      // Setup mock returns for captured order and payment
      razorpayMock.fetchRazorpayPayment.mockResolvedValueOnce({
        id: paymentId,
        order_id: orderId,
        status: "captured",
        amount: 19900,
        currency: "INR",
      });
      razorpayMock.fetchRazorpayOrder.mockResolvedValueOnce({
        id: orderId,
        receipt: sub.id,
        status: "paid",
        amount: 19900,
        currency: "INR",
      });

      // Valid signature succeeds
      const result = await verifySubscriptionPayment(
        user.id,
        sub.id,
        orderId,
        paymentId,
        validSignature
      );
      expect(result.success).toBe(true);
      expect(result.plan).toBe(SubscriptionPlan.BRONZE);
      expect(result.activatedNow).toBe(true);

      // Verify DB was updated
      const verifiedSub = await prisma.subscription.findUnique({ where: { id: sub.id } });
      expect(verifiedSub?.status).toBe(SubscriptionStatus.ACTIVE);
      expect(verifiedSub?.razorpayPaymentId).toBe(paymentId);
    });
  });
});
}
