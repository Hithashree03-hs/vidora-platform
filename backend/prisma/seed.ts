import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "..", ".env") });
dotenv.config();

const prisma = new PrismaClient();

export const SEED_COURSES = [
  {
    id: "cmv58mxuf0000zjfozuf578x6",
    title: "Complete Web Development",
    description: "Learn HTML, CSS, JavaScript, React, and backend development by building practical projects.",
    category: "Development",
    thumbnail: null,
    published: true,
    minimumPlan: "FREE" as const,
    lessons: [
      {
        id: "cmv58nsd50004zjyk0woo53aw",
        title: "Introduction to Web Development",
        description: "Explore the core architecture of the modern web, HTTP client-server model, and full-stack overview.",
        durationSec: 103,
        position: 1,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-web-development.mp4",
        youtubeVideoId: "3n_V2ckQSUA",
      },
      {
        id: "cmv58nsd50005zjykeil77y0w",
        title: "HTML and CSS Fundamentals",
        description: "Master modern semantic HTML5 and responsive styling using CSS Flexbox and Grid layouts.",
        durationSec: 100,
        position: 2,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/02-html-and-css-fundamentals.mp4",
        youtubeVideoId: "a_iQb1lnAEQ",
      },
      {
        id: "cmv58nsd50006zjykomn4mltm",
        title: "JavaScript Essentials",
        description: "Understand JavaScript variables, functions, closures, DOM manipulation, and asynchronous Promises.",
        durationSec: 98,
        position: 3,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/03-javascript-essentials.mp4",
        youtubeVideoId: "PkZNo7MFNFg",
      },
    ],
  },
  {
    id: "cmv58mxv00007zjfotxcbqonc",
    title: "Python Programming Masterclass",
    description: "Build a strong Python foundation with practical programming exercises.",
    category: "Programming",
    thumbnail: null,
    published: true,
    minimumPlan: "FREE" as const,
    lessons: [
      {
        id: "cmv58nsec000bzjykyunm5y1n",
        title: "Python Basics",
        description: "Discover Python syntax, data types, string formatting, arithmetic operators, and control structures.",
        durationSec: 100,
        position: 1,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-python-basics.mp4",
        youtubeVideoId: "kqtD5dpn9C8",
      },
      {
        id: "cmv58nsec000czjykf0rjlt6g",
        title: "Functions and Data Structures",
        description: "Deep dive into lists, dictionaries, tuples, sets, and reusable functions with parameter validation.",
        durationSec: 97,
        position: 2,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/02-functions-and-data-structures.mp4",
        youtubeVideoId: "862X_FFhbrY",
      },
      {
        id: "cmv58nsec000dzjyku9eo8f2s",
        title: "Working with Files",
        description: "Read and write structured text, CSV, and JSON files safely with Python context managers.",
        durationSec: 93,
        position: 3,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/03-working-with-files.mp4",
        youtubeVideoId: "PXySDMxOPnI",
      },
    ],
  },
  {
    id: "cmv58mxv2000ezjfol0z91f0c",
    title: "UI/UX Design Fundamentals",
    description: "Explore user research, wireframing, visual design, and prototyping.",
    category: "Design",
    thumbnail: null,
    published: true,
    minimumPlan: "FREE" as const,
    lessons: [
      {
        id: "cmv58nseg000izjyklzcyewtn",
        title: "Introduction to UI/UX",
        description: "Principles of human-centered product design, user personas, journey mapping, and empathy.",
        durationSec: 305,
        position: 1,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-ui-ux.mp4",
        youtubeVideoId: "2QQQtiFwXjU",
      },
      {
        id: "cmv58nseg000jzjyk7yvqh5lb",
        title: "Wireframes and Prototypes",
        description: "Translate problem spaces into low-fidelity paper wireframes and interactive clickable prototypes.",
        durationSec: 100,
        position: 2,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/02-wireframes-and-prototypes.mp4",
        youtubeVideoId: "I5u2QOH18W8",
      },
      {
        id: "cmv58nseg000kzjykeptvwtd8",
        title: "Usability and Testing",
        description: "Plan, execute, and analyze moderated usability test sessions to discover accessibility friction.",
        durationSec: 104,
        position: 3,
        videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/03-usability-and-testing.mp4",
        youtubeVideoId: "nYCJTea1AUQ",
      },
    ],
  },
];

export async function seedDatabase() {
  console.log("Starting idempotent production course seeding...");

  for (const courseData of SEED_COURSES) {
    const { lessons, ...courseFields } = courseData;

    // Non-destructive upsert: updates published state and descriptions without modifying id or foreign keys
    const course = await prisma.course.upsert({
      where: { title: courseData.title },
      update: {
        description: courseFields.description,
        category: courseFields.category,
        published: true,
        minimumPlan: courseFields.minimumPlan,
      },
      create: {
        id: courseFields.id,
        title: courseFields.title,
        description: courseFields.description,
        category: courseFields.category,
        thumbnail: courseFields.thumbnail,
        published: true,
        minimumPlan: courseFields.minimumPlan,
      },
    });

    console.log(`Course upserted: "${course.title}" (${course.id}) [published: ${course.published}]`);

    for (const lesson of lessons) {
      const lessonRecord = await prisma.lesson.upsert({
        where: {
          courseId_position: { courseId: course.id, position: lesson.position },
        },
        update: {
          title: lesson.title,
          description: lesson.description,
          durationSec: lesson.durationSec,
          videoUrl: lesson.videoUrl,
          youtubeVideoId: lesson.youtubeVideoId,
        },
        create: {
          id: lesson.id,
          title: lesson.title,
          description: lesson.description,
          durationSec: lesson.durationSec,
          videoUrl: lesson.videoUrl,
          youtubeVideoId: lesson.youtubeVideoId,
          position: lesson.position,
          courseId: course.id,
        },
      });

      console.log(`  - Lesson ${lessonRecord.position}: "${lessonRecord.title}" (${lessonRecord.id}) [${lessonRecord.durationSec}s]`);
    }
  }

  console.log(`\nSuccessfully verified and seeded ${SEED_COURSES.length} courses and 9 lessons.`);
  console.log("Existing user progress, subscriptions, and enrollments remain completely untouched.");
  console.log("No users, comments, or demo accounts were created or modified.");
}

async function main() {
  await seedDatabase();
}

main()
  .catch((error: unknown) => {
    console.error("Seeding failed with error:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
