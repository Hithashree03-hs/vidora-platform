import "dotenv/config";
import fs from "fs";
import path from "path";
import prisma from "../config/prisma.js";
import { attachLessonMedia } from "../services/video-management.service.js";

const MANIFEST_PATH = path.resolve(process.cwd(), "..", "generated-videos", "production-manifest.json");

async function main() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`Manifest not found at ${MANIFEST_PATH}`);
    process.exit(1);
  }

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf-8"));
  console.log("================================================================================");
  console.log("            VIDORA BATCH LESSON MEDIA ATTACHMENT RUNNER                         ");
  console.log("================================================================================");

  let successCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const item of manifest) {
    const filename = path.basename(item.path);
    // Standard Cloudinary URL format for xhrqpyre
    const targetUrl = item.cloudinary_url || `https://res.cloudinary.com/xhrqpyre/video/upload/${filename}`;
    
    console.log(`\nInspecting: ${item.course_title} -> ${item.lesson_title}`);
    console.log(`  Lesson ID: ${item.lesson_id}`);
    console.log(`  Target Media URL: ${targetUrl}`);

    // Pre-attachment check: Verify lesson exists and check if already attached
    const existingLesson = await prisma.lesson.findUnique({
      where: { id: item.lesson_id },
      select: { id: true, title: true, videoUrl: true, youtubeVideoId: true },
    });

    if (!existingLesson) {
      console.log(`  ❌ Skipped: Lesson not found in database (${item.lesson_id})`);
      failedCount++;
      continue;
    }

    if (existingLesson.videoUrl) {
      console.log(`  ⏩ SKIPPED: Lesson "${existingLesson.title}" already has an attached video URL:`);
      console.log(`     Existing URL: ${existingLesson.videoUrl}`);
      console.log(`     Preserving existing attachment and YouTube ID (${existingLesson.youtubeVideoId})`);
      skippedCount++;
      continue;
    }

    try {
      const result = await attachLessonMedia(item.lesson_id, targetUrl, {
        durationSec: Math.round(item.duration_sec),
        overwrite: false,
      });
      console.log(`  ✅ Successfully attached! (Download ready: ${result.data.hasDownloadableMp4})`);
      successCount++;
    } catch (err: any) {
      console.log(`  ⚠️ Upstream probe pending: ${err.message}`);
      failedCount++;
    }
  }

  console.log("\n================================================================================");
  console.log(`Result: ${successCount} attached, ${skippedCount} safely skipped, ${failedCount} errors/missing, total manifest entries: ${manifest.length}.`);
  console.log("================================================================================");
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
