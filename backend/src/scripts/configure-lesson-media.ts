import "dotenv/config";
import prisma from "../config/prisma.js";
import { attachLessonMedia } from "../services/video-management.service.js";
import { getAllowedVideoHosts, validateLessonMediaInput } from "../services/lesson-media-config.service.js";

function parseArguments(args: string[]) {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key?.startsWith("--")) throw new Error("Arguments must use --name value format.");
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${key}.`);
    if (values.has(key)) throw new Error(`Argument ${key} was provided more than once.`);
    values.set(key, value);
    index += 1;
  }

  const allowed = new Set(["--course", "--lesson", "--url", "--duration-sec", "--overwrite"]);
  for (const key of values.keys()) {
    if (!allowed.has(key)) throw new Error(`Unknown argument ${key}.`);
  }
  const course = values.get("--course");
  const lesson = values.get("--lesson");
  const url = values.get("--url");
  if (!course?.trim() || !lesson?.trim() || !url?.trim()) {
    throw new Error("Required: --course <title> --lesson <title> --url <direct-https-mp4-url>.");
  }

  const overwriteVal = values.get("--overwrite")?.toLowerCase();
  const overwrite = overwriteVal === "true" || overwriteVal === "yes" || values.has("--overwrite");

  return { course: course.trim(), lesson: lesson.trim(), url, durationSec: values.get("--duration-sec"), overwrite };
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  validateLessonMediaInput(args.url, args.durationSec, getAllowedVideoHosts(process.env.DOWNLOAD_ALLOWED_HOSTS));
  const course = await prisma.course.findUnique({ where: { title: args.course }, select: { id: true } });
  if (!course) throw new Error("Course not found.");

  const lessons = await prisma.lesson.findMany({
    where: { courseId: course.id, title: args.lesson },
    select: { id: true, title: true, youtubeVideoId: true },
  });
  if (lessons.length !== 1) {
    throw new Error(lessons.length === 0 ? "Lesson not found in that course." : "Lesson title is ambiguous in that course.");
  }

  const duration = args.durationSec ? Number(args.durationSec) : undefined;
  const result = await attachLessonMedia(lessons[0].id, args.url, {
    durationSec: duration,
    overwrite: args.overwrite,
  });

  const sourceHost = new URL(args.url).hostname;
  console.log(`✓ Attached MP4 media for "${args.course}" / "${args.lesson}" from ${sourceHost}.`);
  console.log(`  File size: ${(result.data.fileSizeBytes / 1024 / 1024).toFixed(2)} MB`);
  console.log(`  YouTube playback preserved: ${result.data.hasYouTubePlayback ? `Yes (ID: ${result.data.youtubeVideoId})` : "None"}`);
  console.log(`  Download ready: Yes`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Could not configure lesson media.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
