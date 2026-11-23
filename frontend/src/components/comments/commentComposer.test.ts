import { describe, expect, it } from "vitest";
import { COMMENT_EMOJIS, insertTextAtSelection } from "./commentComposer";

describe("comment composer emoji insertion", () => {
  it("inserts at the caret without removing text before or after it", () => {
    expect(insertTextAtSelection("hello world", 5, 5, "😊")).toEqual({
      text: "hello😊 world",
      cursorPosition: 7,
    });
  });

  it("replaces a selected range and returns the next caret position", () => {
    expect(insertTextAtSelection("hello world", 6, 11, "🎉")).toEqual({
      text: "hello 🎉",
      cursorPosition: 8,
    });
  });

  it("clamps invalid selections and exposes a varied, nonempty emoji palette", () => {
    expect(insertTextAtSelection("hello", -5, 99, "👍")).toEqual({
      text: "👍",
      cursorPosition: 2,
    });
    expect(COMMENT_EMOJIS).toContain("😊");
    expect(COMMENT_EMOJIS.length).toBeGreaterThanOrEqual(20);
  });
});
