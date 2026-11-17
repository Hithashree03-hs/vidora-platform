import { describe, expect, it } from "vitest";
import {
  getSafeYouTubeVideoId,
  isVerifiedMatchingYouTubeVideo,
  validateYouTubeVideoId,
} from "../src/services/youtube-video.service.js";

describe("YouTube lesson video IDs", () => {
  it("accepts valid 11-character IDs", () => {
    expect(validateYouTubeVideoId("2QQQtiFwXjU")).toBe("2QQQtiFwXjU");
    expect(getSafeYouTubeVideoId("I5u2QOH18W8")).toBe("I5u2QOH18W8");
  });

  it.each(["short", "not_an_id_!", "2QQQtiFwXjU/embed", ""])("rejects invalid ID %s", (value) => {
    expect(() => validateYouTubeVideoId(value)).toThrow("11-character YouTube video ID");
    expect(getSafeYouTubeVideoId(value)).toBeNull();
  });

  it("identifies unverified third-party YouTube videos", () => {
    // Seeded third-party video IDs must be unverified
    expect(isVerifiedMatchingYouTubeVideo("cmv58nsd50006zjykomn4mltm", "PkZNo7MFNFg")).toBe(false);
    expect(isVerifiedMatchingYouTubeVideo("cmv58nsd50004zjyk0woo53aw", "3n_V2ckQSUA")).toBe(false);
    expect(isVerifiedMatchingYouTubeVideo("cmv58nsd50005zjykeil77y0w", "a_iQb1lnAEQ")).toBe(false);
    expect(isVerifiedMatchingYouTubeVideo(null, "PkZNo7MFNFg")).toBe(false);
    expect(isVerifiedMatchingYouTubeVideo("lesson-1", null)).toBe(false);
  });

  it("verifies that all nine educational course seeded YouTube IDs are unverified", () => {
    const ALL_NINE_SEEDED_IDS = [
      "3n_V2ckQSUA", // Introduction to Web Development
      "a_iQb1lnAEQ", // HTML and CSS Fundamentals
      "PkZNo7MFNFg", // JavaScript Essentials
      "kqtD5dpn9C8", // Python Basics
      "862X_FFhbrY", // Functions and Data Structures
      "PXySDMxOPnI", // Working with Files
      "2QQQtiFwXjU", // Introduction to UI/UX
      "I5u2QOH18W8", // Wireframes and Prototypes
      "nYCJTea1AUQ", // Usability and Testing
    ];

    for (const ytid of ALL_NINE_SEEDED_IDS) {
      expect(isVerifiedMatchingYouTubeVideo("any-lesson-id", ytid)).toBe(false);
    }
  });
});
