/**
 * Device enumeration, selection, and media constraints for Video Calls
 */

export type MediaDeviceOption = {
  deviceId: string;
  label: string;
  groupId?: string;
};

export type AvailableDevices = {
  audioInputs: MediaDeviceOption[];
  videoInputs: MediaDeviceOption[];
  audioOutputs: MediaDeviceOption[];
};

export async function enumerateCallDevices(): Promise<AvailableDevices> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    let audioInputCount = 0;
    let videoInputCount = 0;
    let audioOutputCount = 0;

    const audioInputs: MediaDeviceOption[] = [];
    const videoInputs: MediaDeviceOption[] = [];
    const audioOutputs: MediaDeviceOption[] = [];

    for (const device of devices) {
      if (device.kind === "audioinput") {
        audioInputCount++;
        audioInputs.push({
          deviceId: device.deviceId,
          label: device.label || `Microphone ${audioInputCount}`,
          groupId: device.groupId,
        });
      } else if (device.kind === "videoinput") {
        videoInputCount++;
        videoInputs.push({
          deviceId: device.deviceId,
          label: device.label || `Camera ${videoInputCount}`,
          groupId: device.groupId,
        });
      } else if (device.kind === "audiooutput") {
        audioOutputCount++;
        audioOutputs.push({
          deviceId: device.deviceId,
          label: device.label || `Speaker ${audioOutputCount}`,
          groupId: device.groupId,
        });
      }
    }

    return { audioInputs, videoInputs, audioOutputs };
  } catch {
    return { audioInputs: [], videoInputs: [], audioOutputs: [] };
  }
}

export function buildMediaConstraints(options: {
  videoDeviceId?: string;
  audioDeviceId?: string;
  videoEnabled?: boolean;
  audioEnabled?: boolean;
  facingMode?: "user" | "environment";
}): MediaStreamConstraints {
  const videoConstraints: MediaTrackConstraints | boolean = options.videoEnabled === false
    ? false
    : options.videoDeviceId
      ? { deviceId: { exact: options.videoDeviceId } }
      : options.facingMode
        ? { facingMode: { ideal: options.facingMode } }
        : true;

  const audioConstraints: MediaTrackConstraints | boolean = options.audioEnabled === false
    ? false
    : options.audioDeviceId
      ? { deviceId: { exact: options.audioDeviceId } }
      : true;

  return {
    video: videoConstraints,
    audio: audioConstraints,
  };
}

export async function requestPreviewStream(options: {
  videoDeviceId?: string;
  audioDeviceId?: string;
  videoEnabled?: boolean;
  audioEnabled?: boolean;
}): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera and microphone access is not supported by this browser.");
  }

  // If both are disabled, return an empty stream
  if (options.videoEnabled === false && options.audioEnabled === false) {
    return typeof MediaStream !== "undefined"
      ? new MediaStream()
      : ({ getTracks: () => [] } as unknown as MediaStream);
  }

  // Request media according to preferences
  const constraints: MediaStreamConstraints = {
    video: options.videoEnabled !== false
      ? (options.videoDeviceId ? { deviceId: { exact: options.videoDeviceId } } : true)
      : false,
    audio: options.audioEnabled !== false
      ? (options.audioDeviceId ? { deviceId: { exact: options.audioDeviceId } } : true)
      : false,
  };

  return navigator.mediaDevices.getUserMedia(constraints);
}

export function inferCameraFacingMode(label?: string | null): "user" | "environment" | null {
  if (!label) return null;
  const normalized = label.toLowerCase();
  if (/\b(back|rear|environment|world)\b/u.test(normalized)) return "environment";
  if (/\b(front|user|selfie|facetime)\b/u.test(normalized)) return "user";
  return null;
}

