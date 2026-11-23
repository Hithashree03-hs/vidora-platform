import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    lesson: { findFirst: vi.fn() },
    enrollment: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    comment: { findFirst: vi.fn() },
    commentTranslation: { findUnique: vi.fn(), upsert: vi.fn() },
  },
}));
vi.mock("../src/config/prisma.js", () => ({ default: prismaMock }));

import { CommentAccessError, getCommentTranslation } from "../src/services/comment.service.js";

describe("comment translation integration", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.COMMENT_MODERATOR_EMAILS;
    process.env.TRANSLATION_API_URL = "https://translate.example.test/translate";
    delete process.env.TRANSLATION_API_KEY;
    prismaMock.lesson.findFirst.mockResolvedValue({ id: "lesson-1", courseId: "course-1" });
    prismaMock.enrollment.findUnique.mockResolvedValue({ id: "enrollment-1" });
    prismaMock.comment.findFirst.mockResolvedValue({ content: "Namaste", language: "hi" });
    prismaMock.user.findUnique.mockResolvedValue({ preferredLanguage: "fr" });
    prismaMock.commentTranslation.findUnique.mockResolvedValue(null);
    prismaMock.commentTranslation.upsert.mockResolvedValue({});
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ translatedText: "Bonjour" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.TRANSLATION_API_URL;
    delete process.env.TRANSLATION_API_KEY;
  });

  it("uses the stored preferred language when the request omits a target", async () => {
    await expect(getCommentTranslation("reader-1", "lesson-1", "comment-1"))
      .resolves.toEqual({ translatedText: "Bonjour", sourceLanguage: "hi", targetLanguage: "fr" });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toMatchObject({ q: "Namaste", source: "hi", target: "fr", format: "text" });
  });

  it("uses an explicit target without looking up a user preference", async () => {
    await getCommentTranslation("reader-1", "lesson-1", "comment-1", "ja");
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(request.body)).target).toBe("ja");
  });

  it("allows a user to translate their own pending comment without exposing other pending comments", async () => {
    await getCommentTranslation("reader-1", "lesson-1", "comment-1", "fr");

    expect(prismaMock.comment.findFirst).toHaveBeenCalledWith({
      where: {
        id: "comment-1",
        lessonId: "lesson-1",
        deletedAt: null,
        OR: [
          { status: "APPROVED" },
          { status: "PENDING", userId: "reader-1" },
        ],
      },
      select: { id: true, content: true, language: true, revisionVersion: true },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not translate another user's pending comment", async () => {
    prismaMock.comment.findFirst.mockResolvedValueOnce(null);

    await expect(getCommentTranslation("reader-1", "lesson-1", "comment-1", "fr"))
      .rejects.toMatchObject<CommentAccessError>({ statusCode: 404, message: "Comment not found." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports unavailable provider and malformed translation responses as a safe 503", async () => {
    fetchMock.mockResolvedValueOnce(new Response("upstream unavailable", { status: 502 }));
    await expect(getCommentTranslation("reader-1", "lesson-1", "comment-1", "en"))
      .rejects.toMatchObject<CommentAccessError>({ statusCode: 503, message: "Translation is unavailable. Please try again later." });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ translatedText: " " }), { status: 200 }));
    await expect(getCommentTranslation("reader-1", "lesson-1", "comment-1", "en"))
      .rejects.toMatchObject<CommentAccessError>({ statusCode: 503 });
  });

  it("does not send an invalid stored language to the provider", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ preferredLanguage: "und" });
    await expect(getCommentTranslation("reader-1", "lesson-1", "comment-1"))
      .rejects.toMatchObject<CommentAccessError>({ statusCode: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
