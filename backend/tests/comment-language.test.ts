import { describe, expect, it } from "vitest";
import { isWellFormedBcp47Tag } from "../src/services/comment-language.js";

describe("comment language BCP 47 validation", () => {
  it.each(["en", "zh-Hans", "en-US-u-ca-gregory", "x-private", "i-klingon", "de-CH-1901"]) (
    "accepts the well-formed language tag %s",
    (tag) => expect(isWellFormedBcp47Tag(tag)).toBe(true),
  );

  it.each(["en-a", "en-US--x", "de-1901-1901", "x", "e", "en-u-ca-u-nu-latn"]) (
    "rejects the malformed language tag %s",
    (tag) => expect(isWellFormedBcp47Tag(tag)).toBe(false),
  );
});
