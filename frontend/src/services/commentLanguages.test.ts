import { describe, expect, it } from "vitest";
import {
  COMMENT_TRANSLATION_LANGUAGE_CODES,
  defaultCommentTranslationLanguages,
  getPreferredCommentLanguage,
} from "./commentLanguages";

describe("comment translation languages", () => {
  it("offers the complete 43-language catalog with unique codes and readable labels", () => {
    expect(COMMENT_TRANSLATION_LANGUAGE_CODES).toHaveLength(43);
    expect(defaultCommentTranslationLanguages).toHaveLength(43);
    expect(new Set(defaultCommentTranslationLanguages.map(({ code }) => code)).size).toBe(43);
    expect(defaultCommentTranslationLanguages.every(({ label }) => label.length > 0)).toBe(true);
    expect(defaultCommentTranslationLanguages.map(({ code }) => code)).toContain("kn");
    expect(defaultCommentTranslationLanguages.map(({ code }) => code)).toContain("zh-Hant");
  });

  it("normalizes preferred codes, handles regional variants, and falls back to English", () => {
    expect(getPreferredCommentLanguage(" HI ")).toBe("hi");
    expect(getPreferredCommentLanguage("zh-hans")).toBe("zh-Hans");
    expect(getPreferredCommentLanguage("fr-CA")).toBe("fr");
    expect(getPreferredCommentLanguage("not-a-language")).toBe("en");
  });
});
