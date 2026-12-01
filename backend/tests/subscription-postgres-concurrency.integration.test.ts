import { randomUUID } from "node:crypto";
import { isAbsolute, normalize, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { PrismaClient, BillingPeriod, SubscriptionPlan, SubscriptionStatus } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const razorpayMocks = vi.hoisted(() => ({
  createRazorpayOrder: vi.fn(),
  fetchRazorpayOrder: vi.fn(),
  fetchRazorpayOrderPayments: vi.fn(),
  fetchRazorpayPayment: vi.fn(),
  verifyRazorpayPayment: vi.fn(),
}));

vi.mock("../src/services/razorpay.service.js", () => razorpayMocks);

type OrderSnapshot = {
  id: string;
  receipt: string;
  amount: number;
  amount_paid: number;
  currency: string;
  status: "created" | "attempted" | "paid";
  attempts: number;
};

type PaymentSnapshot = {
  id: string;
  order_id: string;
  status: "captured";
  amount: number;
  currency: string;
};

type SubscriptionService = typeof import("../src/services/subscription.service.js");

const providerOrders = new Map<string, OrderSnapshot>();
const providerPayments = new Map<string, PaymentSnapshot>();
const testUserIds: string[] = [];
// DATABASE_URL may be auto-loaded from backend/.env by the test runner. It is
// deliberately not enough to enable these tests without the explicit test-only
// database identity fields supplied by the isolated-cluster runner.
const postgresIdentityEnv = [
  process.env.VIDORA_PG_TEST_DB,
  process.env.VIDORA_PG_TEST_PORT,
  process.env.VIDORA_PG_TEST_DATA_DIR,
];
const noPostgresIdentityProvided = postgresIdentityEnv.every((value) => !value);
const describePostgres = noPostgresIdentityProvided ? describe.skip : describe;
let prisma: PrismaClient | undefined;
let observer: PrismaClient | undefined;
let blocker: PrismaClient | undefined;
let subscriptions: SubscriptionService;
let testUrl = "";
let testDbName = "";
let testPort = 0;
let testDataDir = "";

function deferred<T = void>() {
  let resolvePromise!: (value: T | PromiseLike<T>) => void;
  let rejectPromise!: (cause: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

async function withWatchdog<T>(promise: Promise<T>, label: string, timeoutMs = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms.`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function makeOrder(receipt: string, amount: number, id = `order_it_${randomUUID().replace(/-/gu, "")}`): OrderSnapshot {
  const order = {
    id,
    receipt,
    amount,
    amount_paid: 0,
    currency: "INR",
    status: "created" as const,
    attempts: 0,
  };
  providerOrders.set(id, order);
  return order;
}

function markCaptured(orderId: string, paymentId: string): PaymentSnapshot {
  const order = providerOrders.get(orderId);
  if (!order) throw new Error(`Missing test provider order ${orderId}.`);
  providerOrders.set(orderId, { ...order, status: "paid", attempts: Math.max(1, order.attempts), amount_paid: order.amount });
  const payment = {
    id: paymentId,
    order_id: orderId,
    status: "captured" as const,
    amount: order.amount,
    currency: order.currency,
  };
  providerPayments.set(paymentId, payment);
  return payment;
}

async function createUser(label: string) {
  if (!prisma) throw new Error("Test Prisma client is not ready.");
  const suffix = randomUUID().replace(/-/gu, "");
  const user = await prisma.user.create({
    data: {
      name: `Postgres concurrency ${label}`,
      username: `pg-${suffix.slice(0, 22)}`,
      email: `pg-${suffix}@example.test`,
      passwordHash: "integration-test-only",
    },
  });
  testUserIds.push(user.id);
  return user;
}

async function createStoredOrder(
  userId: string,
  plan: SubscriptionPlan,
  status: SubscriptionStatus,
  createdAt = new Date(Date.now() - 5_000),
) {
  if (!prisma) throw new Error("Test Prisma client is not ready.");
  const amountPaise = plan === SubscriptionPlan.SILVER ? 39900 : 19900;
  const subscription = await prisma.subscription.create({
    data: {
      userId,
      plan,
      billingPeriod: BillingPeriod.MONTHLY,
      status,
      amountPaise,
      currency: "INR",
      createdAt,
    },
  });
  const order = makeOrder(subscription.id, amountPaise);
  const updated = await prisma.subscription.update({
    where: { id: subscription.id },
    data: { razorpayOrderId: order.id },
  });
  return { ...updated, order };
}

function setVerificationOrderSequence(orderId: string, paidFirst: boolean) {
  let calls = 0;
  const storedPaid = providerOrders.get(orderId);
  if (!storedPaid) throw new Error(`Missing sequence order ${orderId}.`);
  const staleCreated = { ...storedPaid, status: "created" as const, attempts: 0, amount_paid: 0 };
  razorpayMocks.fetchRazorpayOrder.mockImplementation(async (requestedOrderId: string) => {
    if (requestedOrderId !== orderId) {
      const requested = providerOrders.get(requestedOrderId);
      if (!requested) throw new Error(`Unknown test provider order ${requestedOrderId}.`);
      return { ...requested };
    }
    calls += 1;
    if (paidFirst && calls === 1) return { ...storedPaid };
    if (calls === (paidFirst ? 2 : 1)) return { ...staleCreated };
    return { ...providerOrders.get(orderId)! };
  });
}

async function waitForDatabaseLockWaiter(ownerPid: number, timeoutMs = 8_000): Promise<number> {
  if (!observer) throw new Error("Observer Prisma client is not ready.");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await observer.$queryRaw<Array<{ waitingPid: number }>>`
      SELECT waiter.pid AS "waitingPid"
      FROM pg_locks AS waiter
      JOIN pg_locks AS held
        ON waiter.locktype = held.locktype
       AND waiter.database IS NOT DISTINCT FROM held.database
       AND waiter.classid = held.classid
       AND waiter.objid = held.objid
       AND waiter.objsubid = held.objsubid
      WHERE waiter.locktype = 'advisory'
        AND waiter.objsubid = 2
        AND waiter.granted = false
        AND held.pid = ${ownerPid}
        AND held.granted = true
      LIMIT 1
    `;
    if (rows.length) return rows[0].waitingPid;
    // Poll actual PostgreSQL lock state; this is a bounded observation loop,
    // not a guessed delay used to order the transactions.
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
  }
  throw new Error(`No PostgreSQL advisory-lock waiter appeared for backend ${ownerPid}.`);
}

beforeAll(async () => {
  if (noPostgresIdentityProvided) return;
  testUrl = process.env.DATABASE_URL ?? "";
  testDbName = process.env.VIDORA_PG_TEST_DB ?? "";
  testPort = Number(process.env.VIDORA_PG_TEST_PORT ?? "0");
  testDataDir = process.env.VIDORA_PG_TEST_DATA_DIR ?? "";

  if (!testUrl || !testDbName || !testPort || !testDataDir) {
    throw new Error("Refusing PostgreSQL tests without explicit disposable-database identity variables.");
  }
  const parsed = new URL(testUrl);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  const tempRoot = resolve(tmpdir()).toLowerCase();
  const dataPath = resolve(testDataDir);
  if (
    parsed.protocol !== "postgresql:" ||
    parsed.hostname !== "127.0.0.1" ||
    Number(parsed.port) !== testPort ||
    parsed.username !== "postgres" ||
    parsed.password !== "" ||
    parsed.searchParams.get("schema") !== "public" ||
    !/^vidora_subscription_it_[a-z\d]+$/u.test(databaseName) ||
    databaseName !== testDbName ||
    !isAbsolute(dataPath) ||
    !dataPath.toLowerCase().startsWith(`${tempRoot}${sep.toLowerCase()}`)
  ) {
    throw new Error("Refusing database URL; it does not identify the expected loopback-only disposable test database.");
  }

  const { default: appPrisma } = await import("../src/config/prisma.js");
  prisma = appPrisma;
  subscriptions = await import("../src/services/subscription.service.js");
  observer = new PrismaClient({ datasources: { db: { url: testUrl } } });
  blocker = new PrismaClient({ datasources: { db: { url: testUrl } } });

  const [observerIdentity, applicationIdentity] = await Promise.all([
    observer.$queryRaw<Array<{
      databaseName: string;
      address: string | null;
      port: number;
      dataDirectory: string;
      serverVersion: string;
    }>>`
      SELECT current_database() AS "databaseName",
             inet_server_addr()::text AS address,
             inet_server_port() AS port,
             current_setting('data_directory') AS "dataDirectory",
             current_setting('server_version') AS "serverVersion"
    `,
    prisma.$queryRaw<Array<{
      databaseName: string;
      address: string | null;
      port: number;
      dataDirectory: string;
      serverVersion: string;
    }>>`
      SELECT current_database() AS "databaseName",
             inet_server_addr()::text AS address,
             inet_server_port() AS port,
             current_setting('data_directory') AS "dataDirectory",
             current_setting('server_version') AS "serverVersion"
    `,
  ]);
  const actual = observerIdentity[0];
  const applicationActual = applicationIdentity[0];
  const matchesExpectedCluster = (candidate: typeof actual) => Boolean(
    candidate &&
    candidate.databaseName === testDbName &&
    candidate.address?.startsWith("127.0.0.1") &&
    candidate.port === testPort &&
    normalize(candidate.dataDirectory).toLowerCase() === normalize(dataPath).toLowerCase()
  );
  if (!matchesExpectedCluster(actual) || !matchesExpectedCluster(applicationActual)) {
    throw new Error("Observer or application Prisma client did not connect to the verified disposable cluster.");
  }
});

beforeEach(() => {
  providerOrders.clear();
  providerPayments.clear();
  vi.clearAllMocks();

  razorpayMocks.createRazorpayOrder.mockImplementation(async (amountPaise: number, receipt: string) =>
    makeOrder(receipt, amountPaise),
  );
  razorpayMocks.fetchRazorpayOrder.mockImplementation(async (orderId: string) => {
    const order = providerOrders.get(orderId);
    if (!order) throw new Error(`Unknown test provider order ${orderId}.`);
    return { ...order };
  });
  razorpayMocks.fetchRazorpayOrderPayments.mockResolvedValue({ entity: "collection", count: 0, items: [] });
  razorpayMocks.fetchRazorpayPayment.mockImplementation(async (paymentId: string) => {
    const payment = providerPayments.get(paymentId);
    if (!payment) throw new Error(`Unknown test provider payment ${paymentId}.`);
    return { ...payment };
  });
  razorpayMocks.verifyRazorpayPayment.mockReturnValue(true);
});

afterAll(async () => {
  if (prisma && testUserIds.length) {
    await prisma.subscription.deleteMany({ where: { userId: { in: testUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: testUserIds } } });
  }
  await Promise.allSettled([prisma?.$disconnect(), observer?.$disconnect(), blocker?.$disconnect()]);
});

describePostgres("subscription reliability with isolated PostgreSQL", () => {
  it("records a late capture on an older failed order after a newer checkout fences it", async () => {
    if (!prisma) throw new Error("Test Prisma client is not ready.");
    const user = await createUser("supersession");
    const older = await createStoredOrder(user.id, SubscriptionPlan.BRONZE, SubscriptionStatus.FAILED);

    const newerCheckout = await subscriptions.createSubscriptionOrder(user.id, "SILVER", "MONTHLY");
    const fenced = await prisma.subscription.findUniqueOrThrow({ where: { id: older.id } });
    expect(fenced.status).toBe(SubscriptionStatus.CANCELLED);
    expect(newerCheckout.subscriptionId).not.toBe(older.id);

    const paymentId = `pay_it_${randomUUID().replace(/-/gu, "")}`;
    markCaptured(older.razorpayOrderId!, paymentId);
    await expect(subscriptions.recoverSubscriptionPayment(older.razorpayOrderId!, paymentId))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");

    const reconciled = await prisma.subscription.findUniqueOrThrow({ where: { id: older.id } });
    expect(reconciled).toMatchObject({
      status: SubscriptionStatus.CANCELLED,
      razorpayPaymentId: paymentId,
      invoiceNumber: null,
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).plan).toBe(SubscriptionPlan.FREE);

    await expect(subscriptions.recoverSubscriptionPayment(older.razorpayOrderId!, paymentId))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: older.id } }))
      .toMatchObject({ status: SubscriptionStatus.CANCELLED, razorpayPaymentId: paymentId, invoiceNumber: null });
  });

  it("serializes a concurrent verification behind a newer reservation and keeps the capture fenced", async () => {
    if (!prisma) throw new Error("Test Prisma client is not ready.");
    const user = await createUser("verification-race");
    const older = await createStoredOrder(user.id, SubscriptionPlan.BRONZE, SubscriptionStatus.PENDING);
    const paymentId = `pay_it_${randomUUID().replace(/-/gu, "")}`;
    markCaptured(older.razorpayOrderId!, paymentId);
    setVerificationOrderSequence(older.razorpayOrderId!, true);

    const paymentFetchStarted = deferred<void>();
    const releasePaymentFetch = deferred<void>();
    razorpayMocks.fetchRazorpayPayment.mockImplementation(async (requestedPaymentId: string) => {
      if (requestedPaymentId === paymentId) {
        paymentFetchStarted.resolve();
        await releasePaymentFetch.promise;
      }
      const payment = providerPayments.get(requestedPaymentId);
      if (!payment) throw new Error(`Unknown test provider payment ${requestedPaymentId}.`);
      return { ...payment };
    });

    const verification = subscriptions.verifySubscriptionPayment(
      user.id,
      older.id,
      older.razorpayOrderId!,
      paymentId,
      "test-signature",
    );
    await withWatchdog(paymentFetchStarted.promise, "verification provider barrier");

    const newer = await subscriptions.createSubscriptionOrder(user.id, "SILVER", "MONTHLY");
    const afterReservation = await prisma.subscription.findUniqueOrThrow({ where: { id: older.id } });
    expect(afterReservation.status).toBe(SubscriptionStatus.CANCELLED);
    expect(newer.subscriptionId).not.toBe(older.id);

    releasePaymentFetch.resolve();
    await expect(withWatchdog(verification, "older verification completion"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: older.id } }))
      .toMatchObject({ status: SubscriptionStatus.CANCELLED, razorpayPaymentId: paymentId, invoiceNumber: null });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).plan).toBe(SubscriptionPlan.FREE);
  });

  it("keeps cancellation final when verification captures late and duplicate recovery arrives", async () => {
    if (!prisma) throw new Error("Test Prisma client is not ready.");
    const user = await createUser("cancel-race");
    const now = new Date();
    await prisma.user.update({ where: { id: user.id }, data: { plan: SubscriptionPlan.BRONZE } });
    const activeOrder = makeOrder("active-receipt", 19900);
    const active = await prisma.subscription.create({
      data: {
        userId: user.id,
        plan: SubscriptionPlan.BRONZE,
        billingPeriod: BillingPeriod.MONTHLY,
        status: SubscriptionStatus.ACTIVE,
        amountPaise: 19900,
        currency: "INR",
        razorpayOrderId: activeOrder.id,
        razorpayPaymentId: `pay_active_${randomUUID().replace(/-/gu, "")}`,
        invoiceNumber: `VID-${randomUUID().replace(/-/gu, "").slice(0, 18).toUpperCase()}`,
        startedAt: new Date(now.getTime() - 86_400_000),
        expiresAt: new Date(now.getTime() + 20 * 86_400_000),
      },
    });
    const pending = await createStoredOrder(user.id, SubscriptionPlan.SILVER, SubscriptionStatus.PENDING);
    const paymentId = `pay_it_${randomUUID().replace(/-/gu, "")}`;
    markCaptured(pending.razorpayOrderId!, paymentId);
    setVerificationOrderSequence(pending.razorpayOrderId!, true);

    const paymentFetchStarted = deferred<void>();
    const releasePaymentFetch = deferred<void>();
    razorpayMocks.fetchRazorpayPayment.mockImplementation(async (requestedPaymentId: string) => {
      if (requestedPaymentId === paymentId) {
        paymentFetchStarted.resolve();
        await releasePaymentFetch.promise;
      }
      const payment = providerPayments.get(requestedPaymentId);
      if (!payment) throw new Error(`Unknown test provider payment ${requestedPaymentId}.`);
      return { ...payment };
    });

    const verification = subscriptions.verifySubscriptionPayment(
      user.id,
      pending.id,
      pending.razorpayOrderId!,
      paymentId,
      "test-signature",
    );
    await withWatchdog(paymentFetchStarted.promise, "late-verification provider barrier");

    const cancelled = await subscriptions.cancelSubscription(user.id);
    expect(cancelled.status).toBe(SubscriptionStatus.CANCELLED);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: active.id } }))
      .toMatchObject({ status: SubscriptionStatus.CANCELLED });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: pending.id } }))
      .toMatchObject({ status: SubscriptionStatus.CANCELLED, razorpayPaymentId: null });

    releasePaymentFetch.resolve();
    await expect(withWatchdog(verification, "late verification completion"))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    await expect(subscriptions.recoverSubscriptionPayment(pending.razorpayOrderId!, paymentId))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: pending.id } }))
      .toMatchObject({ status: SubscriptionStatus.CANCELLED, razorpayPaymentId: paymentId, invoiceNumber: null });
    expect(await prisma.subscription.count({ where: { userId: user.id, razorpayPaymentId: paymentId, invoiceNumber: { not: null } } }))
      .toBe(0);
  });

  it("keeps an older late capture fenced while a newer paid checkout activates", async () => {
    if (!prisma) throw new Error("Test Prisma client is not ready.");
    const user = await createUser("newer-checkout");
    const older = await createStoredOrder(user.id, SubscriptionPlan.BRONZE, SubscriptionStatus.PENDING);

    const newerCheckout = await subscriptions.createSubscriptionOrder(user.id, "SILVER", "MONTHLY");
    const olderAfterReserve = await prisma.subscription.findUniqueOrThrow({ where: { id: older.id } });
    expect(olderAfterReserve.status).toBe(SubscriptionStatus.CANCELLED);

    const olderPaymentId = `pay_old_${randomUUID().replace(/-/gu, "")}`;
    markCaptured(older.razorpayOrderId!, olderPaymentId);
    await expect(subscriptions.recoverSubscriptionPayment(older.razorpayOrderId!, olderPaymentId))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");

    const newerPaymentId = `pay_new_${randomUUID().replace(/-/gu, "")}`;
    markCaptured(newerCheckout.orderId, newerPaymentId);
    const activated = await subscriptions.recoverSubscriptionPayment(newerCheckout.orderId, newerPaymentId);
    expect(activated).toMatchObject({ activatedNow: true, plan: SubscriptionPlan.SILVER, paymentId: newerPaymentId });

    const [oldRow, newRow, account, activeCount] = await Promise.all([
      prisma.subscription.findUniqueOrThrow({ where: { id: older.id } }),
      prisma.subscription.findUniqueOrThrow({ where: { id: newerCheckout.subscriptionId } }),
      prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      prisma.subscription.count({ where: { userId: user.id, status: SubscriptionStatus.ACTIVE } }),
    ]);
    expect(oldRow).toMatchObject({
      status: SubscriptionStatus.CANCELLED,
      razorpayPaymentId: olderPaymentId,
      invoiceNumber: null,
    });
    expect(newRow).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      razorpayPaymentId: newerPaymentId,
    });
    expect(newRow.invoiceNumber).toBeTruthy();
    expect(account.plan).toBe(SubscriptionPlan.SILVER);
    expect(activeCount).toBe(1);

    await expect(subscriptions.recoverSubscriptionPayment(older.razorpayOrderId!, olderPaymentId))
      .rejects.toThrow("PAYMENT_CAPTURED_ORDER_SUPERSEDED");
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: older.id } }))
      .toMatchObject({ status: SubscriptionStatus.CANCELLED, razorpayPaymentId: olderPaymentId, invoiceNumber: null });
  });

  it("confirms same-user advisory-lock blocking and unrelated-user progress on separate PostgreSQL sessions", async () => {
    if (!prisma || !blocker || !observer) throw new Error("Test Prisma clients are not ready.");
    const [lockedUser, unrelatedUser] = await Promise.all([
      createUser("lock-owner"),
      createUser("unrelated-lock"),
    ]);
    const hashRows = await observer.$queryRaw<Array<{ ownerKey: number; unrelatedKey: number }>>`
      SELECT hashtext(${lockedUser.id}) AS "ownerKey",
             hashtext(${unrelatedUser.id}) AS "unrelatedKey"
    `;
    expect(hashRows[0].ownerKey).not.toBe(hashRows[0].unrelatedKey);

    const acquired = deferred<number>();
    const release = deferred<void>();
    const holderTransaction = blocker.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtext(${lockedUser.id}), hashtext('subscription-order'))::text
      `;
      const pidRows = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      acquired.resolve(pidRows[0].pid);
      await release.promise;
    });
    void holderTransaction.catch(() => undefined);
    let sameSettled = false;
    let sameUserCheckout: ReturnType<SubscriptionService["createSubscriptionOrder"]> | undefined;
    try {
      const ownerPid = await withWatchdog(acquired.promise, "advisory lock acquisition");
      sameUserCheckout = subscriptions.createSubscriptionOrder(lockedUser.id, "BRONZE", "MONTHLY")
        .finally(() => { sameSettled = true; });
      void sameUserCheckout.catch(() => undefined);

      const waitingPid = await waitForDatabaseLockWaiter(ownerPid);
      expect(waitingPid).not.toBe(ownerPid);
      expect(sameSettled).toBe(false);

      const unrelatedCheckout = await withWatchdog(
        subscriptions.createSubscriptionOrder(unrelatedUser.id, "BRONZE", "MONTHLY"),
        "unrelated-user checkout while another user's lock is held",
      );
      expect(unrelatedCheckout.orderId).toBeTruthy();
      expect(sameSettled).toBe(false);
    } finally {
      release.resolve();
      await withWatchdog(holderTransaction.catch(() => undefined), "lock-holder transaction release");
    }

    if (!sameUserCheckout) throw new Error("Same-user checkout did not start.");
    const sameResult = await withWatchdog(sameUserCheckout, "same-user checkout after lock release");
    expect(sameResult.orderId).toBeTruthy();
    expect(await prisma.subscription.count({ where: { userId: lockedUser.id, status: SubscriptionStatus.PENDING } }))
      .toBe(1);
  });
});
