import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../config/prisma.js";

export type LessonSubtitleInput = {
  language: string;
  label: string;
  url: string;
};

export type LessonSubtitleOption = LessonSubtitleInput & { id: string };

export class LessonSubtitleError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = "LessonSubtitleError";
  }
}

function isSubtitleTableMissing(error: unknown): boolean {
  const candidate = error as { code?: unknown; meta?: { code?: unknown; message?: unknown } };
  const detail = `${candidate?.meta?.message ?? ""} ${error instanceof Error ? error.message : ""}`;
  return candidate?.code === "42P01" ||
    (candidate?.code === "P2010" && (candidate.meta?.code === "42P01" || /LessonSubtitle[\s\S]*does not exist/iu.test(detail)));
}

function canonicalLanguage(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 35) return null;
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch {
    return null;
  }
}

function validWebVttUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) return false;
  try {
    const sameOriginPath = value.startsWith("/") && !value.startsWith("//");
    const url = sameOriginPath ? new URL(value, "https://vidora.invalid") : new URL(value);
    const validPath = url.pathname.toLowerCase().endsWith(".vtt");
    const safeUrl = !url.username && !url.password && !url.hash;
    if (sameOriginPath) return safeUrl && validPath && url.origin === "https://vidora.invalid";
    if (url.protocol === "https:") {
      return safeUrl && !url.port && validPath;
    }

    const developmentLoopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
    return process.env.NODE_ENV === "development" && url.protocol === "http:" && safeUrl &&
      developmentLoopbackHosts.has(url.hostname.toLowerCase()) && validPath;
  } catch {
    return false;
  }
}

const builtInEnglishTracksByTitle: Readonly<Record<string, string>> = Object.freeze({
  "introduction to web development": "/subtitles/01-introduction-to-web-development.vtt",
  "html and css fundamentals": "/subtitles/02-html-and-css-fundamentals.vtt",
  "javascript essentials": "/subtitles/03-javascript-essentials.vtt",
  "python basics": "/subtitles/01-python-basics.vtt",
  "functions and data structures": "/subtitles/02-functions-and-data-structures.vtt",
  "working with files": "/subtitles/03-working-with-files.vtt",
  "introduction to ui/ux": "/subtitles/01-introduction-to-ui-ux.vtt",
  "wireframes and prototypes": "/subtitles/02-wireframes-and-prototypes.vtt",
  "usability and testing": "/subtitles/03-usability-and-testing.vtt",
});

export function validateLessonSubtitleInputs(value: unknown): LessonSubtitleInput[] {
  if (!Array.isArray(value) || value.length > 20) {
    throw new LessonSubtitleError("Subtitles must be an array of at most 20 WebVTT tracks.", 400);
  }

  const seenLanguages = new Set<string>();
  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new LessonSubtitleError(`Subtitle track ${index + 1} must be an object.`, 400);
    }
    const raw = item as Record<string, unknown>;
    const language = canonicalLanguage(raw.language);
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!language) {
      throw new LessonSubtitleError(`Subtitle track ${index + 1} must have a valid BCP 47 language tag.`, 400);
    }
    const languageKey = language.toLowerCase();
    if (seenLanguages.has(languageKey)) {
      throw new LessonSubtitleError(`Subtitle language "${language}" is listed more than once.`, 400);
    }
    if (!label || label.length > 100) {
      throw new LessonSubtitleError(`Subtitle track ${index + 1} must have a label of 1 to 100 characters.`, 400);
    }
    if (!validWebVttUrl(url)) {
      throw new LessonSubtitleError(`Subtitle track ${index + 1} must use an HTTPS URL ending in .vtt.`, 400);
    }
    seenLanguages.add(languageKey);
    return { language, label, url };
  });
}

type ExistingSubtitle = {
  id?: string;
  language?: string | null;
  label?: string | null;
  url?: string | null;
};

