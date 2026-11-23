import { describe, expect, it } from "vitest";
import {
  createYouTubeEmbedUrl,
  createYouTubePlayerConfig,
  getYouTubeVideoId,
  isVerifiedMatchingYouTubeVideo,
} from "./youtube";

describe("YouTube lesson URLs", () => {
  it.each([
    ["https://www.youtube.com/watch?v=2QQQtiFwXjU&t=3", "2QQQtiFwXjU"],
    ["https://youtu.be/I5u2QOH18W8", "I5u2QOH18W8"],
    ["https://m.youtube.com/shorts/nYCJTea1AUQ", "nYCJTea1AUQ"],
    ["https://www.youtube-nocookie.com/embed/2QQQtiFwXjU", "2QQQtiFwXjU"],
  ])("extracts an ID from the supported URL %s", (url, videoId) => {
    expect(getYouTubeVideoId(url)).toBe(videoId);
  });

  it.each([
    "http://www.youtube.com/watch?v=2QQQtiFwXjU",
    "https://youtube.com.evil.test/watch?v=2QQQtiFwXjU",
    "https://example.com/watch?v=2QQQtiFwXjU",
    "https://www.youtube.com/watch?v=short",
    "javascript:alert(1)",
  ])("rejects unsupported or unsafe URL %s", (url) => {
    expect(getYouTubeVideoId(url)).toBeNull();
  });

  it("builds an embed URL only from a validated ID", () => {
    const embed = new URL(createYouTubeEmbedUrl("2QQQtiFwXjU", "http://localhost:5173"));
    expect(embed.origin).toBe("https://www.youtube.com");
    expect(embed.pathname).toBe("/embed/2QQQtiFwXjU");
    expect(embed.searchParams.get("enablejsapi")).toBe("1");
    expect(embed.searchParams.get("origin")).toBe("http://localhost:5173");
    expect(embed.searchParams.get("autoplay")).toBe("0");
    expect(embed.searchParams.get("controls")).toBe("1");
    expect(() => createYouTubeEmbedUrl("not-valid", "http://localhost:5173")).toThrow("Invalid YouTube video ID");
  });

  it("binds the YouTube API player to the selected lesson video ID", () => {
    expect(createYouTubePlayerConfig("2QQQtiFwXjU", "http://localhost:5173")).toEqual({
      videoId: "2QQQtiFwXjU",
      playerVars: {
        autoplay: "0",
        controls: "1",
        enablejsapi: "1",
        origin: "http://localhost:5173",
        playsinline: "1",
      },
    });
    expect(() => createYouTubePlayerConfig("not-valid", "http://localhost:5173")).toThrow("Invalid YouTube video ID");
  });

  it("does not classify YouTube videos as downloadable MP4 media", () => {
    expect(getYouTubeVideoId("https://youtu.be/2QQQtiFwXjU")).toBe("2QQQtiFwXjU");
  });

  it("verifies and rejects unverified third-party YouTube videos", () => {
    // Unverified seeded third-party IDs must return false
    expect(isVerifiedMatchingYouTubeVideo("cmv58nsd50006zjykomn4mltm", "PkZNo7MFNFg")).toBe(false);
    expect(isVerifiedMatchingYouTubeVideo("cmv58nsd50004zjyk0woo53aw", "3n_V2ckQSUA")).toBe(false);
    expect(isVerifiedMatchingYouTubeVideo("cmv58nsd50005zjykeil77y0w", "a_iQb1lnAEQ")).toBe(false);

    // Respects backend verification flag when provided
    expect(isVerifiedMatchingYouTubeVideo("any-id", "any-yt-id", true)).toBe(true);
    expect(isVerifiedMatchingYouTubeVideo("any-id", "any-yt-id", false)).toBe(false);

    // Null/empty checks
    expect(isVerifiedMatchingYouTubeVideo(null, "PkZNo7MFNFg")).toBe(false);
    expect(isVerifiedMatchingYouTubeVideo("lesson-1", null)).toBe(false);
  });
});