export function canSwitchCameraFacing(
  videoInputs: MediaDeviceOption[],
  activeTrack?: MediaStreamTrack | null,
): boolean {
  const distinctIds = new Set(videoInputs.map((device) => device.deviceId).filter(Boolean));
  if (distinctIds.size > 1 || videoInputs.length > 1) return true;
  const capabilities = activeTrack && typeof activeTrack.getCapabilities === "function"
    ? (activeTrack.getCapabilities() as { facingMode?: unknown } | undefined)
    : undefined;
  if (Array.isArray(capabilities?.facingMode)) {
    return capabilities.facingMode.length > 1;
  }
  if (videoInputs.length === 1) return false;
  return true;
}

export function selectNextCameraForFacing(
  videoInputs: MediaDeviceOption[],
  currentDeviceId: string | undefined,
  targetFacing: "user" | "environment",
): MediaDeviceOption | null {
  if (videoInputs.length === 0) return null;
  const otherDevices = currentDeviceId
    ? videoInputs.filter((device) => device.deviceId !== currentDeviceId)
    : videoInputs;
  if (otherDevices.length === 0) return null;

  const matchingLabel = otherDevices.find((device) => inferCameraFacingMode(device.label) === targetFacing);
  if (matchingLabel) return matchingLabel;

  if (videoInputs.length > 1) {
    const currentIndex = currentDeviceId
      ? videoInputs.findIndex((device) => device.deviceId === currentDeviceId)
      : -1;
    if (currentIndex >= 0) {
      return videoInputs[(currentIndex + 1) % videoInputs.length];
    }
    return otherDevices[0];
  }
  return null;
}

export function findVideoRtpSender(peer: RTCPeerConnection): RTCRtpSender | undefined {
  const liveSender = peer.getSenders().find((sender) => sender.track?.kind === "video");
  if (liveSender) return liveSender;
  if (typeof peer.getTransceivers === "function") {
    const videoTransceiver = peer.getTransceivers().find(
      (transceiver) =>
        transceiver.sender &&
        (transceiver.sender.track?.kind === "video" || transceiver.receiver?.track?.kind === "video"),
    );
    if (videoTransceiver?.sender) return videoTransceiver.sender;
  }
  return undefined;
}

export type VideoTrackSenderOutcome = {
  sender: RTCRtpSender;
  replacement: "not-attempted" | "succeeded" | "failed";
  rollback: "not-needed" | "not-attempted" | "succeeded" | "failed";
  detachment: "not-needed" | "not-attempted" | "succeeded" | "failed";
};

export class VideoTrackReplacementError extends Error {
  public readonly allSendersDetached: boolean;
  public readonly recoveryRequired: boolean;
  public readonly senderOutcomes: VideoTrackSenderOutcome[];

  constructor(message: string, options: {
    allSendersDetached: boolean;
    recoveryRequired: boolean;
    senderOutcomes: VideoTrackSenderOutcome[];
  }) {
    super(message);
    this.name = "VideoTrackReplacementError";
    this.allSendersDetached = options.allSendersDetached;
    this.recoveryRequired = options.recoveryRequired;
    this.senderOutcomes = options.senderOutcomes;
  }
}

