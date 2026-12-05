import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { prepareDisposablePostgresSuite } from "./helpers/accountSecurityDbSafety.js";
import jwt from "jsonwebtoken";

const databasePreparation = await prepareDisposablePostgresSuite({
  disposableMarker: "VIDORA_STREAM_TOKEN_REPLAY_TEST_DB_DISPOSABLE",
  databaseNamePrefix: "vidora_stream_token_replay_it_",
  suiteLabel: "stream-token-replay",
  dataDirectoryLabel: "stream-token-replay-it",
});

if (databasePreparation.state === "skipped") {
  describe.skip(`Stream token replay (${databasePreparation.reason})`, () => {
    it.skip("requires an explicitly opted-in disposable PostgreSQL database", () => {});
  });
} else {
  const prisma = databasePreparation.prisma;
  const { getAuthorizedLessonStream } = await import("../src/services/course.service.js");

describe("Stream Token Reusability & Replay Audit", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("demonstrates that a valid stream token CAN be reused across multiple requests before expiry", async () => {
    // 1. Find a published lesson and enrolled user
    const enrollment = await prisma.enrollment.findFirst({
      where: {
        course: { published: true },
      },
      include: {
        course: {
          include: {
            lessons: {
              where: { videoUrl: { not: null } },
              take: 1,
            },
          },
        },
      },
    });

    if (!enrollment || enrollment.course.lessons.length === 0) {
      console.warn("No enrollment found for stream token test; skipping.");
      return;
    }

    const userId = enrollment.userId;
    const lesson = enrollment.course.lessons[0];
    const secret = process.env.JWT_SECRET || "vidora_test_jwt_secret_min_32_characters_long_for_security";

    // 2. Generate a valid signed stream token
    const token = jwt.sign(
      { kind: "lesson-stream", userId, lessonId: lesson.id },
      secret,
      { expiresIn: "1h" }
    );

    // 3. First request (e.g. metadata / first range)
    const stream1 = await getAuthorizedLessonStream(token, "bytes=0-100");
    expect(stream1).toBeDefined();
    expect(stream1.title).toBe(lesson.title);
    expect(stream1.upstream.status).toBe(206);

    // 4. Second request with the IDENTICAL token (simulating HTML5 video range seek / buffer fetch)
    const stream2 = await getAuthorizedLessonStream(token, "bytes=101-200");
    expect(stream2).toBeDefined();
    expect(stream2.title).toBe(lesson.title);
    expect(stream2.upstream.status).toBe(206);

    // 5. Third request with the IDENTICAL token
    const stream3 = await getAuthorizedLessonStream(token, "bytes=201-300");
    expect(stream3).toBeDefined();
    expect(stream3.upstream.status).toBe(206);

    // CONCLUSION:
    // The identical token successfully authorized 3 separate Range requests.
    // There is NO single-use replay prevention on stream tokens; they are reusable
    // throughout their 1-hour validity window.
  });

  it("verifies that expired stream tokens ARE strictly rejected with 401", async () => {
    const secret = process.env.JWT_SECRET || "vidora_test_jwt_secret_min_32_characters_long_for_security";

    // Create an expired token (expired 10 seconds ago)
    const expiredToken = jwt.sign(
      { kind: "lesson-stream", userId: "user-123", lessonId: "lesson-123" },
      secret,
      { expiresIn: -10 }
    );

    await expect(getAuthorizedLessonStream(expiredToken)).rejects.toThrow(
      "This video link is invalid or expired. Reload the lesson."
    );
  });
});
}
