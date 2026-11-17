import "dotenv/config";
import prisma from "../config/prisma.js";

async function main() {
  console.log("================================================================================");
  console.log("                     VIDORA COURSE MEDIA AUDIT MATRIX                          ");
  console.log("================================================================================");

  const courses = await prisma.course.findMany({
    where: { published: true },
    orderBy: { createdAt: "desc" },
    include: {
      lessons: {
        orderBy: { position: "asc" },
        include: {
          downloads: {
            where: { fileSizeBytes: { not: null } },
            take: 1,
            select: { fileSizeBytes: true },
          },
        },
      },
    },
  });

  for (const course of courses) {
    console.log(`\n📚 COURSE: ${course.title} (ID: ${course.id})`);
    console.log("--------------------------------------------------------------------------------");
    for (const lesson of course.lessons) {
      const ytStatus = lesson.youtubeVideoId ? `YouTube (${lesson.youtubeVideoId})` : "No YouTube";
      const sizeStr = lesson.downloads[0]?.fileSizeBytes
        ? `${(Number(lesson.downloads[0].fileSizeBytes) / 1024 / 1024).toFixed(1)} MB`
        : "Size pending";

      let downloadBadge = "❌ No MP4";
      if (lesson.videoUrl) {
        downloadBadge = `✅ MP4 Ready (${sizeStr})`;
      } else if (lesson.youtubeVideoId) {
        downloadBadge = `⚠️ Needs Upload (YouTube only)`;
      }

      console.log(`   ${lesson.position}. "${lesson.title}"`);
      console.log(`      Playback: ${ytStatus}${lesson.videoUrl ? ` + Hosted Stream` : ""}`);
      console.log(`      Download: ${downloadBadge}`);
      if (lesson.videoUrl) {
        console.log(`      URL:      ${lesson.videoUrl}`);
      }
    }
  }

  console.log("\n================================================================================");
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