export function resolveLessonSubtitleOptions(input: {
  captionUrl?: string | null;
  captionLanguage?: string | null;
  subtitles?: ExistingSubtitle[] | null;
}): LessonSubtitleOption[] {
  const options: LessonSubtitleOption[] = [];
  const seenLanguages = new Set<string>();

  for (const subtitle of input.subtitles ?? []) {
    const language = canonicalLanguage(subtitle.language);
    const label = typeof subtitle.label === "string" ? subtitle.label.trim() : "";
    const url = subtitle.url?.trim();
    if (!language || !label || !url || !validWebVttUrl(url)) continue;
    const key = language.toLowerCase();
    if (seenLanguages.has(key)) continue;
    seenLanguages.add(key);
    options.push({ id: subtitle.id || `subtitle-${key}`, language, label, url });
  }

  // Preserve the original single-track Lesson fields as a backward-compatible source.
  const legacyUrl = input.captionUrl?.trim();
  if (legacyUrl && validWebVttUrl(legacyUrl)) {
    const language = canonicalLanguage(input.captionLanguage) ?? "und";
    if (!seenLanguages.has(language.toLowerCase())) {
      options.push({
        id: `legacy-${language.toLowerCase()}`,
        language,
        label: input.captionLanguage?.trim() || "Captions",
        url: legacyUrl,
      });
    }
  }

  return options;
}

export async function replaceLessonSubtitles(lessonId: string, input: unknown) {
  const subtitles = validateLessonSubtitleInputs(input);
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: { id: true },
  });
  if (!lesson) throw new LessonSubtitleError("Lesson not found.", 404);

  return prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`DELETE FROM "LessonSubtitle" WHERE "lessonId" = ${lessonId}`;
    for (const subtitle of subtitles) {
      await transaction.$executeRaw`INSERT INTO "LessonSubtitle" ("id", "lessonId", "language", "label", "url")
        VALUES (${randomUUID()}, ${lessonId}, ${subtitle.language}, ${subtitle.label}, ${subtitle.url})`;
    }
    return transaction.$queryRaw<LessonSubtitleOption[]>`SELECT "id", "language", "label", "url"
      FROM "LessonSubtitle" WHERE "lessonId" = ${lessonId} ORDER BY "language" ASC`;
  });
}

export async function loadLessonSubtitleOptions<T extends {
  id: string;
  title?: string;
  captionUrl?: string | null;
  captionLanguage?: string | null;
}>(lessons: T[]): Promise<Map<string, LessonSubtitleOption[]>> {
  const optionsByLesson = new Map<string, LessonSubtitleOption[]>();
  if (!lessons.length) return optionsByLesson;

  const lessonIds = lessons.map((lesson) => lesson.id);
  let configured: Array<LessonSubtitleOption & { lessonId: string }> = [];
  try {
    configured = await prisma.$queryRaw<Array<LessonSubtitleOption & { lessonId: string }>>`
      SELECT "id", "lessonId", "language", "label", "url"
      FROM "LessonSubtitle"
      WHERE "lessonId" IN (${Prisma.join(lessonIds)})
      ORDER BY "lessonId" ASC, "language" ASC`;
  } catch (error) {
    // Keep bundled lesson tracks usable while an existing database is waiting
    // for the LessonSubtitle migration; do not hide unrelated database errors.
    if (!isSubtitleTableMissing(error)) throw error;
  }

  for (const row of configured) {
    const group = optionsByLesson.get(row.lessonId) ?? [];
    group.push(row);
    optionsByLesson.set(row.lessonId, group);
  }
  for (const lesson of lessons) {
    optionsByLesson.set(lesson.id, resolveLessonSubtitleOptions({
      captionUrl: lesson.captionUrl,
      captionLanguage: lesson.captionLanguage,
      subtitles: [
        ...(optionsByLesson.get(lesson.id) ?? []),
        ...(lesson.title && builtInEnglishTracksByTitle[lesson.title.trim().toLowerCase()]
          ? [{
              language: "en",
              label: "English",
              url: builtInEnglishTracksByTitle[lesson.title.trim().toLowerCase()],
            }]
          : []),
      ],
    }));
  }
  return optionsByLesson;
}
