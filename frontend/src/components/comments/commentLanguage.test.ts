import { describe, expect, it } from "vitest";
import { isWellFormedBcp47Tag, normalizeCommentLanguage, resolveSubmittedCommentLanguage } from "./commentLanguage";

describe("comment language", () => {
  it("uses a sensible language fallback for unspecified or invalid tags", () => {
    expect(normalizeCommentLanguage("und")).toBe("en");
    expect(normalizeCommentLanguage(" ")).toBe("en");
    expect(normalizeCommentLanguage("bad tag")).toBe("en");
  });

  it("preserves valid BCP 47 language tags", () => {
    expect(normalizeCommentLanguage("hi")).toBe("hi");
    expect(normalizeCommentLanguage("zh-Hans")).toBe("zh-Hans");
    expect(normalizeCommentLanguage("en-US-u-ca-gregory")).toBe("en-US-u-ca-gregory");
    expect(normalizeCommentLanguage("x-private")).toBe("x-private");
  });

  it("rejects malformed singleton extensions and duplicate variants", () => {
    expect(isWellFormedBcp47Tag("en-a")).toBe(false);
    expect(normalizeCommentLanguage("en-a")).toBe("en");
    expect(isWellFormedBcp47Tag("de-1901-1901")).toBe(false);
  });

  it("rejects invalid explicit comment languages instead of coercing them", () => {
    expect(resolveSubmittedCommentLanguage("en-a")).toBeNull();
    expect(resolveSubmittedCommentLanguage("123")).toBeNull();
    expect(resolveSubmittedCommentLanguage("auto")).toBe("und");
    expect(resolveSubmittedCommentLanguage("kn")).toBe("kn");
    expect(resolveSubmittedCommentLanguage("zh-Hans")).toBe("zh-Hans");
  });
});
