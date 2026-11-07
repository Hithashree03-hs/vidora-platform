import "dotenv/config";
import prisma from "../config/prisma.js";
import { validateExternalLearningUrl } from "../services/external-learning.service.js";

function parseArguments(args: string[]) {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error("Use --course <title> --lesson <title> --url <https-url>.");
    }
    if (values.has(key)) throw new Error(`Argument ${key} was provided more than once.`);
    if (!["--course", "--lesson", "--url"].includes(key)) throw new Error(`Unknown argument ${key}.`);
    values.set(key, value);
    index += 1;
  }
  const course = values.get("--course")?.trim();
  const lesson = values.get("--lesson")?.trim();
  const url = values.get("--url");
  if (!course || !lesson || !url) throw new Error("Required: --course <title> --lesson <title> --url <https-url>.");
  return { course, lesson, url: validateExternalLearningUrl(url) };
}

async function main() {
  const input = parseArguments(process.argv.slice(2));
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
    data: { externalLearningUrl: input.url, videoUrl: null, durationSec: 0 },
  });
  console.log(`Configured external learning link for "${input.course}" / "${input.lesson}" (${new URL(input.url).hostname}).`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Could not configure external lesson link.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
