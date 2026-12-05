import type { P2PConnectionQuality } from "./callDeviceSelection";

export type VideoBitrateProfile = "low" | "balanced" | "high";

export type AdaptiveVideoBitrateState = {
  profile: VideoBitrateProfile;
  recoverySamples: number;
  downshiftSamples: number;
};

export const VIDEO_BITRATE_LIMITS: Record<VideoBitrateProfile, number> = {
  low: 220_000,
  balanced: 650_000,
  high: 1_500_000,
};

export const INITIAL_VIDEO_BITRATE_STATE: AdaptiveVideoBitrateState = {
  profile: "balanced",
  recoverySamples: 0,
  downshiftSamples: 0,
};

/** Uses hysteresis in both directions so transient samples do not repeatedly change video quality. */
export function updateAdaptiveVideoBitrateState(
  current: AdaptiveVideoBitrateState,
  quality: P2PConnectionQuality,
): AdaptiveVideoBitrateState {
  if (quality === "unknown" || quality === "lost") {
    return { ...current, recoverySamples: 0, downshiftSamples: 0 };
  }

  if (quality === "poor") {
    const downshiftSamples = current.downshiftSamples + 1;
    if (downshiftSamples < 2) return { ...current, recoverySamples: 0, downshiftSamples };
    return {
      profile: current.profile === "high" ? "balanced" : "low",
      recoverySamples: 0,
      downshiftSamples: 0,
    };
  }

  if (quality === "good") {
    if (current.profile === "high") {
      const downshiftSamples = current.downshiftSamples + 1;
      if (downshiftSamples < 2) return { ...current, recoverySamples: 0, downshiftSamples };
      return { profile: "balanced", recoverySamples: 0, downshiftSamples: 0 };
    }
    if (current.profile !== "low") return { profile: "balanced", recoverySamples: 0, downshiftSamples: 0 };
  }

  if (quality === "excellent" && current.profile === "high") {
    return { profile: "high", recoverySamples: 0, downshiftSamples: 0 };
  }

  const recoverySamples = current.recoverySamples + 1;
  if (recoverySamples < 2) return { ...current, recoverySamples, downshiftSamples: 0 };

  return {
    profile: current.profile === "low" ? "balanced" : "high",
    recoverySamples: 0,
    downshiftSamples: 0,
  };
}

/** Changes only video sender encoding parameters; it never renegotiates or touches audio senders. */
export async function applyVideoSenderBitrateLimit(
  sender: Pick<RTCRtpSender, "track" | "getParameters" | "setParameters">,
  maxBitrate: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(maxBitrate) || maxBitrate <= 0 || sender.track?.kind !== "video" || sender.track.readyState === "ended") {
    return false;
  }

  try {
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) return false;
    const perEncodingLimit = Math.max(1, Math.floor(maxBitrate / parameters.encodings.length));
    const changed = parameters.encodings.some((encoding) => encoding.maxBitrate !== perEncodingLimit);
    if (!changed) return true;
    for (const encoding of parameters.encodings) encoding.maxBitrate = perEncodingLimit;
    if ("degradationPreference" in parameters) {
      (parameters as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = "balanced";
    }
    await sender.setParameters(parameters);
    return true;
  } catch {
    return false;
  }
}
