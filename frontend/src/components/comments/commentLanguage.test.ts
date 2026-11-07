import { describe, expect, it } from "vitest";
import { normalizeCommentLanguage } from "./commentLanguage";

describe("comment language", () => {
  it("uses a sensible language fallback for unspecified or invalid tags", () => {
    expect(normalizeCommentLanguage("und")).toBe("en");
    expect(normalizeCommentLanguage(" ")).toBe("en");
    expect(normalizeCommentLanguage("bad tag")).toBe("en");
  });

  it("preserves valid BCP 47 language tags", () => {
    expect(normalizeCommentLanguage("hi")).toBe("hi");
    expect(normalizeCommentLanguage("zh-Hans")).toBe("zh-Hans");
  });
});
