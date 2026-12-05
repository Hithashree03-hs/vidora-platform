import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import VideoPlayer from "./VideoPlayer";
import type { VideoQualityOption } from "./playbackControls";

describe("VideoPlayer Stage 4 component rendering", () => {
  const realQualities: VideoQualityOption[] = [
    { id: "auto", label: "Auto", src: "https://cdn.example.test/lesson.mp4?quality=auto" },
    { id: "1080p", label: "1080p", resolution: "1920x1080", src: "https://cdn.example.test/lesson.mp4?quality=1080p" },
    { id: "720p", label: "720p", resolution: "1280x720", src: "https://cdn.example.test/lesson.mp4?quality=720p" },
    { id: "480p", label: "480p", resolution: "854x480", src: "https://cdn.example.test/lesson.mp4?quality=480p" },
  ];

  it("renders playback, display, quality, subtitle, and keyboard shortcut controls cleanly", () => {
    const html = renderToStaticMarkup(
      <VideoPlayer
        src="https://cdn.example.test/lesson.mp4"
        title="Working with Files"
        expectedDurationSeconds={93}
        qualities={realQualities}
        subtitles={[
          { id: "en-sub", language: "en", label: "English", url: "/subtitles/03-working-with-files.vtt" },
        ]}
        onProgress={vi.fn()}
        onDurationChange={vi.fn()}
        onEnded={vi.fn()}
        onPrevious={vi.fn()}
        hasPrevious
        onNext={vi.fn()}
        hasNext
      />,
    );

    expect(html).toContain("aria-label=\"Play video\"");
    expect(html).toContain("aria-label=\"Previous lesson\"");
    expect(html).toContain("aria-label=\"Next lesson\"");
    expect(html).toContain("aria-label=\"Back 10 seconds\"");
    expect(html).toContain("aria-label=\"Forward 10 seconds\"");
    expect(html).toContain("aria-label=\"Volume\"");
    expect(html).toContain("aria-label=\"Playback speed\"");
    expect(html).toContain("aria-label=\"Video quality\"");
    expect(html).toContain("Auto (1080p)");
    expect(html).toContain(">720p</option>");
    expect(html).toContain(">480p</option>");
    expect(html).not.toContain(">360p</option>");
    expect(html).toContain("srcLang=\"en\"");
    expect(html).toContain("/subtitles/03-working-with-files.vtt");
    expect(html).toContain("aria-label=\"Enter theater mode\"");
    expect(html).toContain("aria-label=\"Enter picture-in-picture\"");
    expect(html).toContain("aria-label=\"Enter fullscreen\"");
    expect(html).toContain("Keyboard shortcuts");
  });

  it("does not fabricate subtitle tracks or unlisted quality options", () => {
    const html = renderToStaticMarkup(
      <VideoPlayer
        src="https://cdn.example.test/single.mp4"
        title="Custom Uncaptioned Video"
        qualities={[{ id: "480p", label: "480p", resolution: "854x480", src: "https://cdn.example.test/single-480p.mp4" }]}
        subtitles={[]}
        onProgress={vi.fn()}
        onDurationChange={vi.fn()}
        onEnded={vi.fn()}
      />,
    );

    expect(html).not.toContain("<track");
    expect(html).toContain(">480p</option>");
    expect(html).not.toContain("1080p");
    expect(html).not.toContain("720p");
  });

  it("renders blocked daily watch limit alert overlay and disables Play button", () => {
    const html = renderToStaticMarkup(
      <VideoPlayer
        src="https://cdn.example.test/lesson.mp4"
        title="Python Basics"
        playbackBlockedMessage="Daily watch limit reached for your plan."
        onProgress={vi.fn()}
        onDurationChange={vi.fn()}
        onEnded={vi.fn()}
      />,
    );

    expect(html).toContain("Daily watch limit reached for your plan.");
    expect(html).toContain("Your allowance refreshes at midnight IST.");
    expect(html).toMatch(/aria-label="Play video"[^>]*disabled/);
  });
});
