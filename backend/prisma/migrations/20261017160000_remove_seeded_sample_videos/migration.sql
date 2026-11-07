-- The seeded flower clip is a short sample, not lesson content.
-- Clear only records that still point to that exact sample source.
UPDATE "Lesson"
SET "videoUrl" = NULL,
    "durationSec" = 0
WHERE "videoUrl" = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
