import { describe, expect, it } from "vitest";
import { getAuthorizedDownloadUrl } from "./downloadUrl";

describe("authorized download URL validation", () => {
  it("accepts a signed URL on the configured API download endpoint", () => {
    expect(getAuthorizedDownloadUrl("http://localhost:5000/api/v1/downloads/file/signed.token"))
      .toBe("http://localhost:5000/api/v1/downloads/file/signed.token");
  });

  it.each([
    "https://attacker.example/api/v1/downloads/file/token",
    "http://localhost:5000/api/v1/courses/token",
    "http://localhost:5000/api/v1/downloads/file/",
    "http://localhost:5000/api/v1/downloads/file/token?next=https://attacker.example",
    "not a URL",
    null,
  ])("rejects an invalid or unexpected download URL: %s", (candidate) => {
    expect(() => getAuthorizedDownloadUrl(candidate)).toThrow();
  });
});
