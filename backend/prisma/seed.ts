
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  // Free public-domain MP4s from archive.org (already in DOWNLOAD_ALLOWED_HOSTS)
  const VIDEO_URLS = {
    intro: "https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4",
    core:  "https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4",
    adv:   "https://archive.org/download/Popeye_forPresident/Popeye_forPresident_512kb.mp4",
  };

  const courses = [
    {
      title: "Complete Web Development",
      description:
        "Learn HTML, CSS, JavaScript, React, and backend development by building practical projects.",
      category: "Development",
      thumbnail: null,
      published: true,
      lessons: [
        { title: "Introduction to Web Development", durationSec: 596, videoUrl: VIDEO_URLS.intro },
        { title: "HTML and CSS Fundamentals",        durationSec: 653, videoUrl: VIDEO_URLS.core  },
        { title: "JavaScript Essentials",            durationSec: 420, videoUrl: VIDEO_URLS.adv   },
      ],
    },
    {
      title: "Python Programming Masterclass",
      description:
        "Build a strong Python foundation with practical programming exercises.",
      category: "Programming",
      thumbnail: null,
      published: true,
      lessons: [
        { title: "Python Basics",                 durationSec: 596, videoUrl: VIDEO_URLS.intro },
        { title: "Functions and Data Structures", durationSec: 653, videoUrl: VIDEO_URLS.core  },
        { title: "Working with Files",            durationSec: 420, videoUrl: VIDEO_URLS.adv   },
      ],
    },
    {
      title: "UI/UX Design Fundamentals",
      description:
        "Explore user research, wireframing, visual design, and prototyping.",
      category: "Design",
      thumbnail: null,
      published: true,
      lessons: [
        { title: "Introduction to UI/UX",     durationSec: 596, videoUrl: VIDEO_URLS.intro },
        { title: "Wireframes and Prototypes", durationSec: 653, videoUrl: VIDEO_URLS.core  },
        { title: "Usability and Testing",     durationSec: 420, videoUrl: VIDEO_URLS.adv   },
      ],
    },
  ];

  for (const courseData of courses) {
    const { lessons, ...courseFields } = courseData;

    const course = await prisma.course.upsert({
      where: { title: courseData.title },
      update: courseFields,
      create: courseFields,
    });

    for (const [index, lesson] of lessons.entries()) {
      const position = index + 1;
      await prisma.lesson.upsert({
        where: {
          courseId_position: { courseId: course.id, position },
        },
        update: {
          title: lesson.title,
          videoUrl: lesson.videoUrl,
          durationSec: lesson.durationSec,
          youtubeVideoId: null,
          externalLearningUrl: null,
        },
        create: {
          title: lesson.title,
          durationSec: lesson.durationSec,
          videoUrl: lesson.videoUrl,
          youtubeVideoId: null,
          externalLearningUrl: null,
          position,
          courseId: course.id,
        },
      });
    }
  }

  console.log(`Seeded ${courses.length} courses with hosted MP4 video URLs.`);
  console.log("All lessons are now downloadable via archive.org.");
}

main()
  .catch((error: unknown) => {
    console.error("Seeding failed:", error);
    throw error;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
