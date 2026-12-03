import { describe, expect, it } from "vitest";
import {
  canInteractWithComment,
  extractMentionQueryAtCursor,
  normalizeVerifiedMentions,
  replaceMentionQueryAtCursor,
  tokenizeVerifiedMentions,
} from "./commentMentions";

describe("comment mention helpers", () => {
  it("extracts mention queries at cursor while ignoring email addresses", () => {
    expect(extractMentionQueryAtCursor("@", 1)).toBe("");
    expect(extractMentionQueryAtCursor("Hello @bob_stu", 14)).toBe("bob_stu");
    expect(extractMentionQueryAtCursor("(@mod", 5)).toBe("mod");
    expect(extractMentionQueryAtCursor("alice@example", 13)).toBeNull();
    expect(extractMentionQueryAtCursor("user.name@test", 14)).toBeNull();
    expect(extractMentionQueryAtCursor("alice@example.com", 17)).toBeNull();
    expect(extractMentionQueryAtCursor("alice_bob@example.com", 21)).toBeNull();
  });

  it.each([
    ["Hello @username", "username"],
    ["Thanks,@username", "username"],
    ["Hello!@username", "username"],
    ["Great.@username", "username"],
    ["Thanks;@username", "username"],
    ["(@username", "username"],
  ])("extracts a mention after a valid boundary in %s", (text, expected) => {
    expect(extractMentionQueryAtCursor(text, text.length)).toBe(expected);
  });

  it.each([
    "word@username",
    "word_@username",
    "alice@example.com",
    "first.last@example.com",
  ])("does not trigger inside an email address or identifier: %s", (text) => {
    expect(extractMentionQueryAtCursor(text, text.length)).toBeNull();
  });

  it("replaces partial mention query with @username and preserves surrounding prefix", () => {
    const result = replaceMentionQueryAtCursor("Thanks (@bo for help", 11, "bob_student");
    expect(result).toEqual({
      text: "Thanks (@bob_student for help",
      cursorPosition: 20,
    });

    const atStart = replaceMentionQueryAtCursor("@ali", 4, "alice_dev");
    expect(atStart).toEqual({
      text: "@alice_dev ",
      cursorPosition: 11,
    });

    const afterPunctuation = replaceMentionQueryAtCursor("Thanks,@ali", 11, "alice_dev");
    expect(afterPunctuation).toEqual({
      text: "Thanks,@alice_dev ",
      cursorPosition: 18,
    });
  });

  it("highlights only verified database mentions and prevents arbitrary text impersonation", () => {
    const mentions = normalizeVerifiedMentions([
      { user: { id: "u-bob", username: "bob_student", name: "Bob Builder" } },
      { user: { id: "u-mod", username: "mod_admin", name: "Mod Admin" } },
    ]);
    expect(mentions).toEqual([
      { id: "u-bob", username: "bob_student", name: "Bob Builder" },
      { id: "u-mod", username: "mod_admin", name: "Mod Admin" },
    ]);

    const segments = tokenizeVerifiedMentions(
      "Hi @Bob_Student and @charlie_outsider (not email bob@bob_student.test) cc @mod_admin",
      mentions,
    );
    expect(segments).toEqual([
      { text: "Hi " },
      { text: "@Bob_Student", verifiedUsername: "bob_student" },
      { text: " and @charlie_outsider (not email bob@bob_student.test) cc " },
      { text: "@mod_admin", verifiedUsername: "mod_admin" },
    ]);
  });

  it("highlights verified mentions after sentence punctuation without matching email addresses", () => {
    const mentions = [{ id: "u-example", username: "example" }];
    expect(tokenizeVerifiedMentions("Great.@example and alice@example.com", mentions)).toEqual([
      { text: "Great." },
      { text: "@example", verifiedUsername: "example" },
      { text: " and alice@example.com" },
    ]);
  });

  it("allows reply/reaction interaction only on approved non-deleted comments", () => {
    expect(canInteractWithComment({ status: "APPROVED", deletedAt: null })).toBe(true);
    expect(canInteractWithComment({ status: "PENDING", deletedAt: null })).toBe(false);
    expect(canInteractWithComment({ status: "REJECTED", deletedAt: null })).toBe(false);
    expect(canInteractWithComment({ status: "APPROVED", deletedAt: "2026-12-02T00:00:00.000Z" })).toBe(false);
  });
});
