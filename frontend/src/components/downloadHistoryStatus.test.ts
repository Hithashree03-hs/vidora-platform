import { describe, expect, it } from "vitest";
import { formatDownloadStatus } from "./DownloadHistory";

describe("download history status labels", () => {
  it("shows a ready state for a fresh authorization", () => {
    expect(formatDownloadStatus("AUTHORIZED", new Date().toISOString())).toBe("Ready to download");
  });

  it("shows an expired state for a stale authorization", () => {
    expect(formatDownloadStatus("AUTHORIZED", new Date(Date.now() - 6 * 60_000).toISOString())).toBe("Link expired");
    expect(formatDownloadStatus("EXPIRED")).toBe("Link expired");
  });

  it("keeps stream, completion, and failure states distinct", () => {
    expect(formatDownloadStatus("STREAMING")).toBe("Downloading");
    expect(formatDownloadStatus("COMPLETED")).toBe("Completed");
    expect(formatDownloadStatus("FAILED")).toBe("Failed");
  });
});
