import { describe, expect, it } from "vitest";
import { getSafeCommentServerError } from "../src/services/safe-comment-error.js";

describe("safe comment server errors", () => {
  it("returns a safe actionable message for known Prisma failures", () => {
    expect(getSafeCommentServerError({ code: "P2021", message: "private database details" }, "ref-123"))
      .toEqual({
        message: "A required comment database table is missing. (P2021) Contact support with reference ref-123.",
        errorCode: "P2021",
        referenceId: "ref-123",
      });
  });

  it("does not expose arbitrary server error text", () => {
    const result = getSafeCommentServerError(new Error("secret connection string"), "ref-456");
    expect(result.message).toContain("unexpected server error");
    expect(result.message).toContain("ref-456");
    expect(result.message).not.toContain("secret connection string");
  });
});
