import "dotenv/config";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

interface LessonVideoManifestEntry {
  lesson_id: string;
  path: string;
  resolution?: string;
  status?: string;
}

const manifestCandidates = [
  path.resolve(process.cwd(), "..", "generated-videos", "production-manifest.json"),
  path.resolve(process.cwd(), "generated-videos", "production-manifest.json"),
];
const manifestPath = manifestCandidates.find((candidate) => fs.existsSync(candidate));
if (!manifestPath) throw new Error("generated-videos/production-manifest.json was not found.");

const entries = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as LessonVideoManifestEntry[];
const ffmpegPath = process.env.FFMPEG_PATH?.trim() || "ffmpeg";
const targets = [720, 480];
let generated = 0;

for (const entry of entries) {
  if (entry.status && entry.status !== "SUCCESS") continue;
  if (!fs.existsSync(entry.path)) continue;
  const sourceHeight = Number(entry.resolution?.match(/\d+x(\d+)/u)?.[1]);
  if (!Number.isFinite(sourceHeight) || sourceHeight <= 0) {
    console.warn(`Skipping ${entry.lesson_id}: source resolution is missing from the manifest.`);
    continue;
  }

  const parsed = path.parse(entry.path);
  for (const height of targets) {
    if (height >= sourceHeight) continue;
    const output = path.join(parsed.dir, `${parsed.name}.${height}p${parsed.ext}`);
    if (fs.existsSync(output)) continue;

    console.log(`Creating ${height}p rendition for ${entry.lesson_id}`);
    const result = spawnSync(ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-y", "-i", entry.path,
      "-vf", `scale=-2:${height}:flags=lanczos`,
      "-map", "0:v:0", "-map", "0:a?",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart",
      output,
    ], { stdio: "inherit" });

    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`FFmpeg failed to create ${output} (exit ${result.status}).`);
    generated += 1;
  }
}

console.log(`Finished. Created ${generated} local rendition(s).`);
