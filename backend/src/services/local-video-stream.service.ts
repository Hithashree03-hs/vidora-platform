import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

export interface LocalVideoRendition {
  height: number;
  path: string;
}

interface LessonVideoManifestEntry {
  lesson_id: string;
  path: string;
  resolution?: string;
}

function getLessonVideoManifestEntry(lessonId: string): LessonVideoManifestEntry | null {
  const candidateManifests = [
    path.resolve(process.cwd(), "assets", "videos", "production-manifest.json"),
    path.resolve(process.cwd(), "backend", "assets", "videos", "production-manifest.json"),
    path.resolve(process.cwd(), "..", "generated-videos", "production-manifest.json"),
    path.resolve(process.cwd(), "generated-videos", "production-manifest.json"),
  ];
  for (const manifestPath of candidateManifests) {
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as LessonVideoManifestEntry[];
      const entry = manifest.find((item) => item.lesson_id === lessonId);
      if (entry) {
        if (fs.existsSync(entry.path)) return entry;
        const manifestDir = path.dirname(manifestPath);
        const relativeCandidate = path.resolve(manifestDir, entry.path);
        if (fs.existsSync(relativeCandidate)) return { ...entry, path: relativeCandidate };
        const basenameCandidate = path.resolve(manifestDir, path.basename(entry.path));
        if (fs.existsSync(basenameCandidate)) return { ...entry, path: basenameCandidate };
      }
    } catch {
      // Ignore a missing or malformed local media manifest and try the next location.
    }
  }
  return null;
}

export function getLocalVideoPathForLesson(lessonId: string): string | null {
  return getLessonVideoManifestEntry(lessonId)?.path ?? null;
}

export function getLocalVideoRenditionsForLesson(lessonId: string): LocalVideoRendition[] {
  const entry = getLessonVideoManifestEntry(lessonId);
  if (!entry) return [];

  const renditions: LocalVideoRendition[] = [];
  const sourceHeight = Number(entry.resolution?.match(/\d+x(\d+)/u)?.[1]);
  if (Number.isFinite(sourceHeight) && sourceHeight > 0) {
    renditions.push({ height: sourceHeight, path: entry.path });
  }

  const parsed = path.parse(entry.path);
  for (const height of [1080, 720, 480, 360]) {
    const renditionPath = path.join(parsed.dir, `${parsed.name}.${height}p${parsed.ext}`);
    if (fs.existsSync(renditionPath)) renditions.push({ height, path: renditionPath });
  }

  return [...new Map(renditions.map((rendition) => [rendition.height, rendition])).values()]
    .sort((left, right) => right.height - left.height);
}

export function getLocalVideoPathAtMaxHeight(lessonId: string, maxHeight: number): string | null {
  return getLocalVideoRenditionsForLesson(lessonId)
    .find((rendition) => rendition.height <= maxHeight)?.path ?? null;
}

export function createLocalFileStreamResponse(filePath: string, rangeHeader?: string) {
  const stat = fs.statSync(filePath);
  const totalSize = stat.size;

  let status = 200;
  let start = 0;
  let end = totalSize - 1;
  let contentLength = totalSize;
  let contentRange: string | null = null;

  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const parts = rangeHeader.replace(/bytes=/u, "").split("-");
    const parsedStart = parseInt(parts[0], 10);
    const parsedEnd = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

    if (!isNaN(parsedStart) && parsedStart < totalSize) {
      start = Math.max(0, parsedStart);
      end = !isNaN(parsedEnd) && parsedEnd < totalSize ? parsedEnd : totalSize - 1;
      contentLength = end - start + 1;
      status = 206;
      contentRange = `bytes ${start}-${end}/${totalSize}`;
    }
  }

  const nodeStream = fs.createReadStream(filePath, { start, end });
  const webStream = Readable.toWeb(nodeStream);

  const headersMap = new Map<string, string>([
    ["content-type", "video/mp4"],
    ["content-length", String(contentLength)],
    ["accept-ranges", "bytes"],
  ]);
  if (contentRange) {
    headersMap.set("content-range", contentRange);
  }

  return {
    status,
    ok: true,
    headers: {
      get(name: string): string | null {
        return headersMap.get(name.toLowerCase()) ?? null;
      },
    },
    body: webStream,
  };
}