export async function replaceOutgoingVideoTrackAcrossPeers(
  peers: Iterable<RTCPeerConnection>,
  nextTrack: MediaStreamTrack | null,
  previousTrack: MediaStreamTrack | null,
): Promise<{ replacedSenders: RTCRtpSender[]; totalActivePeers: number }> {
  const replacedSenders: RTCRtpSender[] = [];
  const attemptedSenders: RTCRtpSender[] = [];
  const activeVideoSenders: RTCRtpSender[] = [];
  const senderOutcomes = new Map<RTCRtpSender, VideoTrackSenderOutcome>();
  let totalActivePeers = 0;

  for (const peer of peers) {
    if (peer.signalingState === "closed" || peer.connectionState === "closed") continue;
    totalActivePeers += 1;
    const sender = findVideoRtpSender(peer);
    if (sender) {
      activeVideoSenders.push(sender);
      if (!senderOutcomes.has(sender)) {
        senderOutcomes.set(sender, {
          sender,
          replacement: "not-attempted",
          rollback: "not-needed",
          detachment: "not-needed",
        });
      }
    }
  }

  try {
    for (const sender of activeVideoSenders) {
      attemptedSenders.push(sender);
      try {
        await sender.replaceTrack(nextTrack);
        replacedSenders.push(sender);
        senderOutcomes.get(sender)!.replacement = "succeeded";
      } catch (error) {
        senderOutcomes.get(sender)!.replacement = "failed";
        throw error;
      }
    }
    return { replacedSenders, totalActivePeers };
  } catch (error) {
    const rollbackTrack = previousTrack && previousTrack.readyState !== "ended" ? previousTrack : null;
    let rollbackFailed = false;
    for (const sender of attemptedSenders) {
      const outcome = senderOutcomes.get(sender)!;
      outcome.rollback = "not-attempted";
      try {
        await sender.replaceTrack(rollbackTrack);
        outcome.rollback = "succeeded";
      } catch {
        rollbackFailed = true;
        outcome.rollback = "failed";
      }
    }
    if (!rollbackFailed) {
      throw new VideoTrackReplacementError(
        error instanceof Error ? error.message : "Could not replace video tracks across call participants.",
        { allSendersDetached: false, recoveryRequired: false, senderOutcomes: [...senderOutcomes.values()] },
      );
    }

    let detachFailed = false;
    for (const sender of activeVideoSenders) {
      const outcome = senderOutcomes.get(sender)!;
      try {
        await sender.replaceTrack(null);
        outcome.detachment = "succeeded";
      } catch {
        detachFailed = true;
        outcome.detachment = "failed";
      }
    }
    throw new VideoTrackReplacementError(
      error instanceof Error ? error.message : "Could not synchronize video tracks across call participants.",
      {
        allSendersDetached: !detachFailed,
        recoveryRequired: detachFailed,
        senderOutcomes: [...senderOutcomes.values()],
      },
    );
  }
}

export function stopUnusedStreamTracks(stream: MediaStream | null, keepTrack?: MediaStreamTrack | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    if (track !== keepTrack && track.readyState !== "ended") {
      track.stop();
    }
  }
}

function isExclusiveCameraLockError(cause: unknown): boolean {
  const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
  return name === "NotReadableError" || name === "TrackStartError" || name === "AbortError";
}

export class CameraSwitchError extends Error {
  public readonly restoredTrack: MediaStreamTrack | null;
  public readonly previousTrackStopped: boolean;

  constructor(message: string, options: { cause?: unknown; restoredTrack?: MediaStreamTrack | null; previousTrackStopped?: boolean } = {}) {
    super(message);
    this.name = "CameraSwitchError";
    if (options.cause !== undefined) (this as Error & { cause?: unknown }).cause = options.cause;
    this.restoredTrack = options.restoredTrack ?? null;
    this.previousTrackStopped = Boolean(options.previousTrackStopped);
  }
}

