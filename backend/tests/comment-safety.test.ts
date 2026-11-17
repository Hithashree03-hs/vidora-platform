import { describe, expect, it } from "vitest";
import { inspectCommentContent } from "../src/services/commentSafety.js";

describe("comment safety normalization", () => {
  it.each(["f.u.c.k", "f u c k", "sh1t", "b!tch", "ＦＵＣＫ", "f\u200Bu\u200Bc\u200Bk"])(
    "blocks obfuscated abusive terms: %s",
    (content) => {
      expect(inspectCommentContent(content).violations).toContain("PROFANITY");
    },
  );

  it("detects spam phrases after spacing and leetspeak normalization", () => {
    expect(inspectCommentContent("fr33 m0ney now").violations).toContain("SPAM");
  });

  it("keeps ordinary text and multilingual content available", () => {
    expect(inspectCommentContent("Great lesson! ಕನ್ನಡದಲ್ಲಿ ಚೆನ್ನಾಗಿದೆ.").violations).toEqual([]);
  });

  it("continues blocking links and repeated emoji", () => {
    expect(inspectCommentContent("Visit https://example.test now").violations).toContain("LINK");
    expect(inspectCommentContent("🔥🔥🔥🔥🔥🔥🔥🔥").violations).toContain("REPEATED_SYMBOLS");
  });
});
