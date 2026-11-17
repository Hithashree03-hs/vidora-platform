import { describe, expect, it } from "vitest";
import { getBillingRecordDisplayStatus, isDemoBillingRecord } from "./subscriptionDisplay";

describe("billing record display status", () => {
  it("shows active or cancelled records as expired after their recorded expiry without editing them", () => {
    const now = Date.parse("2026-10-20T00:00:00.000Z");
    expect(getBillingRecordDisplayStatus("ACTIVE", "2026-10-19T00:00:00.000Z", now)).toBe("EXPIRED");
    expect(getBillingRecordDisplayStatus("CANCELLED", "2026-10-19T00:00:00.000Z", now)).toBe("EXPIRED");
  });

  it("keeps pending and unexpired statuses unchanged", () => {
    const now = Date.parse("2026-10-20T00:00:00.000Z");
    expect(getBillingRecordDisplayStatus("ACTIVE", "2026-10-21T00:00:00.000Z", now)).toBe("ACTIVE");
    expect(getBillingRecordDisplayStatus("PENDING", null, now)).toBe("PENDING");
  });

  it("identifies simulated billing history without payment references", () => {
    expect(isDemoBillingRecord("DEMO-123-ABC", null, null)).toBe(true);
    expect(isDemoBillingRecord("VID-20261020-ABC", "order_123", "pay_123")).toBe(false);
    expect(isDemoBillingRecord("DEMO-123-ABC", "order_123", null)).toBe(false);
  });
});
