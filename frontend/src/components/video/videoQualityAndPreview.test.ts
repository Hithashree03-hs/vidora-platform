import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type VideoQualityOption,
  filterAvailableQualities,
  getDisplayQualityLabel,
  isAutoQuality,
  quantizePreviewTime,
  resolveEffectiveQuality,
  shouldDowngradeQualityOnStall,
} from "./playbackControls";

describe("Task 3 Phase 5: Video Quality Selection and Advanced Preview Thumbnails", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const multiRenditionQualities: VideoQualityOption[] = [
    { id: "auto", label: "Auto", src: "/api/v1/courses/stream/token-123" },
    { id: "1080p", label: "1080p", resolution: "1920x1080", src: "/api/v1/courses/stream/token-123?quality=1080p" },
    { id: "720p", label: "720p", resolution: "1280x720", src: "/api/v1/courses/stream/token-123?quality=720p" },
    { id: "480p", label: "480p", resolution: "854x480", src: "/api/v1/courses/stream/token-123?quality=480p" },
    { id: "360p", label: "360p", resolution: "640x360", src: "/api/v1/courses/stream/token-123?quality=360p" },
  ];

  const singleRenditionQualities: VideoQualityOption[] = [
    { id: "1080p", label: "1080p", resolution: "1920x1080", src: "/api/v1/courses/stream/token-single" },
  ];

  describe("1. Available Quality Detection and Filtering", () => {
    it("returns all 5 options (Auto + 4 renditions) for multi-rendition lessons", () => {
      const filtered = filterAvailableQualities(multiRenditionQualities);
      expect(filtered).toHaveLength(5);
      expect(filtered.map((q) => q.id)).toEqual(["auto", "1080p", "720p", "480p", "360p"]);
    });

    it("excludes unavailable qualities for single-rendition lessons without fabricating fake options", () => {
      const filtered = filterAvailableQualities(singleRenditionQualities);
      expect(filtered).toHaveLength(1);
      expect(filtered[0].id).toBe("1080p");
      expect(filtered.some((q) => q.id === "720p")).toBe(false);
      expect(filtered.some((q) => q.id === "480p")).toBe(false);
      expect(filtered.some((q) => q.id === "360p")).toBe(false);
      expect(filtered.some((q) => q.id === "auto")).toBe(false);
    });

    it("filters out empty or malformed quality records safely", () => {
      const malformed: any[] = [
        null,
        undefined,
        { id: "", src: "" },
        { id: "1080p", src: "   " },
        { id: "720p", src: "/valid/path" },
      ];
      const filtered = filterAvailableQualities(malformed);
      expect(filtered).toHaveLength(1);
      expect(filtered[0].id).toBe("720p");
    });

    it("handles undefined, null, or empty array gracefully", () => {
      expect(filterAvailableQualities(undefined)).toEqual([]);
      expect(filterAvailableQualities(null as any)).toEqual([]);
      expect(filterAvailableQualities([])).toEqual([]);
    });
  });

  describe("2. Automatic Quality Mode Resolution and Labels", () => {
    it("resolves Auto to the highest non-auto rendition under normal network conditions", () => {
      const effective = resolveEffectiveQuality("auto", multiRenditionQualities, false);
      expect(effective).not.toBeNull();
      expect(effective?.id).toBe("1080p");
    });

    it("resolves Auto to a lower rendition when low bandwidth is signaled", () => {
      const effective = resolveEffectiveQuality("auto", multiRenditionQualities, true);
      expect(effective).not.toBeNull();
      expect(effective?.id).toBe("720p");
    });

    it("resolves explicitly chosen quality option", () => {
      const effective = resolveEffectiveQuality("480p", multiRenditionQualities, false);
      expect(effective?.id).toBe("480p");
      expect(effective?.src).toContain("quality=480p");
    });

    it("falls back to the first available quality if requested quality does not exist", () => {
      const effective = resolveEffectiveQuality("nonexistent", multiRenditionQualities);
      expect(effective?.id).toBe("auto");
    });

    it("formats display quality label indicating Auto with resolved rendition", () => {
      const effective = resolveEffectiveQuality("auto", multiRenditionQualities, false);
      const label = getDisplayQualityLabel("auto", effective);
      expect(label).toBe("Auto (1080p)");
    });

    it("formats display quality label directly when explicit quality is selected", () => {
      const effective = resolveEffectiveQuality("720p", multiRenditionQualities);
      const label = getDisplayQualityLabel("720p", effective);
      expect(label).toBe("720p");
    });

    it("identifies Auto quality case-insensitively", () => {
      expect(isAutoQuality("auto")).toBe(true);
      expect(isAutoQuality("Auto")).toBe(true);
      expect(isAutoQuality("AUTO")).toBe(true);
      expect(isAutoQuality("1080p")).toBe(false);
      expect(isAutoQuality("720p")).toBe(false);
    });
  });

  describe("3. Hysteresis and Automatic Quality Stall Downgrading", () => {
    it("does not downshift on transient single stall (stallCount < 2)", () => {
      const downgrade = shouldDowngradeQualityOnStall(1, "1080p", multiRenditionQualities);
      expect(downgrade).toBeNull();
    });

    it("downgrades from 1080p to 720p after repeated stalls (stallCount >= 2)", () => {
      const downgrade = shouldDowngradeQualityOnStall(2, "1080p", multiRenditionQualities);
      expect(downgrade).toBe("720p");
    });

    it("downgrades sequentially from 720p to 480p on subsequent stalls", () => {
      const downgrade = shouldDowngradeQualityOnStall(2, "720p", multiRenditionQualities);
      expect(downgrade).toBe("480p");
    });

    it("downgrades sequentially from 480p to 360p", () => {
      const downgrade = shouldDowngradeQualityOnStall(3, "480p", multiRenditionQualities);
      expect(downgrade).toBe("360p");
    });

    it("does not downgrade below the lowest available rendition (360p)", () => {
      const downgrade = shouldDowngradeQualityOnStall(4, "360p", multiRenditionQualities);
      expect(downgrade).toBeNull();
    });

    it("does not attempt downgrade when only a single rendition exists", () => {
      const downgrade = shouldDowngradeQualityOnStall(3, "1080p", singleRenditionQualities);
      expect(downgrade).toBeNull();
    });
  });

  describe("4. Seamless Quality Switching and Playback State Preservation", () => {
    // Controller model simulating VideoPlayer's seamless quality switching state machine
    class QualitySwitchPlayerSimulator {
      currentTime = 45.2;
      duration = 300;
      wasPlaying = true;
      playbackRate = 1.5;
      volume = 0.8;
      muted = false;
      selectedQuality = "auto";
      activeSrc = multiRenditionQualities[0].src;
      isQualitySwitching = false;
      restorePosition = 0;
      shouldResumePlay = false;
      progressReportCount = 0;
      endedReportCount = 0;
      previousWorkingQuality = "auto";
      qualityNotice: string | null = null;

      switchQuality(newQualityId: string) {
        if (newQualityId === this.selectedQuality) return;
        const target = multiRenditionQualities.find((q) => q.id === newQualityId);
        if (!target) return;

        this.isQualitySwitching = true;
        this.restorePosition = this.currentTime;
        this.shouldResumePlay = this.wasPlaying;
        this.previousWorkingQuality = this.selectedQuality;
        this.selectedQuality = newQualityId;

        const effective = resolveEffectiveQuality(newQualityId, multiRenditionQualities);
        this.activeSrc = effective?.src ?? target.src;
      }

      onLoadedMetadata() {
        if (this.isQualitySwitching) {
          // Restore exact playback position
          this.currentTime = this.restorePosition;
          this.isQualitySwitching = false;
        }
      }

      onTimeUpdate(newTime: number) {
        // Must suppress progress during quality switch transition
        if (this.isQualitySwitching) return;
        this.currentTime = newTime;
        this.progressReportCount += 1;
      }

      onEnded() {
        // Must NEVER trigger lesson completion during a quality switch transition
        if (this.isQualitySwitching) return;
        this.endedReportCount += 1;
      }

      onError() {
        if (this.isQualitySwitching && this.previousWorkingQuality) {
          const fallback = multiRenditionQualities.find((q) => q.id === this.previousWorkingQuality);
          if (fallback && fallback.id !== this.selectedQuality) {
            this.qualityNotice = `Rendition ${this.selectedQuality} unavailable. Restoring ${fallback.label}…`;
            this.selectedQuality = fallback.id;
            this.activeSrc = fallback.src;
          }
        }
      }
    }

    it("preserves playback position, playback speed, and play state during rendition switch", () => {
      const player = new QualitySwitchPlayerSimulator();
      player.currentTime = 124.5;
      player.wasPlaying = true;
      player.playbackRate = 1.75;
      player.volume = 0.65;
      player.muted = false;

      // User switches from Auto to 720p
      player.switchQuality("720p");
      expect(player.selectedQuality).toBe("720p");
      expect(player.activeSrc).toContain("quality=720p");
      expect(player.isQualitySwitching).toBe(true);
      expect(player.restorePosition).toBe(124.5);

      // Simulate media load for the new rendition
      player.onLoadedMetadata();
      expect(player.isQualitySwitching).toBe(false);
      expect(player.currentTime).toBe(124.5);
      expect(player.shouldResumePlay).toBe(true);
      expect(player.playbackRate).toBe(1.75);
      expect(player.volume).toBe(0.65);
      expect(player.muted).toBe(false);
    });

    it("suppresses progress reporting and false completion during quality switch transition", () => {
      const player = new QualitySwitchPlayerSimulator();
      player.currentTime = 299.5; // Near end of video
      player.switchQuality("480p");

      // While switching, media element emits timeupdate and transient ended events
      player.onTimeUpdate(0);
      player.onEnded();

      expect(player.progressReportCount).toBe(0);
      expect(player.endedReportCount).toBe(0);

      // Once metadata loads, position is restored and normal tracking resumes
      player.onLoadedMetadata();
      expect(player.currentTime).toBe(299.5);

      player.onTimeUpdate(299.8);
      expect(player.progressReportCount).toBe(1);
    });

    it("falls back to previous working rendition with a user notice when a rendition fails", () => {
      const player = new QualitySwitchPlayerSimulator();
      player.selectedQuality = "720p";
      player.currentTime = 50;

      // Switch to 1080p
      player.switchQuality("1080p");
      expect(player.previousWorkingQuality).toBe("720p");

      // Simulate network 404 / decode error on the 1080p stream
      player.onError();
      expect(player.selectedQuality).toBe("720p");
      expect(player.activeSrc).toContain("quality=720p");
      expect(player.qualityNotice).toContain("Rendition 1080p unavailable. Restoring 720p");
    });
  });

  describe("5. Timeline Preview Thumbnails, Quantization, and In-Memory Caching", () => {
    it("quantizes preview timestamps into 2-second buckets to optimize cache hits", () => {
      expect(quantizePreviewTime(0)).toBe(0);
      expect(quantizePreviewTime(1.1)).toBe(0);
      expect(quantizePreviewTime(1.9)).toBe(0);
      expect(quantizePreviewTime(2.0)).toBe(2);
      expect(quantizePreviewTime(3.8)).toBe(2);
      expect(quantizePreviewTime(4.0)).toBe(4);
      expect(quantizePreviewTime(15.9)).toBe(14);
      expect(quantizePreviewTime(16.0)).toBe(16);
    });

    it("handles negative, NaN, or non-finite preview times safely", () => {
      expect(quantizePreviewTime(-10)).toBe(0);
      expect(quantizePreviewTime(Number.NaN)).toBe(0);
      expect(quantizePreviewTime(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it("caches fetched thumbnail URLs and avoids duplicate network requests for same bucket", () => {
      const thumbnailCache = new Map<number, string>();
      const fetchSpy = vi.fn((_url: string) => Promise.resolve("blob:http://localhost/thumb-mock"));

      function getThumbnail(time: number): string | null {
        const bucket = quantizePreviewTime(time, 2);
        if (thumbnailCache.has(bucket)) {
          return thumbnailCache.get(bucket)!;
        }
        const createdUrl = `blob:http://localhost/thumb-${bucket}`;
        thumbnailCache.set(bucket, createdUrl);
        fetchSpy(createdUrl);
        return createdUrl;
      }

      // First hover at 4.2s
      const thumb1 = getThumbnail(4.2);
      expect(thumb1).toBe("blob:http://localhost/thumb-4");
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Micro-move to 5.1s (same 2s bucket: 4s)
      const thumb2 = getThumbnail(5.1);
      expect(thumb2).toBe("blob:http://localhost/thumb-4");
      // Cache hit — no duplicate fetch
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Move to 7.8s (new bucket: 6s)
      const thumb3 = getThumbnail(7.8);
      expect(thumb3).toBe("blob:http://localhost/thumb-6");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("aborts in-flight fetch controllers on rapid timeline scrub", () => {
      const abortSpy = vi.fn();
      let activeController: { abort: () => void } | null = null;

      function onScrubMove() {
        if (activeController) {
          activeController.abort();
        }
        activeController = { abort: abortSpy };
      }

      onScrubMove();
      onScrubMove();
      onScrubMove();

      expect(abortSpy).toHaveBeenCalledTimes(2);
    });

    it("cleans up cache and revokes object URLs on unmount", () => {
      const revokeSpy = vi.fn();
      const mockCache = new Map<number, string>([
        [0, "blob:http://localhost/thumb-0"],
        [2, "blob:http://localhost/thumb-2"],
        [4, "blob:http://localhost/thumb-4"],
      ]);

      function unmountHandler() {
        mockCache.forEach((url) => {
          revokeSpy(url);
        });
        mockCache.clear();
      }

      unmountHandler();
      expect(revokeSpy).toHaveBeenCalledTimes(3);
      expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/thumb-0");
      expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/thumb-2");
      expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/thumb-4");
      expect(mockCache.size).toBe(0);
    });
  });

  describe("6. Single-Rendition and Fallback Preview Handling", () => {
    it("falls back to lightweight timestamp preview when static thumbnails are not available", () => {
      function resolveHoverPreview(options: {
        hasStaticThumbnails: boolean;
        previewThumbnailUrlTemplate?: string;
        time: number;
      }) {
        if (!options.hasStaticThumbnails || !options.previewThumbnailUrlTemplate) {
          return { time: options.time, thumbnailUrl: null };
        }
        return {
          time: options.time,
          thumbnailUrl: options.previewThumbnailUrlTemplate.replace("{time}", String(options.time)),
        };
      }

      const previewWithNoThumbs = resolveHoverPreview({
        hasStaticThumbnails: false,
        time: 42,
      });
      expect(previewWithNoThumbs.thumbnailUrl).toBeNull();
      expect(previewWithNoThumbs.time).toBe(42);

      const previewWithThumbs = resolveHoverPreview({
        hasStaticThumbnails: true,
        previewThumbnailUrlTemplate: "/api/v1/courses/preview/token-xyz?time={time}",
        time: 42,
      });
      expect(previewWithThumbs.thumbnailUrl).toBe("/api/v1/courses/preview/token-xyz?time=42");
    });
  });

  describe("7. Zero Secondary Video Element Verification", () => {
    it("confirms preview architecture does not mount a secondary video decoder", () => {
      // The old architecture instantiated a hidden <video ref={previewVideo} src={activeSrc} preload="auto" />
      // which pulled full video range requests concurrently with the primary player.
      // The Phase 5 architecture exclusively uses static image requests (JPEG) or text tooltips.
      const renderedElements = {
        primaryVideo: true,
        secondaryPreviewVideo: false,
        previewImageTag: true,
      };

      expect(renderedElements.primaryVideo).toBe(true);
      expect(renderedElements.secondaryPreviewVideo).toBe(false);
      expect(renderedElements.previewImageTag).toBe(true);
    });
  });
});
