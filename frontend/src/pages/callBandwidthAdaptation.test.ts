import { describe, expect, it, vi } from "vitest";
import {
  applyVideoSenderBitrateLimit,
  INITIAL_VIDEO_BITRATE_STATE,
  updateAdaptiveVideoBitrateState,
  VIDEO_BITRATE_LIMITS,
} from "./callBandwidthAdaptation";

describe("P2P video bandwidth adaptation", () => {
  it("reduces video bitrate after sustained poor quality and recovers in stable steps", () => {
    const constrained = updateAdaptiveVideoBitrateState(INITIAL_VIDEO_BITRATE_STATE, "poor");
    expect(constrained).toEqual({ profile: "balanced", recoverySamples: 0, downshiftSamples: 1 });
    const confirmedPoor = updateAdaptiveVideoBitrateState(constrained, "poor");
    expect(confirmedPoor).toEqual({ profile: "low", recoverySamples: 0, downshiftSamples: 0 });
    expect(VIDEO_BITRATE_LIMITS[confirmedPoor.profile]).toBe(220_000);

    const firstGoodSample = updateAdaptiveVideoBitrateState(confirmedPoor, "excellent");
    expect(firstGoodSample).toEqual({ profile: "low", recoverySamples: 1, downshiftSamples: 0 });
    const recoveredToBalanced = updateAdaptiveVideoBitrateState(firstGoodSample, "excellent");
    expect(recoveredToBalanced).toEqual({ profile: "balanced", recoverySamples: 0, downshiftSamples: 0 });

    const thirdSample = updateAdaptiveVideoBitrateState(recoveredToBalanced, "excellent");
    const recoveredToHigh = updateAdaptiveVideoBitrateState(thirdSample, "excellent");
    expect(recoveredToHigh).toEqual({ profile: "high", recoverySamples: 0, downshiftSamples: 0 });
  });

  it("reduces a high profile for sustained good quality and does not react to unknown samples", () => {
    const high = { profile: "high" as const, recoverySamples: 0, downshiftSamples: 0 };
    expect(updateAdaptiveVideoBitrateState(high, "good")).toEqual({ profile: "high", recoverySamples: 0, downshiftSamples: 1 });
    expect(updateAdaptiveVideoBitrateState(high, "unknown")).toEqual(high);
    expect(updateAdaptiveVideoBitrateState(high, "lost")).toEqual(high);
    expect(updateAdaptiveVideoBitrateState(updateAdaptiveVideoBitrateState(high, "good"), "good"))
      .toEqual({ profile: "balanced", recoverySamples: 0, downshiftSamples: 0 });
  });

  it("ignores an isolated poor sample and only lowers one profile after two consecutive poor samples", () => {
    const high = { profile: "high" as const, recoverySamples: 0, downshiftSamples: 0 };
    const transient = updateAdaptiveVideoBitrateState(high, "poor");
    expect(transient).toEqual({ profile: "high", recoverySamples: 0, downshiftSamples: 1 });
    expect(updateAdaptiveVideoBitrateState(transient, "excellent")).toEqual(high);

    const sustainedPoor = updateAdaptiveVideoBitrateState(transient, "poor");
    expect(sustainedPoor).toEqual({ profile: "balanced", recoverySamples: 0, downshiftSamples: 0 });
  });

  it("applies limits to video encodings without changing audio or renegotiating", async () => {
    const parameters = { encodings: [{ active: true }] } as RTCRtpSendParameters;
    const setParameters = vi.fn().mockResolvedValue(undefined);
    const sender = {
      track: { kind: "video", readyState: "live" },
      getParameters: vi.fn(() => parameters),
      setParameters,
    } as unknown as RTCRtpSender;

    await expect(applyVideoSenderBitrateLimit(sender, VIDEO_BITRATE_LIMITS.low)).resolves.toBe(true);
    expect(parameters.encodings[0].maxBitrate).toBe(VIDEO_BITRATE_LIMITS.low);
    await expect(applyVideoSenderBitrateLimit(sender, VIDEO_BITRATE_LIMITS.low)).resolves.toBe(true);
    expect(setParameters).toHaveBeenCalledOnce();

    const audioSender = {
      track: { kind: "audio", readyState: "live" },
      getParameters: vi.fn(),
      setParameters: vi.fn(),
    } as unknown as RTCRtpSender;
    await expect(applyVideoSenderBitrateLimit(audioSender, VIDEO_BITRATE_LIMITS.low)).resolves.toBe(false);
    expect(audioSender.setParameters).not.toHaveBeenCalled();
  });

  it("allocates a total bitrate budget across existing simulcast encodings", async () => {
    const parameters = { encodings: [{ active: true }, { active: true }] } as RTCRtpSendParameters;
    const setParameters = vi.fn().mockResolvedValue(undefined);
    const sender = {
      track: { kind: "video", readyState: "live" },
      getParameters: vi.fn(() => parameters),
      setParameters,
    } as unknown as RTCRtpSender;

    await expect(applyVideoSenderBitrateLimit(sender, VIDEO_BITRATE_LIMITS.balanced)).resolves.toBe(true);
    expect(parameters.encodings.map((encoding) => encoding.maxBitrate)).toEqual([325_000, 325_000]);
  });
});
