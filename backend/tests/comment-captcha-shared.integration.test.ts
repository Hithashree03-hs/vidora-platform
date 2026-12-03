import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { isAbsolute, normalize, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const prisma = new PrismaClient();
const TEST_SECRET = "test-only-comment-captcha-shared-state-secret";
const dbIdentity = [
  process.env.VIDORA_COMMENT_CAPTCHA_TEST_DB,
  process.env.VIDORA_COMMENT_CAPTCHA_TEST_PORT,
  process.env.VIDORA_COMMENT_CAPTCHA_TEST_DATA_DIR,
];
const noDatabaseIdentity = dbIdentity.every((value) => !value);
const describeWithDisposableDb = noDatabaseIdentity ? describe.skip : describe;
const userIds: string[] = [];
const originalSecret = process.env.JWT_SECRET;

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

describeWithDisposableDb("shared comment CAPTCHA challenge storage", () => {
  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL ?? "";
    const databaseName = process.env.VIDORA_COMMENT_CAPTCHA_TEST_DB ?? "";
    const testPort = Number(process.env.VIDORA_COMMENT_CAPTCHA_TEST_PORT ?? "0");
    const dataPath = resolve(process.env.VIDORA_COMMENT_CAPTCHA_TEST_DATA_DIR ?? "");
    if (!databaseUrl || !databaseName || !testPort || !process.env.VIDORA_COMMENT_CAPTCHA_TEST_DATA_DIR) {
      throw new Error("CAPTCHA integration tests require explicit disposable database identity variables.");
    }
    const parsed = new URL(databaseUrl);
    const parsedDatabase = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    const tempRoot = resolve(tmpdir()).toLowerCase();
    if (
      parsed.protocol !== "postgresql:" ||
      parsed.hostname !== "127.0.0.1" ||
      Number(parsed.port) !== testPort ||
      parsed.username !== "postgres" ||
      parsed.password !== "" ||
      parsed.searchParams.get("schema") !== "public" ||
      !/^vidora_comment_captcha_it_[a-z\d]+$/u.test(databaseName) ||
      parsedDatabase !== databaseName ||
      !isAbsolute(dataPath) ||
      !dataPath.toLowerCase().startsWith(`${tempRoot}${sep.toLowerCase()}`)
    ) {
      throw new Error("Refusing CAPTCHA integration database; expected a loopback-only disposable PostgreSQL cluster under the system temp directory.");
    }

    const identity = await prisma.$queryRaw<Array<{
      databaseName: string;
      address: string | null;
      port: number;
      dataDirectory: string;
    }>>`
      SELECT current_database() AS "databaseName",
             inet_server_addr()::text AS address,
             inet_server_port() AS port,
             current_setting('data_directory') AS "dataDirectory"
    `;
    const actual = identity[0];
    if (
      !actual ||
      actual.databaseName !== databaseName ||
      !actual.address?.startsWith("127.0.0.1") ||
      actual.port !== testPort ||
      normalize(actual.dataDirectory).toLowerCase() !== normalize(dataPath).toLowerCase()
    ) {
      throw new Error("Prisma did not connect to the verified disposable CAPTCHA test database.");
    }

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
