import { describe, expect, it } from "vitest";
import { formatDownloadStatus, hasPendingDownloadStatus } from "./DownloadHistory";

describe("download history status labels", () => {
  it.each([
    ["AUTHORIZED", "Ready to download"],
    ["STREAMING", "Downloading"],
    ["COMPLETED", "Completed"],
    ["FAILED", "Failed"],
  ])("formats %s", (status, label) => {
    expect(formatDownloadStatus(status)).toBe(label);
  });

  it("handles unknown statuses safely", () => {
    expect(formatDownloadStatus("NEW_BACKEND_STATUS")).toBe("Status unavailable");
    expect(formatDownloadStatus(null)).toBe("Status unavailable");
  });

  it("identifies active in-progress downloads for live history polling", () => {
    const now = Date.UTC(2026, 11, 4, 8, 0, 0);
    expect(hasPendingDownloadStatus([{ status: "STREAMING", createdAt: new Date(now - 600_000).toISOString() }], now)).toBe(true);
    expect(hasPendingDownloadStatus([{ status: "AUTHORIZED", createdAt: new Date(now - 30_000).toISOString() }], now)).toBe(true);
    expect(hasPendingDownloadStatus([{ status: "AUTHORIZED", createdAt: new Date(now - 360_000).toISOString() }], now)).toBe(false);
    expect(hasPendingDownloadStatus([{ status: "COMPLETED" }, { status: "FAILED" }, { status: "EXPIRED" }], now)).toBe(false);
  });
});
