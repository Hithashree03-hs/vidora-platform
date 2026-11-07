import { beforeEach, describe, expect, it, vi } from "vitest";

const { findFirstMock } = vi.hoisted(() => ({ findFirstMock: vi.fn() }));
vi.mock("../src/config/prisma.js", () => ({ default: { subscription: { findFirst: findFirstMock } } }));

import { getPaidSubscriptionForUser, renderPaymentReceiptHtml } from "../src/services/billing-document.service.js";

describe("paid subscription documents", () => {
  beforeEach(() => vi.clearAllMocks());

  it("scopes document lookup to the owner and a recorded paid invoice", async () => {
    findFirstMock.mockResolvedValue(null);
    await getPaidSubscriptionForUser("user-1", "subscription-1");
    expect(findFirstMock).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: "subscription-1", userId: "user-1", invoiceNumber: { not: null }, razorpayPaymentId: { not: null },
      },
    }));
  });

  it("escapes customer and payment fields in the printable HTML receipt", () => {
    const html = renderPaymentReceiptHtml({
      invoiceNumber: "VID-20261020-ABCD1234", name: "<img src=x>", email: "learner&test@example.test",
      plan: "GOLD", billingPeriod: "YEARLY", amountPaise: 699000, currency: "INR",
      orderId: "order-1", paymentId: "payment-1", startedAt: new Date("2026-10-20T00:00:00.000Z"),
      expiresAt: new Date("2027-10-20T00:00:00.000Z"),
    });
    expect(html).toContain("Vidora payment receipt");
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).toContain("learner&amp;test@example.test");
    expect(html).not.toContain("<img src=x>");
  });
});
