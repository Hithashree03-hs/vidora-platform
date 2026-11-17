import prisma from "../config/prisma.js";

async function main() {
  const lesson = await prisma.lesson.update({
    where: { id: "cmv58nseg000izjyklzcyewtn" },
    data: {
      durationSec: 305,
      videoUrl: "https://res.cloudinary.com/xhrqpyre/video/upload/01-introduction-to-ui-ux.mp4",
    },
  });
  console.log("Updated UI/UX Introduction lesson:", {
    id: lesson.id,
    title: lesson.title,
    durationSec: lesson.durationSec,
    videoUrl: lesson.videoUrl,
  });
}

main().finally(() => prisma.$disconnect());
