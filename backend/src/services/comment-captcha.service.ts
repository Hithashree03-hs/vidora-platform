import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";

const CHALLENGE_TTL_MS = 5 * 60_000;
const challenges = new Map<string, { userId: string; answer: string; expiresAt: number }>();

function getCaptchaSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }
  return secret;
}

function makeQuestion(): { question: string; answer: string } {
  const first = randomInt(4, 20);
  const second = randomInt(2, 13);
  const third = randomInt(2, 10);
  const subtract = randomInt(0, 2) === 1;
  const answer = subtract ? first - second + third : first + second + third;
  return {
    question: `Solve: ${first} ${subtract ? "−" : "+"} ${second} + ${third} = ?`,
    answer: String(answer),
  };
}

export function createCommentCaptchaChallenge(userId: string): { question: string; token: string } {
  const secret = getCaptchaSecret();
  const now = Date.now();
  for (const [nonce, entry] of challenges) {
    if (entry.expiresAt <= now) challenges.delete(nonce);
  }
  while (challenges.size >= 10_000) {
    const oldest = challenges.keys().next().value;
    if (!oldest) break;
    challenges.delete(oldest);
  }

  const nonce = randomUUID();
  const puzzle = makeQuestion();
  challenges.set(nonce, { userId, answer: puzzle.answer, expiresAt: now + CHALLENGE_TTL_MS });
  const token = jwt.sign({ sub: userId, nonce, purpose: "comment-captcha" }, secret, {
    expiresIn: "5m",
    audience: "vidora-comments",
  });
  return { question: puzzle.question, token };
}

export function verifyCommentCaptchaChallenge(userId: string, token: string, answer: string): boolean {
  let payload: JwtPayload;
  try {
    const verified = jwt.verify(token, getCaptchaSecret(), { audience: "vidora-comments" });
    if (typeof verified === "string") return false;
    payload = verified;
  } catch {
    return false;
  }

  const nonce = typeof payload.nonce === "string" ? payload.nonce : "";
  const challenge = challenges.get(nonce);
  if (!nonce || payload.purpose !== "comment-captcha" || payload.sub !== userId || !challenge) return false;

  // Consume the nonce on every verification attempt so a challenge cannot be replayed.
  challenges.delete(nonce);
  if (challenge.userId !== userId || challenge.expiresAt <= Date.now()) return false;

  const expected = Buffer.from(challenge.answer);
  const actual = Buffer.from(answer.trim());
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
