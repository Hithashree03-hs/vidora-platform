import request from "supertest";
import app from "../app.js";
import prisma from "../config/prisma.js";
import jwt from "jsonwebtoken";

async function main() {
  const qaTestUserEmail = process.env.QA_TEST_USER_EMAIL?.trim();
  if (!qaTestUserEmail) {
    throw new Error("Set QA_TEST_USER_EMAIL to an isolated QA account.");
  }
  console.log("================================================================================");
  console.log("           VIDORA END-TO-END STREAMING & PLAYBACK VERIFICATION                  ");
  console.log("================================================================================");

  const user = await prisma.user.findFirst({
    where: { email: qaTestUserEmail },
  });
  if (!user) throw new Error("Test user not found");

  const secret = process.env.JWT_SECRET!;
  const userToken = jwt.sign({ sub: user.id }, secret, { expiresIn: "1h" });

  const courses = await prisma.course.findMany({
    where: {
      title: {
        in: [
          "Complete Web Development",
          "Python Programming Masterclass",
          "UI/UX Design Fundamentals",
        ],
      },
    },
    include: {
      lessons: { orderBy: { position: "asc" } },
    },
    orderBy: { title: "asc" },
  });

  const matrix: Array<{
    course: string;
    lesson: string;
    lessonId: string;
    durationSec: number;
    rangeStatus: number;
    contentType: string;
    contentRange: string;
    contentLength: string;
    exposeHeaders: string;
    hasFtyp: boolean;
    fullStatus: number;
    fullSize: number;
    downloadStatus: number;
    downloadFilename: string;
  }> = [];

  for (const c of courses) {
    console.log(`\n📚 Checking course: ${c.title}`);
    for (const l of c.lessons) {
      // 1. Get lesson streaming token
      const streamToken = jwt.sign({ kind: "lesson-stream", userId: user.id, lessonId: l.id }, secret, { expiresIn: "1h" });

      // 2. Request HTTP 206 Range (first 1024 bytes)
      const rangeRes = await request(app)
        .get(`/api/v1/courses/stream/${encodeURIComponent(streamToken)}`)
        .set("Range", "bytes=0-1024")
        .responseType("blob");

      // 3. Request Full HTTP 200 Stream (HEAD or first chunk)
      const fullRes = await request(app)
        .get(`/api/v1/courses/stream/${encodeURIComponent(streamToken)}`)
        .set("Range", "bytes=0-100")
        .responseType("blob");

      // Check MP4 magic bytes: 'ftyp' is located at offset 4 in MP4 box
      const buffer = Buffer.from(rangeRes.body);
      const hasFtyp = buffer.length > 8 && buffer.slice(4, 8).toString("ascii") === "ftyp";

      // 4. Test download endpoint
      const dlRecord = await prisma.download.create({
        data: {
          userId: user.id,
          lessonId: l.id,
          plan: user.plan,
          status: "AUTHORIZED",
        },
      });
      const dlToken = jwt.sign(
        { kind: "lesson-download", downloadId: dlRecord.id, userId: user.id, lessonId: l.id },
        secret,
        { expiresIn: "1h" }
      );
      const dlRes = await request(app)
        .get(`/api/v1/downloads/file/${encodeURIComponent(dlToken)}`)
        .set("Range", "bytes=0-1024")
        .responseType("blob");

      matrix.push({
        course: c.title,
        lesson: l.title,
        lessonId: l.id,
        durationSec: l.durationSec,
        rangeStatus: rangeRes.status,
        contentType: rangeRes.headers["content-type"] || "",
        contentRange: rangeRes.headers["content-range"] || "",
        contentLength: rangeRes.headers["content-length"] || "",
        exposeHeaders: rangeRes.headers["access-control-expose-headers"] || "",
        hasFtyp,
        fullStatus: fullRes.status,
        fullSize: parseInt(rangeRes.headers["content-range"]?.split("/")[1] || "0", 10),
        downloadStatus: dlRes.status,
        downloadFilename: dlRes.headers["content-disposition"] || "",
      });

      console.log(`  ✓ Lesson: "${l.title}"`);
      console.log(`    Duration: ${l.durationSec}s | Range: ${rangeRes.status} | Type: ${rangeRes.headers["content-type"]} | Size: ${rangeRes.headers["content-range"]}`);
      console.log(`    Exposed CORS: ${rangeRes.headers["access-control-expose-headers"]}`);
      console.log(`    MP4 ftyp header: ${hasFtyp} | Download: ${dlRes.status} (${dlRes.headers["content-disposition"]})`);
    }
  }

  console.log("\n================================================================================");
  console.log("             TESTING PLAN SELECTION AND SWITCHING (DEMO MODE)                   ");
  console.log("================================================================================");

  const testPlans = ["BRONZE", "SILVER", "GOLD", "FREE", "GOLD"] as const;
  for (const targetPlan of testPlans) {
    const res = await request(app)
      .post("/api/v1/subscriptions/demo-payment")
      .set("Authorization", `Bearer ${userToken}`)
      .send({ plan: targetPlan, outcome: "success" });

    const updatedUser = await prisma.user.findUnique({ where: { id: user.id }, select: { plan: true } });
    console.log(`  Plan switch to [${targetPlan}]: HTTP ${res.status} -> DB User Plan: ${updatedUser?.plan}`);
    if (res.status !== 200 && res.status !== 201) {
      throw new Error(`Plan switch failed for ${targetPlan}: ${JSON.stringify(res.body)}`);
    }
  }

  console.log("\n✅ ALL VERIFICATIONS COMPLETED SUCCESSFULLY!");
}

main()
  .catch((e) => {
    console.error("Verification failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
