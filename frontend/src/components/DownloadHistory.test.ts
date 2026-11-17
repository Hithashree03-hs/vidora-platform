import { describe, expect, it } from "vitest";
import { formatDownloadStatus } from "./DownloadHistory";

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
});
