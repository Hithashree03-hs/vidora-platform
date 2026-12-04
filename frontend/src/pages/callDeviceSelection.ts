/**
 * Device enumeration, selection, and media constraints for Video Calls
 */
import { waitForVideoTrackFrame } from "./callMedia";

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
  let capabilities: { facingMode?: unknown } | undefined;
  try {
    capabilities = activeTrack && typeof activeTrack.getCapabilities === "function"
      ? activeTrack.getCapabilities() as { facingMode?: unknown } | undefined
      : undefined;
  } catch {
    capabilities = undefined;
  }
  if (Array.isArray(capabilities?.facingMode)) {
    return capabilities.facingMode.length > 1;
  }
  if (videoInputs.length === 1) return false;
  // With no enumerated devices, allow the switch only when the active track
  // explicitly advertises both directions. Unknown device state must not make
  // single-camera desktop devices appear switchable.
  return false;
}

function cameraCandidatePriority(label: string): number {
  const normalized = label.toLowerCase();
  let score = 0;
  if (/\b(macro|depth|tof|ir|infrared|bokeh|mono|tele|telephoto|ultrawide|ultra-wide|wide)\b/u.test(normalized)) {
    score += 10;
  }
  if (/\bcamera2\s+[01]\b|\bcamera\s+[01]\b/u.test(normalized)) {
    score -= 2;
  }
  return score;
}

export function selectCameraCandidatesForFacing(
  videoInputs: MediaDeviceOption[],
  currentDeviceId: string | undefined,
  targetFacing: "user" | "environment",
  currentTrackLabel?: string | null,
): MediaDeviceOption[] {
  const devices = [...new Map(
    videoInputs
      .filter((device) => Boolean(device.deviceId))
      .map((device) => [device.deviceId, device] as const),
  ).values()];
  if (devices.length === 0) return [];
  const matchingLabels = devices
    .filter((device) => device.deviceId !== currentDeviceId && inferCameraFacingMode(device.label) === targetFacing)
    .sort((left, right) => cameraCandidatePriority(left.label) - cameraCandidatePriority(right.label));
  if (matchingLabels.length > 0) return matchingLabels;

  const currentIndex = currentDeviceId
    ? devices.findIndex((device) => device.deviceId === currentDeviceId)
    : -1;
  if (currentIndex >= 0 && devices.length > 1) {
    const ordered: MediaDeviceOption[] = [];
    for (let offset = 1; offset < devices.length; offset += 1) {
      ordered.push(devices[(currentIndex + offset) % devices.length]);
    }
    return ordered;
  }

  const currentLabelFacing = inferCameraFacingMode(currentTrackLabel);
  const currentLabelDevice = currentLabelFacing
    ? devices.find((device) => inferCameraFacingMode(device.label) === currentLabelFacing)
    : undefined;
  if (currentLabelDevice && devices.length > 1) {
    return devices.filter((device) => device.deviceId !== currentLabelDevice.deviceId);
  }

  // An absent/stale ID and generic labels do not identify the active sensor.
  // Let facingMode choose it instead of guessing and possibly selecting it again.
  return [];
}

