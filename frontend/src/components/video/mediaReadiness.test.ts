import { describe, expect, it } from "vitest";
import {
  hasMediaSourceChanged,
  getRecoveryPosition,
  getNextRecoveryAttempt,
  isPlaybackWaitingForData,
  shouldTreatMediaEventAsBuffering,
} from "./mediaReadiness";
import { getRecoveryStreamUrl } from "./playbackControls";

describe("media loading and recovery decisions", () => {
  it("reloads media only when the source URL changes, not when the resume position changes", () => {
    const source = "https://res.cloudinary.com/vidora/video/upload/python-basics.mp4";
    const initialResumePosition = 0;
    const progressUpdatedResumePosition = 33;

    expect(initialResumePosition).not.toBe(progressUpdatedResumePosition);
    expect(hasMediaSourceChanged(source, source)).toBe(false);
    expect(hasMediaSourceChanged(source, `${source}?quality=720p`)).toBe(true);
  });

  it("preserves the exact recovery position, including a valid zero position", () => {
    expect(getRecoveryPosition(33.25, 12)).toBe(33.25);
    expect(getRecoveryPosition(0, 12)).toBe(0);
    expect(getRecoveryPosition(Number.NaN, 12)).toBe(12);
    expect(getRecoveryPosition(Number.NaN, Number.NaN)).toBe(0);
  });

  it.each(["waiting", "stalled"] as const)(
    "%s indicates actual playback starvation only when future data is unavailable",
    (event) => {
      expect(shouldTreatMediaEventAsBuffering(event, false, 2)).toBe(true);
      expect(shouldTreatMediaEventAsBuffering(event, false, 3)).toBe(false);
      expect(shouldTreatMediaEventAsBuffering(event, true, 2)).toBe(false);
      expect(shouldTreatMediaEventAsBuffering(event, false, Number.NaN)).toBe(false);
    },
  );

  it.each(["suspend", "seeking", "seeked", "loadeddata", "canplay", "playing"] as const)(
    "%s alone does not start a buffering state or automatic recovery",
    (event) => {
      expect(shouldTreatMediaEventAsBuffering(event, false, 0)).toBe(false);
    },
  );

  it("rechecks playback starvation before an automatic retry", () => {
    expect(isPlaybackWaitingForData(false, 2)).toBe(true);
    expect(isPlaybackWaitingForData(false, 3)).toBe(false);
    expect(isPlaybackWaitingForData(true, 0)).toBe(false);
  });

  it("counts each automatic recovery attempt once and starts manual retries at one", () => {
    expect(getNextRecoveryAttempt(0)).toBe(1);
    expect(getNextRecoveryAttempt(1)).toBe(2);
    expect(getNextRecoveryAttempt(2)).toBe(3);
    expect(getNextRecoveryAttempt(3)).toBe(4);
    expect(getNextRecoveryAttempt(3, true)).toBe(1);
  });

  it.each([
    "/media/python-basics.mp4",
    "https://res.cloudinary.com/vidora/video/upload/python-basics-720p.mp4?quality=720p",
  ])("builds a single retry URL from the active source %s", (activeSource) => {
    const recoveryUrl = getRecoveryStreamUrl(activeSource, getNextRecoveryAttempt(0));
    expect(recoveryUrl.startsWith(activeSource)).toBe(true);
    expect(new URL(recoveryUrl, "https://vidora.test").searchParams.getAll("_vidora_retry")).toHaveLength(1);
    expect(new URL(recoveryUrl, "https://vidora.test").searchParams.get("_vidora_retry")).toMatch(/^1_/u);
  });
});
