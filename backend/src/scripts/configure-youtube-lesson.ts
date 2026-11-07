import "dotenv/config";
import prisma from "../config/prisma.js";
import { validateYouTubeVideoId } from "../services/youtube-video.service.js";

function parseArgs(args: string[]) {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error("Use --course <title> --lesson <title> --video-id <11-character-id>.");
    }
    if (values.has(key)) throw new Error(`Argument ${key} was provided more than once.`);
    if (!["--course", "--lesson", "--video-id"].includes(key)) throw new Error(`Unknown argument ${key}.`);
    values.set(key, value);
    index += 1;
  }
  const course = values.get("--course")?.trim();
  const lesson = values.get("--lesson")?.trim();
  const videoId = values.get("--video-id");
  if (!course || !lesson || !videoId) throw new Error("Required: --course <title> --lesson <title> --video-id <11-character-id>.");
  return { course, lesson, videoId: validateYouTubeVideoId(videoId) };
}

async function main() {
  const input = parseArgs(process.argv.slice(2));
  const course = await prisma.course.findUnique({ where: { title: input.course }, select: { id: true } });
  if (!course) throw new Error("Course not found.");
  const lessons = await prisma.lesson.findMany({
    where: { courseId: course.id, title: input.lesson },
    select: { id: true },
  });
  if (lessons.length !== 1) {
    throw new Error(lessons.length === 0 ? "Lesson not found in that course." : "Lesson title is ambiguous in that course.");
  }

  await prisma.lesson.update({
    where: { id: lessons[0].id },
    data: {
      youtubeVideoId: input.videoId,
      videoUrl: null,
      externalLearningUrl: null,
      durationSec: 0,
    },
  });
  console.log(`Configured YouTube video ${input.videoId} for "${input.course}" / "${input.lesson}".`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Could not configure YouTube lesson.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
