import { afterEach, describe, expect, it } from "vitest";
import { createCommentCaptchaChallenge, verifyCommentCaptchaChallenge } from "../src/services/comment-captcha.service.js";

const originalSecret = process.env.JWT_SECRET;

function solve(question: string): string {
  const match = question.match(/^Solve: (\d+) ([+−]) (\d+) \+ (\d+) = \?$/u);
  if (!match) throw new Error("Unexpected challenge format");
  const first = Number(match[1]);
  const second = Number(match[3]);
  const third = Number(match[4]);
  return String((match[2] === "−" ? first - second : first + second) + third);
}

describe("comment CAPTCHA fallback", () => {
  afterEach(() => {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });

  it("verifies a signed challenge for the matching user and consumes it once", () => {
    process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
    const challenge = createCommentCaptchaChallenge("learner-1");

    expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question))).toBe(true);
    expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question))).toBe(false);
  });

  it("rejects incorrect answers and challenges issued to a different user", () => {
    process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
    const challenge = createCommentCaptchaChallenge("learner-1");

    expect(verifyCommentCaptchaChallenge("learner-2", challenge.token, solve(challenge.question))).toBe(false);
    expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, "0")).toBe(false);
    expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question))).toBe(false);
  });

  it("requires the application signing secret", () => {
    delete process.env.JWT_SECRET;
    expect(() => createCommentCaptchaChallenge("learner-1")).toThrow("JWT_SECRET must be configured");
  });
});
