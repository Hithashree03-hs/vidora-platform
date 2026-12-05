import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prepareDisposablePostgresSuite } from "./helpers/accountSecurityDbSafety.js";

const TEST_SECRET = "test-only-comment-captcha-shared-state-secret";
const userIds: string[] = [];
const originalSecret = process.env.JWT_SECRET;

const captchaGuardEnvironment: NodeJS.ProcessEnv = { ...process.env };
if (process.env.VIDORA_COMMENT_CAPTCHA_TEST_DB !== undefined) {
  captchaGuardEnvironment.VIDORA_PG_TEST_DB = process.env.VIDORA_COMMENT_CAPTCHA_TEST_DB;
}
if (process.env.VIDORA_COMMENT_CAPTCHA_TEST_PORT !== undefined) {
  captchaGuardEnvironment.VIDORA_PG_TEST_PORT = process.env.VIDORA_COMMENT_CAPTCHA_TEST_PORT;
}
if (process.env.VIDORA_COMMENT_CAPTCHA_TEST_DATA_DIR !== undefined) {
  captchaGuardEnvironment.VIDORA_PG_TEST_DATA_DIR = process.env.VIDORA_COMMENT_CAPTCHA_TEST_DATA_DIR;
}

const databasePreparation = await prepareDisposablePostgresSuite({
  disposableMarker: "VIDORA_COMMENT_CAPTCHA_TEST_DB_DISPOSABLE",
  databaseNamePrefix: "vidora_comment_captcha_it_",
  suiteLabel: "comment-captcha-shared",
  dataDirectoryLabel: "comment-captcha-it",
}, captchaGuardEnvironment, undefined, async () => {
  const { PrismaClient } = await import("@prisma/client");
  return new PrismaClient();
});

function solve(question: string): string {
  const match = question.match(/^Solve: (\d+) (.+?) (\d+) \+ (\d+) = \?$/u);
  if (!match) throw new Error("Unexpected CAPTCHA question format.");
  const first = Number(match[1]);
  const second = Number(match[3]);
  const third = Number(match[4]);
  return String((match[2] === "+" ? first + second : first - second) + third);
}

type Challenge = { question: string; token: string };

function runServiceProcess(source: string, environment: Record<string, string>): Promise<string> {
  return new Promise((resolveOutput, rejectOutput) => {
    const serviceUrl = pathToFileURL(resolve(process.cwd(), "src/services/comment-captcha.service.ts")).href;
    const script = source.replaceAll("__SERVICE_URL__", JSON.stringify(serviceUrl));
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
      cwd: process.cwd(),
      env: { ...process.env, ...environment },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", rejectOutput);
    child.once("close", (code) => {
      if (code === 0) resolveOutput(stdout.trim());
      else rejectOutput(new Error(`CAPTCHA service process exited ${code}: ${stderr.slice(-1200)}`));
    });
  });
}

async function issueFromFreshProcess(userId: string): Promise<Challenge> {
  const output = await runServiceProcess(`
    import { createCommentCaptchaChallenge } from __SERVICE_URL__;
    const challenge = await createCommentCaptchaChallenge(process.env.TEST_USER_ID);
    process.stdout.write(JSON.stringify(challenge));
  `, { TEST_USER_ID: userId });
  return JSON.parse(output) as Challenge;
}

async function verifyFromFreshProcess(userId: string, challenge: Challenge): Promise<boolean> {
  const output = await runServiceProcess(`
    import { verifyCommentCaptchaChallenge } from __SERVICE_URL__;
    const accepted = await verifyCommentCaptchaChallenge(
      process.env.TEST_USER_ID,
      process.env.TEST_CAPTCHA_TOKEN,
      process.env.TEST_CAPTCHA_ANSWER,
    );
    process.stdout.write(JSON.stringify({ accepted }));
  `, {
    TEST_USER_ID: userId,
    TEST_CAPTCHA_TOKEN: challenge.token,
    TEST_CAPTCHA_ANSWER: solve(challenge.question),
  });
  return (JSON.parse(output) as { accepted: boolean }).accepted;
}

if (databasePreparation.state === "skipped") {
  describe.skip(`shared comment CAPTCHA challenge storage (${databasePreparation.reason})`, () => {
    it.skip("requires an explicitly opted-in disposable PostgreSQL database", () => {});
  });
} else {
  const prisma = databasePreparation.prisma;

describe("shared comment CAPTCHA challenge storage", () => {
  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_SECRET;
  }, 30_000);

  afterAll(async () => {
    if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });

  async function createTestUser() {
    const suffix = randomUUID().replace(/-/gu, "");
    const user = await prisma.user.create({
      data: {
        name: "CAPTCHA Integration User",
        username: `captcha_${suffix.slice(0, 20)}`,
        email: `captcha-${suffix}@example.test`,
        passwordHash: "captcha-integration-test-only",
      },
      select: { id: true },
    });
    userIds.push(user.id);
    return user.id;
  }

  it("verifies a challenge created in process A from process B", async () => {
    const challenge = await issueFromFreshProcess(await createTestUser());
    expect(challenge.question).toBeTruthy();
    expect(challenge.token).toBeTruthy();
    expect(Object.keys(challenge).sort()).toEqual(["question", "token"]);
    await expect(verifyFromFreshProcess(userIds[userIds.length - 1], challenge)).resolves.toBe(true);
  }, 30_000);

  it("does not allow process B to reuse a challenge consumed by process A", async () => {
    const userId = await createTestUser();
    const challenge = await issueFromFreshProcess(userId);
    await expect(verifyFromFreshProcess(userId, challenge)).resolves.toBe(true);
    await expect(verifyFromFreshProcess(userId, challenge)).resolves.toBe(false);
  }, 30_000);

  it("rejects a signed challenge after its shared row expires", async () => {
    const userId = await createTestUser();
    const challenge = await issueFromFreshProcess(userId);
    const payload = jwt.decode(challenge.token) as JwtPayload;
    expect(typeof payload.nonce).toBe("string");
    await prisma.$executeRaw`
      UPDATE "CommentCaptchaChallenge"
      SET "expiresAt" = CURRENT_TIMESTAMP - INTERVAL '1 second'
      WHERE "nonce" = ${payload.nonce as string}::uuid
    `;
    await expect(verifyFromFreshProcess(userId, challenge)).resolves.toBe(false);
  }, 30_000);

  it("allows only one of two concurrent processes to consume the same challenge", async () => {
    const userId = await createTestUser();
    const challenge = await issueFromFreshProcess(userId);
    const results = await Promise.all([
      verifyFromFreshProcess(userId, challenge),
      verifyFromFreshProcess(userId, challenge),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  }, 30_000);

  it("survives the issuing process exiting before another process verifies", async () => {
    const userId = await createTestUser();
    const challenge = await issueFromFreshProcess(userId); // The issuer process has exited here.
    await expect(verifyFromFreshProcess(userId, challenge)).resolves.toBe(true);
  }, 30_000);
});
}
