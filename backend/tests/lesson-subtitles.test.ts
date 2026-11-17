import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, transactionMock } = vi.hoisted(() => {
  const transactionMock = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
  };
  return {
    transactionMock,
    prismaMock: {
      lesson: { findUnique: vi.fn() },
      $queryRaw: vi.fn(),
      $transaction: vi.fn(),
    },
  };
});

vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import {
  LessonSubtitleError,
  loadLessonSubtitleOptions,
  replaceLessonSubtitles,
  resolveLessonSubtitleOptions,
  validateLessonSubtitleInputs,
} from "../src/services/subtitle.service.js";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.lesson.findUnique.mockResolvedValue({ id: "lesson-1" });
  prismaMock.$transaction.mockImplementation((callback: (transaction: typeof transactionMock) => unknown) =>
    callback(transactionMock));
  transactionMock.$executeRaw.mockResolvedValue(1);
  transactionMock.$queryRaw.mockResolvedValue([
    { id: "subtitle-en", language: "en", label: "English", url: "https://cdn.example.test/lesson.en.vtt" },
    { id: "subtitle-es", language: "es", label: "Español", url: "https://cdn.example.test/lesson.es.vtt" },
  ]);
});

afterEach(() => vi.unstubAllEnvs());

describe("lesson subtitle configuration and course delivery", () => {
  it("accepts HTTPS WebVTT URLs and canonical language tags", () => {
    expect(validateLessonSubtitleInputs([
      { language: "en-us", label: "English", url: "https://cdn.example.test/lesson.en.vtt?sig=abc" },
      { language: "es", label: "Español", url: "https://res.cloudinary.com/vidora/captions/lesson.es.vtt" },
    ])).toEqual([
      { language: "en-US", label: "English", url: "https://cdn.example.test/lesson.en.vtt?sig=abc" },
      { language: "es", label: "Español", url: "https://res.cloudinary.com/vidora/captions/lesson.es.vtt" },
    ]);
  });

  it("allows a localhost WebVTT URL only in development mode", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(validateLessonSubtitleInputs([
      { language: "en", label: "English", url: "http://localhost:5173/subtitles/python-basics-test.vtt" },
    ])).toHaveLength(1);

    vi.stubEnv("NODE_ENV", "production");
    expect(() => validateLessonSubtitleInputs([
      { language: "en", label: "English", url: "http://localhost:5173/subtitles/python-basics-test.vtt" },
    ])).toThrow("HTTPS URL ending in .vtt");
  });

  it("accepts a same-origin WebVTT asset path for bundled subtitle files", () => {
    expect(validateLessonSubtitleInputs([
      { language: "en", label: "English", url: "/subtitles/python-basics-test.vtt" },
    ])).toEqual([
      { language: "en", label: "English", url: "/subtitles/python-basics-test.vtt" },
    ]);
  });

  it.each([
    [{ language: "en", label: "English", url: "http://cdn.example.test/en.vtt" }],
    [{ language: "en", label: "English", url: "https://cdn.example.test/en.srt" }],
    [{ language: "not_a_tag", label: "Unknown", url: "https://cdn.example.test/en.vtt" }],
    [
      { language: "en", label: "English", url: "https://cdn.example.test/en.vtt" },
      { language: "EN", label: "Duplicate", url: "https://cdn.example.test/en2.vtt" },
    ],
  ])("rejects invalid or duplicate subtitle metadata", (input) => {
    expect(() => validateLessonSubtitleInputs(input)).toThrow(LessonSubtitleError);
  });

  it("delivers configured languages and preserves the legacy single caption track", () => {
    expect(resolveLessonSubtitleOptions({
      captionUrl: "https://cdn.example.test/legacy.en.vtt",
      captionLanguage: "en",
      subtitles: [
        { id: "es-track", language: "es", label: "Español", url: "https://cdn.example.test/lesson.es.vtt" },
        { id: "en-track", language: "en", label: "English", url: "https://cdn.example.test/lesson.en.vtt" },
        { id: "fake", language: "fr", label: "Français", url: "https://cdn.example.test/lesson.fr.srt" },
      ],
    })).toEqual([
      { id: "es-track", language: "es", label: "Español", url: "https://cdn.example.test/lesson.es.vtt" },
      { id: "en-track", language: "en", label: "English", url: "https://cdn.example.test/lesson.en.vtt" },
    ]);
  });

  it("does not invent a language option for a lesson without subtitle metadata", () => {
    expect(resolveLessonSubtitleOptions({ captionUrl: null, captionLanguage: null, subtitles: [] })).toEqual([]);
  });

  it("replaces only the lesson's subtitle configuration in one transaction", async () => {
    const input = [
      { language: "en", label: "English", url: "https://cdn.example.test/lesson.en.vtt" },
      { language: "es", label: "Español", url: "https://cdn.example.test/lesson.es.vtt" },
    ];

    const result = await replaceLessonSubtitles("lesson-1", input);

    expect(prismaMock.lesson.findUnique).toHaveBeenCalledWith({
      where: { id: "lesson-1" },
      select: { id: true },
    });
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    expect(transactionMock.$executeRaw).toHaveBeenCalledTimes(3);
    expect(transactionMock.$queryRaw).toHaveBeenCalledOnce();
    expect(result).toHaveLength(2);
  });

  it("allows an administrator to clear configured subtitle tracks with an empty list", async () => {
    transactionMock.$queryRaw.mockResolvedValueOnce([]);
    await expect(replaceLessonSubtitles("lesson-1", [])).resolves.toEqual([]);
    expect(transactionMock.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("loads the saved VTT options in a batch for enrolled lesson records", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([
      { id: "subtitle-en", lessonId: "lesson-1", language: "en", label: "English", url: "https://cdn.example.test/en.vtt" },
    ]);

    const options = await loadLessonSubtitleOptions([
      { id: "lesson-1", captionUrl: null, captionLanguage: null },
      { id: "lesson-2", captionUrl: null, captionLanguage: null },
    ]);

    expect(options.get("lesson-1")).toEqual([
      { id: "subtitle-en", language: "en", label: "English", url: "https://cdn.example.test/en.vtt" },
    ]);
    expect(options.get("lesson-2")).toEqual([]);
    expect(prismaMock.$queryRaw).toHaveBeenCalledOnce();
  });

  it("supplies the bundled English track for each included Vidora lesson when no database track is configured", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([]);
    const titlesAndUrls = [
      ["Introduction to Web Development", "/subtitles/01-introduction-to-web-development.vtt"],
      ["HTML and CSS Fundamentals", "/subtitles/02-html-and-css-fundamentals.vtt"],
      ["JavaScript Essentials", "/subtitles/03-javascript-essentials.vtt"],
      ["Python Basics", "/subtitles/01-python-basics.vtt"],
      ["Functions and Data Structures", "/subtitles/02-functions-and-data-structures.vtt"],
      ["Working with Files", "/subtitles/03-working-with-files.vtt"],
      ["Introduction to UI/UX", "/subtitles/01-introduction-to-ui-ux.vtt"],
      ["Wireframes and Prototypes", "/subtitles/02-wireframes-and-prototypes.vtt"],
      ["Usability and Testing", "/subtitles/03-usability-and-testing.vtt"],
    ] as const;

    const options = await loadLessonSubtitleOptions(titlesAndUrls.map(([title], index) => ({
      id: `lesson-${index}`,
      title,
      captionUrl: null,
      captionLanguage: null,
    })));

    for (const [index, [, url]] of titlesAndUrls.entries()) {
      expect(options.get(`lesson-${index}`)).toEqual([
        { id: "subtitle-en", language: "en", label: "English", url },
      ]);
    }
  });

  it("keeps bundled subtitle tracks available before the LessonSubtitle migration is applied", async () => {
    prismaMock.$queryRaw.mockRejectedValueOnce(Object.assign(new Error("Raw query failed"), {
      code: "P2010",
      meta: { code: "42P01", message: 'relation "LessonSubtitle" does not exist' },
    }));

    const options = await loadLessonSubtitleOptions([{
      id: "lesson-1",
      title: "Python Basics",
      captionUrl: null,
      captionLanguage: null,
    }]);

    expect(options.get("lesson-1")).toEqual([
      { id: "subtitle-en", language: "en", label: "English", url: "/subtitles/01-python-basics.vtt" },
    ]);
  });
});
