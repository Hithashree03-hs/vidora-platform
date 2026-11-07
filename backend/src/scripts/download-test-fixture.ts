import "dotenv/config";
import prisma from "../config/prisma.js";
import { getAllowedVideoHosts, validateLessonMediaInput } from "../services/lesson-media-config.service.js";

const COURSE_TITLE = "Vidora Download Test - Cloudinary Sample MP4";
const COURSE_DESCRIPTION = "Dedicated local test fixture for the authorized Cloudinary MP4 download flow.";
const LESSON_TITLE = "Authorized Cloudinary MP4 Download Test";
const LESSON_URL = "https://res.cloudinary.com/xhrqpyre/video/upload/Introduction_to_UI_UX.mp4";
const COURSE_CATEGORY = "Testing";

type FixtureCourse = {
  id: string;
  title: string;
  description: string;
  category: string;
  published: boolean;
  minimumPlan: string;
  lessons: Array<{
    title: string;
    position: number;
    videoUrl: string | null;
    youtubeVideoId: string | null;
    externalLearningUrl: string | null;
  }>;
};

function requireLocalDatabase(): void {
  const value = process.env.DATABASE_URL;
  if (!value) throw new Error("DATABASE_URL is not configured.");

  let hostname: string;
  try {
    hostname = new URL(value).hostname.toLowerCase();
  } catch {
    throw new Error("DATABASE_URL is invalid; refusing to modify the database.");
  }

  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname)) {
    throw new Error("Refusing to modify a non-local database. Use a local development database for this fixture.");
  }
}

function isExpectedFixture(course: FixtureCourse): boolean {
  const [lesson] = course.lessons;
  return course.title === COURSE_TITLE &&
    course.description === COURSE_DESCRIPTION &&
    course.category === COURSE_CATEGORY &&
    course.published && course.minimumPlan === "FREE" &&
    course.lessons.length === 1 &&
    lesson?.title === LESSON_TITLE && lesson.position === 1 &&
    lesson.videoUrl === LESSON_URL && lesson.youtubeVideoId === null &&
    lesson.externalLearningUrl === null;
}

async function createFixture(): Promise<void> {
  requireLocalDatabase();
  validateLessonMediaInput(LESSON_URL, undefined, getAllowedVideoHosts(process.env.DOWNLOAD_ALLOWED_HOSTS));

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.course.findUnique({
      where: { title: COURSE_TITLE },
      include: { lessons: { orderBy: { position: "asc" } } },
    });

    if (existing) {
      if (!isExpectedFixture(existing)) {
        throw new Error(`A course named "${COURSE_TITLE}" already exists but does not match this fixture. It was left unchanged.`);
      }
      return { id: existing.id, created: false };
    }

    const course = await tx.course.create({
      data: {
        title: COURSE_TITLE,
        description: COURSE_DESCRIPTION,
        category: COURSE_CATEGORY,
        published: true,
        minimumPlan: "FREE",
        lessons: {
          create: [{
            title: LESSON_TITLE,
            description: "Download flow test media. Enroll through Vidora before downloading.",
            videoUrl: LESSON_URL,
            youtubeVideoId: null,
            externalLearningUrl: null,
            durationSec: 0,
            position: 1,
          }],
        },
      },
      include: { lessons: { orderBy: { position: "asc" } } },
    });

    if (!isExpectedFixture(course)) throw new Error("The created course did not match the expected test fixture.");
    return { id: course.id, created: true };
  });

  console.log(`${result.created ? "Created" : "Already exists; left unchanged"}: ${COURSE_TITLE} (${result.id}).`);
  console.log("The course is published on the Free plan. Enroll through Vidora to test the normal download authorization flow.");
}

async function cleanupFixture(): Promise<void> {
  requireLocalDatabase();

  const deleted = await prisma.$transaction(async (tx) => {
    const course = await tx.course.findUnique({
      where: { title: COURSE_TITLE },
      include: { lessons: { orderBy: { position: "asc" } } },
    });
    if (!course) return false;
    if (!isExpectedFixture(course)) {
      throw new Error(`The course named "${COURSE_TITLE}" no longer matches the fixture. It was left unchanged.`);
    }

    await tx.course.delete({ where: { id: course.id } });
    return true;
  });

  console.log(deleted
    ? `Removed only the dedicated fixture course "${COURSE_TITLE}" and its related test activity.`
    : `No fixture named "${COURSE_TITLE}" was found; nothing was changed.`);
}

async function main(): Promise<void> {
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || (mode !== "--create" && mode !== "--cleanup")) {
    throw new Error("Choose exactly one mode: --create or --cleanup.");
  }
  if (mode === "--create") await createFixture();
  else await cleanupFixture();
}

main()
  .catch((error: unknown) => {
    if (error instanceof Error && error.name === "Error") console.error(error.message);
    else console.error("Fixture operation failed. Database connection details were not printed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
