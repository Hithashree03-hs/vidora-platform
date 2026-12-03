import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";
import prisma from "../config/prisma.js";

const CHALLENGE_TTL_MS = 5 * 60_000;

export class CommentCaptchaStorageError extends Error {
  constructor() {
    super("CAPTCHA_STORAGE_UNAVAILABLE");
    this.name = "CommentCaptchaStorageError";
  }
}

function getCaptchaSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  return secret;
}

function hashAnswer(secret: string, answer: string): string {
  return createHmac("sha256", secret).update(answer, "utf8").digest("hex");
}

function makeQuestion(): { question: string; answer: string } {
  const first = randomInt(4, 20);
  const requestedSecond = randomInt(2, 13);
  const third = randomInt(2, 10);
  const subtract = randomInt(0, 2) === 1;
  // The comment form accepts digits only. Keep subtraction answers non-negative
  // so every generated challenge has an answer the UI can submit unchanged.
  const second = subtract ? Math.min(requestedSecond, first - 1) : requestedSecond;
  const answer = subtract ? first - second + third : first + second + third;
  return {
    question: `Solve: ${first} ${subtract ? "−" : "+"} ${second} + ${third} = ?`,
    answer: String(answer),
  };
}

export async function createCommentCaptchaChallenge(userId: string): Promise<{ question: string; token: string }> {
  const secret = getCaptchaSecret();
  const nonce = randomUUID();
  const puzzle = makeQuestion();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + CHALLENGE_TTL_MS);
  try {
    await prisma.$executeRaw`
      DELETE FROM "CommentCaptchaChallenge"
      WHERE "expiresAt" <= ${createdAt}
    `;
    await prisma.$executeRaw`
      INSERT INTO "CommentCaptchaChallenge" ("nonce", "userId", "answerHash", "expiresAt", "createdAt")
      VALUES (${nonce}::uuid, ${userId}, ${hashAnswer(secret, puzzle.answer)}, ${expiresAt}, ${createdAt})
    `;
  } catch {
    throw new CommentCaptchaStorageError();
  }

  const token = jwt.sign({ sub: userId, nonce, purpose: "comment-captcha" }, secret, {
    expiresIn: "5m",
    audience: "vidora-comments",
  });
  return { question: puzzle.question, token };
}

export async function verifyCommentCaptchaChallenge(userId: string, token: string, answer: string): Promise<boolean> {
  let secret: string;
  let payload: JwtPayload;
  try {
    secret = getCaptchaSecret();
    const verified = jwt.verify(token, secret, { audience: "vidora-comments" });
    if (typeof verified === "string") return false;
    payload = verified;
  } catch {
    return false;
  }

  const nonce = typeof payload.nonce === "string" ? payload.nonce : "";
  if (!nonce || payload.purpose !== "comment-captcha" || payload.sub !== userId) return false;

  let consumed: Array<{ answerHash: string }>;
  try {
    // DELETE ... RETURNING is the atomic one-time-use boundary shared by all instances.
    consumed = await prisma.$queryRaw<Array<{ answerHash: string }>>`
      DELETE FROM "CommentCaptchaChallenge"
      WHERE "nonce" = ${nonce}::uuid
        AND "userId" = ${userId}
        AND "expiresAt" > CURRENT_TIMESTAMP
      RETURNING "answerHash"
    `;
  } catch {
    throw new CommentCaptchaStorageError();
  }
  if (consumed.length !== 1) return false;

  const expected = Buffer.from(consumed[0].answerHash, "hex");
  const actual = Buffer.from(hashAnswer(secret, answer.trim()), "hex");
  return expected.length === actual.length && expected.length === 32 && timingSafeEqual(expected, actual);
}
