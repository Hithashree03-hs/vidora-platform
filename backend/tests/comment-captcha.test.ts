import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { randomIntMock, challengeStore, prismaMock } = vi.hoisted(() => {
  const challengeStore = new Map<string, { userId: string; answerHash: string; expiresAt: number }>();
  const prismaMock = {
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join(" ");
      if (sql.includes('DELETE FROM "CommentCaptchaChallenge"')) {
        const cutoff = new Date(values[0] as string | Date).getTime();
        for (const [nonce, challenge] of challengeStore) {
          if (challenge.expiresAt <= cutoff) challengeStore.delete(nonce);
        }
        return 1;
      }
      if (sql.includes('INSERT INTO "CommentCaptchaChallenge"')) {
        const [nonce, userId, answerHash, expiresAt] = values as [string, string, string, string | Date];
        challengeStore.set(nonce, { userId, answerHash, expiresAt: new Date(expiresAt).getTime() });
        return 1;
      }
      throw new Error("Unexpected CAPTCHA storage query.");
    }),
    $queryRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const [nonce, userId] = values as [string, string];
      const challenge = challengeStore.get(nonce);
      if (!challenge || challenge.userId !== userId || challenge.expiresAt <= Date.now()) return [];
      challengeStore.delete(nonce);
      return [{ answerHash: challenge.answerHash }];
    }),
  };
  return {
    randomIntMock: vi.fn<(minimum: number, maximum: number) => number>(),
    challengeStore,
    prismaMock,
  };
});

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomInt: randomIntMock };
});
vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  CommentCaptchaStorageError,
  createCommentCaptchaChallenge,
  verifyCommentCaptchaChallenge,
} from "../src/services/comment-captcha.service.js";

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
  beforeEach(() => {
    challengeStore.clear();
    randomIntMock.mockReset();
    randomIntMock.mockImplementation((minimum) => minimum);
    prismaMock.$executeRaw.mockClear();
    prismaMock.$queryRaw.mockClear();
  });

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });

  it("generates a subtraction answer the digits-only reply form can submit", async () => {
    process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
    const values = [4, 12, 2, 1];
    randomIntMock.mockImplementation((minimum, maximum) => {
      const candidate = values.shift() ?? minimum;
      return Math.max(minimum, Math.min(maximum - 1, candidate));
    });

    const challenge = await createCommentCaptchaChallenge("learner-1");
    const correctAnswer = solve(challenge.question);
    const answerEnteredByCurrentForm = correctAnswer.replace(/[^0-9]/gu, "");
    const stored = [...challengeStore.values()][0];

    expect(correctAnswer).toBe("3");
    expect(answerEnteredByCurrentForm).toBe(correctAnswer);
    expect(stored.answerHash).not.toBe(correctAnswer);
    expect(stored.answerHash).toMatch(/^[a-f0-9]{64}$/u);
    await expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, answerEnteredByCurrentForm)).resolves.toBe(true);
  });

  it("verifies a signed challenge once and consumes the nonce on an incorrect answer", async () => {
    process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
    const challenge = await createCommentCaptchaChallenge("learner-1");

    await expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question))).resolves.toBe(true);
    await expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question))).resolves.toBe(false);

    const incorrectAnswerChallenge = await createCommentCaptchaChallenge("learner-1");
    await expect(verifyCommentCaptchaChallenge("learner-1", incorrectAnswerChallenge.token, "0")).resolves.toBe(false);
    await expect(verifyCommentCaptchaChallenge("learner-1", incorrectAnswerChallenge.token, solve(incorrectAnswerChallenge.question))).resolves.toBe(false);
  });

  it("rejects a challenge issued to a different user without consuming it", async () => {
    process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
    const challenge = await createCommentCaptchaChallenge("learner-1");

    await expect(verifyCommentCaptchaChallenge("learner-2", challenge.token, solve(challenge.question))).resolves.toBe(false);
    await expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question))).resolves.toBe(true);
  });

  it("rejects a challenge after its shared-storage expiry time", async () => {
    process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
    const challenge = await createCommentCaptchaChallenge("learner-1");
    const storedChallenge = [...challengeStore.entries()][0];
    if (!storedChallenge) throw new Error("Expected the new CAPTCHA challenge to be stored.");
    const [nonce, stored] = storedChallenge;
    challengeStore.set(nonce, { ...stored, expiresAt: Date.now() - 1 });

    await expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question))).resolves.toBe(false);
    expect(prismaMock.$queryRaw).toHaveBeenCalledOnce();
  });

  it("fails closed and reports shared-storage failures", async () => {
    process.env.JWT_SECRET = "test-only-comment-captcha-secret-value-123456";
    const challenge = await createCommentCaptchaChallenge("learner-1");
    prismaMock.$queryRaw.mockRejectedValueOnce(new Error("database unavailable"));

    await expect(verifyCommentCaptchaChallenge("learner-1", challenge.token, solve(challenge.question)))
      .rejects.toBeInstanceOf(CommentCaptchaStorageError);

    prismaMock.$executeRaw.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(createCommentCaptchaChallenge("learner-1"))
      .rejects.toBeInstanceOf(CommentCaptchaStorageError);
  });

  it("requires the application signing secret", async () => {
    delete process.env.JWT_SECRET;
    await expect(createCommentCaptchaChallenge("learner-1")).rejects.toThrow("JWT_SECRET must be configured");
  });
});