export async function acquireCameraTrackWithLockRecovery(options: {
  constraintsList: MediaTrackConstraints[];
  currentTrack: MediaStreamTrack | null;
  disallowSameDeviceId?: string;
  allowSameDeviceIdIfFacingModeMatches?: "user" | "environment";
  restoreConstraints?: MediaTrackConstraints;
}): Promise<{ nextTrack: MediaStreamTrack; previousTrackStopped: boolean }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraSwitchError("Camera access is not supported by this browser.");
  }

  const tryCandidates = async (): Promise<{
    track: MediaStreamTrack | null;
    lastError: unknown;
    lockError: unknown;
    onlySameDevice: boolean;
  }> => {
    let lastError: unknown = null;
    let lockError: unknown = null;
    let onlySameDevice = false;

    for (const videoConstraint of options.constraintsList) {
      let candidateStream: MediaStream | null = null;
      try {
        candidateStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
        const candidateTrack = candidateStream.getVideoTracks()[0] ?? null;
        if (!candidateTrack) {
          stopUnusedStreamTracks(candidateStream);
          lastError = new Error("Selected camera did not provide a video track.");
          continue;
        }
        const settings = candidateTrack.getSettings?.();
        const acquiredDeviceId = settings?.deviceId;
        const sameIdMatchesRequestedFacing =
          options.allowSameDeviceIdIfFacingModeMatches !== undefined &&
          settings?.facingMode === options.allowSameDeviceIdIfFacingModeMatches;
        if (
          options.disallowSameDeviceId &&
          acquiredDeviceId &&
          acquiredDeviceId === options.disallowSameDeviceId &&
          !sameIdMatchesRequestedFacing
        ) {
          onlySameDevice = true;
          stopUnusedStreamTracks(candidateStream);
          continue;
        }
        stopUnusedStreamTracks(candidateStream, candidateTrack);
        return { track: candidateTrack, lastError: null, lockError: null, onlySameDevice: false };
      } catch (err) {
        stopUnusedStreamTracks(candidateStream);
        lastError = err;
        if (isExclusiveCameraLockError(err) && !lockError) {
          lockError = err;
        }
      }
    }
    return { track: null, lastError, lockError, onlySameDevice };
  };

  const firstAttempt = await tryCandidates();
  if (firstAttempt.track) {
    return { nextTrack: firstAttempt.track, previousTrackStopped: false };
  }

  // Some mobile browsers (Android Camera2 / iOS Safari) throw NotReadableError / TrackStartError
  // if a new camera is opened while the active camera track is still holding hardware.
  const triggerLockError = firstAttempt.lockError ?? firstAttempt.lastError;
  if (
    isExclusiveCameraLockError(triggerLockError) &&
    options.currentTrack &&
    options.currentTrack.readyState === "live"
  ) {
    options.currentTrack.stop();
    const retryAttempt = await tryCandidates();
    if (retryAttempt.track) {
      return { nextTrack: retryAttempt.track, previousTrackStopped: true };
    }

    let restoredTrack: MediaStreamTrack | null = null;
    if (options.restoreConstraints) {
      let restoreStream: MediaStream | null = null;
      try {
        restoreStream = await navigator.mediaDevices.getUserMedia({ video: options.restoreConstraints, audio: false });
        restoredTrack = restoreStream.getVideoTracks()[0] ?? null;
        stopUnusedStreamTracks(restoreStream, restoredTrack);
      } catch {
        stopUnusedStreamTracks(restoreStream);
      }
    }

    const cause = retryAttempt.lastError ?? retryAttempt.lockError ?? triggerLockError;
    throw new CameraSwitchError(
      cause instanceof Error ? cause.message : "Could not switch camera device.",
      { cause, restoredTrack, previousTrackStopped: true },
    );
  }

  if (firstAttempt.onlySameDevice && !firstAttempt.lastError) {
    throw new CameraSwitchError("No alternate camera was available to switch to.");
  }

  const finalError = firstAttempt.lastError;
  const errName = finalError && typeof finalError === "object" && "name" in finalError ? String(finalError.name) : "";
  if (errName === "OverconstrainedError" || errName === "ConstraintNotSatisfiedError" || errName === "NotFoundError" || errName === "DevicesNotFoundError") {
    const err = new Error("Requested camera direction or device is unavailable on this device.");
    err.name = errName;
    throw new CameraSwitchError(err.message, { cause: err });
  }
  throw new CameraSwitchError(
    finalError instanceof Error ? finalError.message : "Could not access the selected camera.",
    { cause: finalError },
  );
}

export function calculateGridColumns(participantCount: number): number {
  if (participantCount <= 1) return 1;
  if (participantCount === 2) return 2;
  if (participantCount <= 4) return 2;
  if (participantCount <= 9) return 3;
  return 4;
}

export function getParticipantInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "P";
  const parts = trimmed.split(/\s+/u);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
