import { describe, expect, it } from "vitest";
import { getExpiredIncomingFileIds, isCompleteIncomingFile, retainRecentSharedFiles, validateSharedFileMetadata } from "./callFileTransfer";

describe("call file transfer validation", () => {
  it("normalizes an allowed file type and MIME from its extension", () => {
    expect(validateSharedFileMetadata("lesson.MP4", "video/mp4", 1024)).toEqual({
      name: "lesson.MP4", mime: "video/mp4", size: 1024,
    });
    expect(validateSharedFileMetadata("image.png", "", 42)?.mime).toBe("image/png");
  });

  it.each([
    ["unknown.exe", "application/octet-stream", 10],
    ["image.png", "text/html", 10],
    ["large.mp4", "video/mp4", 10 * 1024 * 1024 + 1],
    ["empty.txt", "text/plain", 0],
  ])("rejects unsupported or out-of-limit file metadata", (name, mime, size) => {
    expect(validateSharedFileMetadata(name, mime, size)).toBeNull();
  });

  it("removes control characters before exposing an incoming filename", () => {
    expect(validateSharedFileMetadata("bad\nname.pdf", "application/pdf", 10)?.name).toBe("badname.pdf");
  });

  it("accepts completion only from the sender that started an exact-size transfer", () => {
    expect(isCompleteIncomingFile({ from: "peer-1", received: 100, size: 100 }, "peer-1")).toBe(true);
    expect(isCompleteIncomingFile({ from: "peer-1", received: 99, size: 100 }, "peer-1")).toBe(false);
    expect(isCompleteIncomingFile({ from: "peer-1", received: 100, size: 100 }, "peer-2")).toBe(false);
  });

  it("expires stale incoming transfers and retains only a bounded number of received files", () => {
    expect(getExpiredIncomingFileIds([["old", { startedAt: 0 }], ["new", { startedAt: 90_000 }]], 120_001)).toEqual(["old"]);
    const retained = retainRecentSharedFiles([{ url: "old-1" }, { url: "old-2" }], { url: "new" }, 2);
    expect(retained.files.map((file) => file.url)).toEqual(["old-2", "new"]);
    expect(retained.evicted.map((file) => file.url)).toEqual(["old-1"]);
  });
});
