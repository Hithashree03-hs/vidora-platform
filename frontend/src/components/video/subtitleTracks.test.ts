import { describe, expect, it } from "vitest";
import { normalizeSubtitleTracks, syncSubtitleTextTrackModes } from "./subtitleTracks";

describe("shared player WebVTT subtitles", () => {
  it("cache-busts only the corrected Python Basics caption asset", () => {
    const tracks = normalizeSubtitleTracks([
      { id: "python", language: "en", label: "English", url: "/subtitles/01-python-basics.vtt" },
      { id: "other", language: "en-US", label: "English", url: "/subtitles/02-functions-and-data-structures.vtt" },
    ]);

    expect(tracks[0]?.url).toBe("/subtitles/01-python-basics.vtt?v=audio-aligned-20261121");
    expect(tracks[1]?.url).toBe("/subtitles/02-functions-and-data-structures.vtt");
  });

  it("loads only configured HTTPS WebVTT tracks with real language metadata", () => {
    expect(normalizeSubtitleTracks([
      { id: "en-track", language: "en-us", label: "English", url: "https://cdn.example.test/python.en.vtt?sig=abc" },
      { id: "hi-track", language: "hi", label: "हिन्दी", url: "/captions/python.hi.vtt" },
      { id: "bad-extension", language: "fr", label: "French", url: "https://cdn.example.test/python.fr.srt" },
      { id: "bad-scheme", language: "de", label: "German", url: "http://cdn.example.test/python.de.vtt" },
      { id: "missing-language", label: "Unknown", url: "https://cdn.example.test/python.vtt" },
    ])).toEqual([
      { id: "en-track", language: "en-US", label: "English", url: "https://cdn.example.test/python.en.vtt?sig=abc" },
      { id: "hi-track", language: "hi", label: "हिन्दी", url: "/captions/python.hi.vtt" },
    ]);
  });

  it("keeps the existing single caption fields as a real legacy track without duplicating a language", () => {
    expect(normalizeSubtitleTracks(
      [{ id: "en-new", language: "en", label: "English", url: "https://cdn.example.test/new.vtt" }],
      { language: "en", url: "https://cdn.example.test/legacy.vtt" },
    )).toEqual([
      { id: "en-new", language: "en", label: "English", url: "https://cdn.example.test/new.vtt" },
    ]);
    expect(normalizeSubtitleTracks(null, { url: "https://cdn.example.test/legacy.vtt" })).toEqual([
      { id: "legacy-und", language: "und", label: "Captions", url: "https://cdn.example.test/legacy.vtt" },
    ]);
  });

  it("switches between languages and disables all tracks when Off is selected", () => {
    const tracks = normalizeSubtitleTracks([
      { id: "en", language: "en", label: "English", url: "https://cdn.example.test/en.vtt" },
      { id: "es", language: "es", label: "Español", url: "https://cdn.example.test/es.vtt" },
    ]);
    const english = { language: "en", mode: "disabled" as TextTrackMode };
    const spanish = { language: "es", mode: "disabled" as TextTrackMode };

    syncSubtitleTextTrackModes([english, spanish], tracks, "en");
    expect([english.mode, spanish.mode]).toEqual(["showing", "disabled"]);

    syncSubtitleTextTrackModes([english, spanish], tracks, "es");
    expect([english.mode, spanish.mode]).toEqual(["disabled", "showing"]);

    syncSubtitleTextTrackModes([english, spanish], tracks, null);
    expect([english.mode, spanish.mode]).toEqual(["disabled", "disabled"]);
  });

  it("shows no language options when a video has no configured subtitle tracks", () => {
    expect(normalizeSubtitleTracks()).toEqual([]);
    expect(normalizeSubtitleTracks([{ language: "en", label: "English", url: "https://cdn.example.test/no-track.mp4" }])).toEqual([]);
  });

  it("accepts the localhost test file in development while rejecting arbitrary HTTP subtitle URLs", () => {
    const testTracks = [
      { language: "en", label: "English", url: "http://localhost:5173/subtitles/python-basics-test.vtt" },
      { language: "fr", label: "French", url: "http://captions.example.test/french.vtt" },
    ];
    expect(normalizeSubtitleTracks(testTracks, null, true)).toHaveLength(1);
    expect(normalizeSubtitleTracks(testTracks, null, false)).toEqual([]);
  });

  it("reapplies the selected language to new native tracks after a video source changes", () => {
    const subtitles = normalizeSubtitleTracks([
      { id: "en", language: "en", label: "English", url: "https://cdn.example.test/en.vtt" },
      { id: "es", language: "es", label: "Español", url: "https://cdn.example.test/es.vtt" },
    ]);
    const nextSourceEnglish = { language: "en", mode: "disabled" as TextTrackMode };
    const nextSourceSpanish = { language: "es", mode: "disabled" as TextTrackMode };

    syncSubtitleTextTrackModes([nextSourceEnglish, nextSourceSpanish], subtitles, "es");
    expect([nextSourceEnglish.mode, nextSourceSpanish.mode]).toEqual(["disabled", "showing"]);
  });
});
