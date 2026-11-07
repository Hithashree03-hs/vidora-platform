import { describe, expect, it } from "vitest";
import { getSafeExternalLearningUrl, validateExternalLearningUrl } from "../src/services/external-learning.service.js";

describe("external learning URLs", () => {
  it("normalizes HTTPS provider pages and permits ordinary query and fragment links", () => {
    expect(validateExternalLearningUrl(" https://learn.example.test/course?id=12#lesson-1 "))
      .toBe("https://learn.example.test/course?id=12#lesson-1");
  });

  it.each([
    "javascript:alert(1)",
    "http://learn.example.test/course",
    "https://user:password@learn.example.test/course",
    "not a URL",
  ])("rejects unsafe external URL %s", (url) => {
    expect(() => validateExternalLearningUrl(url)).toThrow();
  });

  it("omits invalid stored URLs from lesson API data", () => {
    expect(getSafeExternalLearningUrl("javascript:alert(1)")).toBeNull();
    expect(getSafeExternalLearningUrl(null)).toBeNull();
  });
});