export function selectNextCameraForFacing(
  videoInputs: MediaDeviceOption[],
  currentDeviceId: string | undefined,
  targetFacing: "user" | "environment",
  currentTrackLabel?: string | null,
): MediaDeviceOption | null {
  return selectCameraCandidatesForFacing(videoInputs, currentDeviceId, targetFacing, currentTrackLabel)[0] ?? null;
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
  signal?: AbortSignal,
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
      if (signal?.aborted) throw new CameraOperationCancelledError();
      attemptedSenders.push(sender);
      try {
        await sender.replaceTrack(nextTrack);
        if (signal?.aborted) throw new CameraOperationCancelledError();
        replacedSenders.push(sender);
        senderOutcomes.get(sender)!.replacement = "succeeded";
      } catch (error) {
        senderOutcomes.get(sender)!.replacement = "failed";
        throw error;
      }
    }
    return { replacedSenders, totalActivePeers };
  } catch (error) {
    // A leave closes the peer connections. Do not let an old camera operation
    // roll tracks back into those peers while the next meeting is starting.
    if (signal?.aborted) throw new CameraOperationCancelledError();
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

export class CameraOperationCancelledError extends Error {
  constructor() {
    super("Camera operation was cancelled.");
    this.name = "AbortError";
  }
}

export type CameraOperation = {
  meetingId: string;
  signal: AbortSignal;
  controller: AbortController;
  session: object;
};

/** Tracks camera work against one call lifetime, including leave/rejoin of the same room. */
export class CameraOperationRegistry {
  private session: { meetingId: string; identity: object } | null = null;
  private operation: CameraOperation | null = null;

  public activateSession(meetingId: string): void {
    this.invalidate();
    this.session = { meetingId, identity: {} };
  }

  public begin(meetingId: string): CameraOperation | null {
    if (!this.session || this.session.meetingId !== meetingId || this.operation) return null;
    const controller = new AbortController();
    const operation: CameraOperation = {
      meetingId,
      signal: controller.signal,
      controller,
      session: this.session.identity,
    };
    this.operation = operation;
    return operation;
  }

  public isCurrent(operation: CameraOperation): boolean {
    return this.operation === operation &&
      this.session?.identity === operation.session &&
      !operation.signal.aborted;
  }

  public finish(operation: CameraOperation): boolean {
    if (this.operation !== operation) return false;
    this.operation = null;
    return true;
  }

  public invalidate(): void {
    this.operation?.controller.abort();
    this.operation = null;
    this.session = null;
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

export function isCameraHardwareBusyError(cause: unknown): boolean {
  const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
  if (name === "NotReadableError" || name === "TrackStartError") return true;
  if (name !== "AbortError") return false;
  const message = cause instanceof Error ? cause.message.toLowerCase() : "";
  return /camera|videoinput|video source|video capture|capture device|track start|hardware|device in use/.test(message) &&
    /busy|start|capture|unavailable|failed|abort|in use|error|timeout/.test(message);
}

export const CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS = [200, 400, 700, 1000] as const;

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

function requestedConstraintStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object") return [];
  const parameters = value as { exact?: unknown; ideal?: unknown };
  const requested = parameters.exact ?? parameters.ideal;
  if (typeof requested === "string") return [requested];
  if (Array.isArray(requested)) return requested.filter((item): item is string => typeof item === "string");
  return [];
}

function hasExactCameraConstraint(value: unknown): boolean {
  if (typeof value === "string") return true;
  return Boolean(value && typeof value === "object" && "exact" in value && (value as { exact?: unknown }).exact !== undefined);
}

export function isUsableCameraTrack(track: MediaStreamTrack | null | undefined, constraints?: MediaTrackConstraints): track is MediaStreamTrack {
  if (!track || track.kind !== "video" || track.readyState !== "live") return false;
  if (track.enabled !== true) return false;
  let settings: MediaTrackSettings | undefined;
  try {
    settings = track.getSettings?.();
  } catch {
    settings = undefined;
  }
  const expectedDeviceIds = requestedConstraintStrings(constraints?.deviceId);
  const expectedFacingModes = requestedConstraintStrings(constraints?.facingMode);
  if (expectedDeviceIds.length > 0 && settings?.deviceId && !expectedDeviceIds.includes(settings.deviceId)) return false;
  if (expectedFacingModes.length > 0 && settings?.facingMode && !expectedFacingModes.includes(settings.facingMode)) return false;
  return true;
}

/** Whether an already acquired camera can still produce frames for a call. */
export function isCameraTrackHealthy(track: MediaStreamTrack | null | undefined): boolean {
  return Boolean(track && track.kind === "video" && track.readyState === "live" && track.enabled && track.muted !== true);
}

export type CameraTrackVerification = "settings" | "constraint" | "unverified";

/** Reports whether camera selection came from browser-reported settings or only the request. */
export function getCameraTrackVerification(
  track: MediaStreamTrack,
  constraints?: MediaTrackConstraints,
  acquisitionSucceeded = false,
): CameraTrackVerification {
  let settings: MediaTrackSettings | undefined;
  try {
    settings = track.getSettings?.();
  } catch {
    settings = undefined;
  }
  const expectedDeviceIds = requestedConstraintStrings(constraints?.deviceId);
  const expectedFacingModes = requestedConstraintStrings(constraints?.facingMode);
  const deviceSettingVerified = expectedDeviceIds.length === 0 ||
    (typeof settings?.deviceId === "string" && expectedDeviceIds.includes(settings.deviceId));
  const facingSettingVerified = expectedFacingModes.length === 0 ||
    (typeof settings?.facingMode === "string" && expectedFacingModes.includes(settings.facingMode));
  if ((settings?.deviceId || settings?.facingMode) && deviceSettingVerified && facingSettingVerified) return "settings";
  if (acquisitionSucceeded && constraints && (hasExactCameraConstraint(constraints.deviceId) || hasExactCameraConstraint(constraints.facingMode))) {
    return "constraint";
  }
  return "unverified";
}

export const CAMERA_TRACK_READY_TIMEOUT_MS = 4_000;

/** Wait until a newly acquired camera has resumed producing video before publishing it. */
export async function waitForCameraTrackReady(
  track: MediaStreamTrack | null | undefined,
  timeoutMs = CAMERA_TRACK_READY_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!isUsableCameraTrack(track)) return false;
  if (signal?.aborted) return false;
  if (track.muted === false) return track.readyState === "live" && track.enabled === true;
  if (track.muted !== true) return false;
  if (typeof track.addEventListener !== "function") return false;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      track.removeEventListener("unmute", onUnmute);
      track.removeEventListener("ended", onEnded);
      signal?.removeEventListener("abort", onAbort);
      resolve(ready);
    };
    const onUnmute = () => finish(
      track.readyState === "live" && track.enabled === true && track.muted === false,
    );
    const onEnded = () => finish(false);
    const onAbort = () => finish(false);
    const timeout = setTimeout(() => finish(false), Math.max(0, timeoutMs));

    track.addEventListener("unmute", onUnmute);
    track.addEventListener("ended", onEnded);
    signal?.addEventListener("abort", onAbort, { once: true });
    // Recheck after installing listeners in case the source unmuted meanwhile.
    if (track.readyState !== "live" || track.enabled !== true) finish(false);
    else if (track.muted === false) finish(true);
  });
}

function throwIfCameraOperationCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CameraOperationCancelledError();
}

function delayWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, delayMs));
  if (signal.aborted) return Promise.reject(new CameraOperationCancelledError());
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      reject(new CameraOperationCancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function waitForCameraHardwareRelease(delayMs: number, signal?: AbortSignal): Promise<void> {
  return delayWithAbort(delayMs, signal);
}

export async function acquireCameraTrackWithLockRecovery(options: {
  constraintsList: MediaTrackConstraints[];
  currentTrack: MediaStreamTrack | null;
  disallowSameDeviceId?: string;
  allowSameDeviceIdIfFacingModeMatches?: "user" | "environment";
  restoreConstraints?: MediaTrackConstraints;
  restoreConstraintsList?: MediaTrackConstraints[];
  signal?: AbortSignal;
  frameTimeoutMs?: number;
}): Promise<{ nextTrack: MediaStreamTrack; previousTrackStopped: boolean; verification: CameraTrackVerification }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraSwitchError("Camera access is not supported by this browser.");
  }

  const tryCandidates = async (): Promise<{
    track: MediaStreamTrack | null;
    verification: CameraTrackVerification | null;
    lastError: unknown;
    lockError: unknown;
    onlySameDevice: boolean;
  }> => {
    let lastError: unknown = null;
    let lockError: unknown = null;
    let onlySameDevice = false;

    for (const videoConstraint of options.constraintsList) {
      throwIfCameraOperationCancelled(options.signal);
      let candidateStream: MediaStream | null = null;
      try {
        candidateStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
        if (options.signal?.aborted) {
          throw new CameraOperationCancelledError();
        }
        const candidateTrack = candidateStream.getVideoTracks()[0] ?? null;
        if (!candidateTrack || candidateTrack.kind !== "video" || candidateTrack.readyState !== "live") {
          stopUnusedStreamTracks(candidateStream);
          lastError = new Error(candidateTrack
            ? "Selected camera did not provide a live video track."
            : "Selected camera did not provide a video track.");
          continue;
        }
        let settings: MediaTrackSettings | undefined;
        try {
          settings = candidateTrack.getSettings?.();
        } catch {
          settings = undefined;
        }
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
        if (!isUsableCameraTrack(candidateTrack, videoConstraint)) {
          stopUnusedStreamTracks(candidateStream);
          lastError = new Error("Selected camera did not match the requested device or facing direction.");
          continue;
        }
        if (!(await waitForCameraTrackReady(candidateTrack, CAMERA_TRACK_READY_TIMEOUT_MS, options.signal))) {
          throwIfCameraOperationCancelled(options.signal);
          stopUnusedStreamTracks(candidateStream);
          lastError = new Error("Selected camera did not start producing video.");
          continue;
        }
        if (!(await waitForVideoTrackFrame(candidateTrack, { signal: options.signal, timeoutMs: options.frameTimeoutMs }))) {
          throwIfCameraOperationCancelled(options.signal);
          stopUnusedStreamTracks(candidateStream);
          lastError = new Error("Selected camera did not render a video frame.");
          continue;
        }
        stopUnusedStreamTracks(candidateStream, candidateTrack);
          return {
            track: candidateTrack,
            verification: getCameraTrackVerification(candidateTrack, videoConstraint, true),
            lastError: null,
            lockError: null,
            onlySameDevice: false,
          };
      } catch (err) {
        stopUnusedStreamTracks(candidateStream);
        if (options.signal?.aborted) throw new CameraOperationCancelledError();
        lastError = err;
        if (isCameraHardwareBusyError(err) && !lockError) {
          lockError = err;
        }
      }
    }
    return { track: null, verification: null, lastError, lockError, onlySameDevice };
  };

  const firstAttempt = await tryCandidates();
  if (firstAttempt.track) {
    return { nextTrack: firstAttempt.track, previousTrackStopped: false, verification: firstAttempt.verification ?? "unverified" };
  }

  // Some mobile browsers (Android Camera2 / iOS Safari) throw NotReadableError / TrackStartError
  // if a new camera is opened while the active camera track is still holding hardware.
  let finalAttempt = firstAttempt;
  let triggerLockError = firstAttempt.lockError ?? firstAttempt.lastError;
  const triggerName = triggerLockError && typeof triggerLockError === "object" && "name" in triggerLockError
    ? String(triggerLockError.name)
    : "";
  if (triggerName === "AbortError" && !options.signal?.aborted) {
    // Android Chromium sometimes reports a transient camera startup AbortError
    // without the hardware-specific message used by isCameraHardwareBusyError.
    // Retry once without stopping the current camera. A real operation cancel
    // is handled by the signal checks above and never reaches this retry.
    await delayWithAbort(CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[0], options.signal);
    finalAttempt = await tryCandidates();
    if (finalAttempt.track) {
      return { nextTrack: finalAttempt.track, previousTrackStopped: false, verification: finalAttempt.verification ?? "unverified" };
    }
    triggerLockError = finalAttempt.lockError ?? finalAttempt.lastError;
  }

  const cameraIsBusy = isCameraHardwareBusyError(triggerLockError);
  const currentTrackIsLive = options.currentTrack?.readyState === "live";
  if (cameraIsBusy && currentTrackIsLive) {
    // Only release the old track when the browser positively reports a camera
    // lock/start failure. Do not stop a healthy camera for an unrelated abort.
    options.currentTrack!.stop();
  }

  if (cameraIsBusy) {
    // A dead track may still have a hardware source winding down on Android.
    // Retry with bounded backoff even when there is no live track left to stop.
    let retryAttempt: Awaited<ReturnType<typeof tryCandidates>> | null = null;
    for (const delayMs of CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS) {
      await delayWithAbort(delayMs, options.signal);
      retryAttempt = await tryCandidates();
      if (retryAttempt.track) {
        return { nextTrack: retryAttempt.track, previousTrackStopped: cameraIsBusy && currentTrackIsLive, verification: retryAttempt.verification ?? "unverified" };
      }
      const retryFailure = retryAttempt.lockError ?? retryAttempt.lastError;
      if (!isCameraHardwareBusyError(retryFailure)) break;
    }

    let restoredTrack: MediaStreamTrack | null = null;
    const restoreCandidates = options.restoreConstraintsList?.length
      ? options.restoreConstraintsList
      : options.restoreConstraints
        ? [options.restoreConstraints]
        : [];
    if (restoreCandidates.length > 0) {
      for (const delayMs of CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS) {
        await delayWithAbort(delayMs, options.signal);
        let sawBusyRestoreError = false;
        for (const restoreConstraint of restoreCandidates) {
          let restoreStream: MediaStream | null = null;
          try {
            restoreStream = await navigator.mediaDevices.getUserMedia({ video: restoreConstraint, audio: false });
            throwIfCameraOperationCancelled(options.signal);
            const candidateTrack = restoreStream.getVideoTracks()[0] ?? null;
            const ready = isUsableCameraTrack(candidateTrack, restoreConstraint) &&
              await waitForCameraTrackReady(candidateTrack, CAMERA_TRACK_READY_TIMEOUT_MS, options.signal) &&
              await waitForVideoTrackFrame(candidateTrack, { signal: options.signal, timeoutMs: options.frameTimeoutMs });
            restoredTrack = ready ? candidateTrack : null;
            stopUnusedStreamTracks(restoreStream, restoredTrack);
            if (restoredTrack) break;
          } catch (restoreError) {
            stopUnusedStreamTracks(restoreStream);
            throwIfCameraOperationCancelled(options.signal);
            if (isCameraHardwareBusyError(restoreError)) {
              sawBusyRestoreError = true;
            }
          }
        }
        if (restoredTrack || !sawBusyRestoreError) break;
      }
      throwIfCameraOperationCancelled(options.signal);
    }

    const cause = retryAttempt?.lastError ?? retryAttempt?.lockError ?? triggerLockError;
    throw new CameraSwitchError(
      cause instanceof Error ? cause.message : "Could not switch camera device.",
      { cause, restoredTrack, previousTrackStopped: cameraIsBusy && currentTrackIsLive },
    );
  }

  if (finalAttempt.onlySameDevice && !finalAttempt.lastError) {
    throw new CameraSwitchError("No alternate camera was available to switch to.");
  }

  const finalError = finalAttempt.lastError;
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
