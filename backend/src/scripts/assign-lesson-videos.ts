
/**
 * Script: assign-lesson-videos.ts
 * Assigns free public-domain MP4 video URLs to all lessons and clears
 * youtubeVideoId so they become playable & downloadable through Vidora.
 *
 * Videos are sourced from archive.org (already in DOWNLOAD_ALLOWED_HOSTS).
 * Run with: npx ts-node --esm src/scripts/assign-lesson-videos.ts
 *    OR:    npx tsx src/scripts/assign-lesson-videos.ts
 */

import "dotenv/config";
import prisma from "../config/prisma.js";

// Free short public-domain MP4s from archive.org (HTTPS direct links)
const VIDEO_POOL: Record<string, { url: string; durationSec: number }> = {
  // Web Development
  "Introduction to Web Development": {
    url: "https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4",
    durationSec: 596,
  },
  "HTML and CSS Fundamentals": {
    url: "https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4",
    durationSec: 653,
  },
  "JavaScript Essentials": {
    url: "https://archive.org/download/Popeye_forPresident/Popeye_forPresident_512kb.mp4",
    durationSec: 420,
  },
  // Python
  "Python Basics": {
    url: "https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4",
    durationSec: 596,
  },
  "Functions and Data Structures": {
    url: "https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4",
    durationSec: 653,
  },
  "Working with Files": {
    url: "https://archive.org/download/Popeye_forPresident/Popeye_forPresident_512kb.mp4",
    durationSec: 420,
  },
  // Design
  "Introduction to UI/UX": {
    url: "https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4",
    durationSec: 596,
  },
  "Wireframes and Prototypes": {
    url: "https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4",
    durationSec: 653,
  },
  "Usability and Testing": {
    url: "https://archive.org/download/Popeye_forPresident/Popeye_forPresident_512kb.mp4",
    durationSec: 420,
  },
};

// Fallback for any lesson not in the pool above
const FALLBACK_VIDEO = {
  url: "https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4",
  durationSec: 596,
};

async function main() {
  const lessons = await prisma.lesson.findMany({
    select: { id: true, title: true },
    orderBy: { title: "asc" },
  });

  console.log(`Found ${lessons.length} lessons. Assigning video URLs…`);
  let updated = 0;

  for (const lesson of lessons) {
    const video = VIDEO_POOL[lesson.title] ?? FALLBACK_VIDEO;
    await prisma.lesson.update({
      where: { id: lesson.id },
      data: {
        videoUrl: video.url,
        durationSec: video.durationSec,
        youtubeVideoId: null,
        externalLearningUrl: null,
      },
    });
    console.log(`  ✓ "${lesson.title}" → ${new URL(video.url).pathname.split("/").at(-1)}`);
    updated++;
  }

  console.log(`\nDone! Updated ${updated} lesson(s).`);
  console.log("All lessons now have hosted MP4 videos and are downloadable.");
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
