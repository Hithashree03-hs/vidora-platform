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

export type PeerVideoTransceiverInspection = {
  sender?: RTCRtpSender;
  transceiver?: RTCRtpTransceiver;
  isUnnegotiated: boolean;
  needsDirectionUpgrade: boolean;
};

function isVideoTransceiver(transceiver: RTCRtpTransceiver): boolean {
  return Boolean(
    transceiver.sender &&
    (transceiver.sender.track?.kind === "video" || transceiver.receiver?.track?.kind === "video"),
  );
}

export function isTransceiverStopped(transceiver: RTCRtpTransceiver): boolean {
  const legacyStopped = (transceiver as RTCRtpTransceiver & { stopped?: boolean }).stopped;
  return Boolean(legacyStopped || transceiver.direction === "stopped");
}

export function isPeerConnectionClosed(peer: RTCPeerConnection): boolean {
  return peer.signalingState === "closed" || (peer.connectionState as RTCPeerConnectionState) === "closed";
}

export function isTrackLive(track: MediaStreamTrack | null | undefined): boolean {
  return Boolean(track && track.readyState === "live");
}

export function stopTrackIfLive(track: MediaStreamTrack | null | undefined): void {
  if (track && track.readyState !== "ended") {
    track.stop();
  }
}

export function inspectPeerVideoTransceiver(peer: RTCPeerConnection): PeerVideoTransceiverInspection {
  if (typeof peer.getTransceivers === "function") {
    const transceivers = peer.getTransceivers().filter(
      (transceiver) => !isTransceiverStopped(transceiver) && isVideoTransceiver(transceiver),
    );
    const negotiatedSending = transceivers.find(
      (transceiver) =>
        transceiver.mid !== null &&
        (transceiver.direction === "sendrecv" || transceiver.direction === "sendonly") &&
        transceiver.sender?.track?.kind === "video",
    );
    if (negotiatedSending) {
      return {
        sender: negotiatedSending.sender,
        transceiver: negotiatedSending,
        isUnnegotiated: false,
        needsDirectionUpgrade:
          negotiatedSending.currentDirection === "recvonly" || negotiatedSending.currentDirection === "inactive",
      };
    }

    const negotiatedVideo = transceivers.find((transceiver) => transceiver.mid !== null);
    if (negotiatedVideo) {
      const dir = negotiatedVideo.direction;
      const curDir = negotiatedVideo.currentDirection;
      return {
        sender: negotiatedVideo.sender,
        transceiver: negotiatedVideo,
        isUnnegotiated: false,
        needsDirectionUpgrade:
          dir === "recvonly" ||
          dir === "inactive" ||
          curDir === "recvonly" ||
          curDir === "inactive",
      };
    }

    const liveTrackSender = peer.getSenders?.().find((sender) => sender.track?.kind === "video");
    if (liveTrackSender) {
      const matchingTransceiver = transceivers.find((transceiver) => transceiver.sender === liveTrackSender);
      const isUnnegotiated =
        matchingTransceiver?.mid === null &&
        Boolean(peer.remoteDescription || peer.currentLocalDescription);
      return {
        sender: liveTrackSender,
        transceiver: matchingTransceiver,
        isUnnegotiated,
        needsDirectionUpgrade: Boolean(
          matchingTransceiver &&
          (matchingTransceiver.direction === "recvonly" || matchingTransceiver.direction === "inactive"),
        ),
      };
    }

    const fallbackTransceiver = transceivers[0];
    if (fallbackTransceiver) {
      const dir = fallbackTransceiver.direction;
      const isUnnegotiated =
        fallbackTransceiver.mid === null &&
        Boolean(peer.remoteDescription || peer.currentLocalDescription);
      return {
        sender: fallbackTransceiver.sender,
        transceiver: fallbackTransceiver,
        isUnnegotiated,
        needsDirectionUpgrade: dir === "recvonly" || dir === "inactive",
      };
    }
  }

  const liveSender = peer.getSenders?.().find((sender) => sender.track?.kind === "video");
  return {
    sender: liveSender,
    transceiver: undefined,
    isUnnegotiated: false,
    needsDirectionUpgrade: false,
  };
}

export function findVideoRtpSender(peer: RTCPeerConnection): RTCRtpSender | undefined {
  return inspectPeerVideoTransceiver(peer).sender;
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
): Promise<{
  replacedSenders: RTCRtpSender[];
  totalActivePeers: number;
  peersNeedingRenegotiation: RTCPeerConnection[];
  peersWithoutVideoSender: RTCPeerConnection[];
}> {
  if (nextTrack !== null && (nextTrack.kind !== "video" || nextTrack.readyState !== "live")) {
    throw new Error("Replacement camera track is not live.");
  }

  const replacedSenders: RTCRtpSender[] = [];
  const attemptedSenders: RTCRtpSender[] = [];
  const activeVideoSenders: RTCRtpSender[] = [];
  const peersNeedingRenegotiation = new Set<RTCPeerConnection>();
  const peersWithoutVideoSender: RTCPeerConnection[] = [];
  const senderOutcomes = new Map<RTCRtpSender, VideoTrackSenderOutcome>();
  let totalActivePeers = 0;

  for (const peer of peers) {
    if (peer.signalingState === "closed" || peer.connectionState === "closed") continue;
    totalActivePeers += 1;
    const inspection = inspectPeerVideoTransceiver(peer);
    if (inspection.sender) {
      if (inspection.sender.transport?.state === "closed") {
        if (nextTrack !== null) peersNeedingRenegotiation.add(peer);
        continue;
      }
      if (nextTrack !== null) {
        if (inspection.transceiver && (inspection.transceiver.direction === "recvonly" || inspection.transceiver.direction === "inactive")) {
          try {
            inspection.transceiver.direction = "sendrecv";
          } catch {
            // Some WebRTC engines disallow mutating direction on stopped/closing transceivers
          }
          peersNeedingRenegotiation.add(peer);
        } else if (inspection.needsDirectionUpgrade || inspection.isUnnegotiated) {
          peersNeedingRenegotiation.add(peer);
        }
      }
      activeVideoSenders.push(inspection.sender);
      if (!senderOutcomes.has(inspection.sender)) {
        senderOutcomes.set(inspection.sender, {
          sender: inspection.sender,
          replacement: "not-attempted",
          rollback: "not-needed",
          detachment: "not-needed",
        });
      }
    } else if (nextTrack !== null) {
      peersWithoutVideoSender.push(peer);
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
    return {
      replacedSenders,
      totalActivePeers,
      peersNeedingRenegotiation: [...peersNeedingRenegotiation],
      peersWithoutVideoSender,
    };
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
  return /camera|video|videoinput|video source|video capture|capture device|track start|hardware|device in use/.test(message) &&
    /busy|start|capture|unavailable|failed|abort|in use|error|timeout|timed out/.test(message);
}

export const CAMERA_GET_USER_MEDIA_TIMEOUT_MS = 4_500;

export async function acquireUserMediaWithTimeout(
  constraints: MediaStreamConstraints,
  signal?: AbortSignal,
  timeoutMs = CAMERA_GET_USER_MEDIA_TIMEOUT_MS,
): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraSwitchError("Camera access is not supported by this browser.");
  }
  if (signal?.aborted) {
    throw new CameraOperationCancelledError();
  }
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const request = navigator.mediaDevices.getUserMedia(constraints).then(
    (stream) => {
      if (settled) {
        stopUnusedStreamTracks(stream);
      }
      return stream;
    },
  );
  return new Promise<MediaStream>((resolve, reject) => {
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new CameraOperationCancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      const timeoutError = new Error("Starting video source timed out.");
      timeoutError.name = "AbortError";
      reject(timeoutError);
    }, Math.max(100, timeoutMs));
    void request.then(
      (stream) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(stream);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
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
  getUserMediaTimeoutMs?: number;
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
        candidateStream = await acquireUserMediaWithTimeout(
          { video: videoConstraint, audio: false },
          options.signal,
          options.getUserMediaTimeoutMs,
        );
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
  const triggerMessage = triggerLockError instanceof Error ? triggerLockError.message.toLowerCase() : "";
  if (triggerName === "AbortError" && !options.signal?.aborted && !/timed out/u.test(triggerMessage)) {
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
            restoreStream = await acquireUserMediaWithTimeout(
              { video: restoreConstraint, audio: false },
              options.signal,
              options.getUserMediaTimeoutMs,
            );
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

export type CameraTrackDiagnostics = {
  kind: string;
  readyState: string;
  enabled: boolean;
  muted: boolean;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  facingMode: string | null;
};

export type PeerVideoSenderDiagnostic = {
  peerIndex: number;
  connectionState: string;
  iceConnectionState: string;
  signalingState: string;
  hasVideoSender: boolean;
  senderTrackState: string | null;
  transceiverMid: string | null;
  transceiverDirection: string | null;
  transceiverCurrentDirection: string | null;
};

export type VideoOutboundStatsSnapshot = {
  framesSent: number;
  framesEncoded: number;
  packetsSent: number;
  bytesSent: number;
  frameWidth: number | null;
  frameHeight: number | null;
  qualityLimitationReason: string | null;
  active: boolean | null;
};

export type CameraSwitchDiagnosticEvent = {
  timestamp: string;
  mode: "p2p" | "livekit";
  stage: string;
  outcome: "info" | "warn" | "error";
  details: Record<string, unknown>;
};

const MAX_CAMERA_DIAGNOSTICS = 40;
const cameraSwitchDiagnosticsBuffer: CameraSwitchDiagnosticEvent[] = [];

export function sanitizeCameraDiagnosticError(cause: unknown): { name?: string; message: string } {
  const name = cause && typeof cause === "object" && "name" in cause && typeof cause.name === "string"
    ? cause.name
    : undefined;
  const rawMessage = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "Unknown camera error";
  const redacted = rawMessage
    .replace(/Bearer\s+[A-Za-z0-9._-]+/giu, "Bearer [REDACTED]")
    .replace(/(#?e2ee=)[^&\s]+/giu, "$1[REDACTED]")
    .replace(/([?&](?:token|key|secret|auth)=)[^&\s]+/giu, "$1[REDACTED]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, "[REDACTED_EMAIL]");
  return { ...(name ? { name } : {}), message: redacted.slice(0, 240) };
}

export function describeVideoTrackDiagnostics(track: MediaStreamTrack | null | undefined): CameraTrackDiagnostics | null {
  if (!track) return null;
  let settings: MediaTrackSettings | undefined;
  try {
    settings = track.getSettings?.();
  } catch {
    settings = undefined;
  }
  return {
    kind: track.kind,
    readyState: track.readyState,
    enabled: track.enabled,
    muted: Boolean(track.muted),
    width: typeof settings?.width === "number" ? settings.width : null,
    height: typeof settings?.height === "number" ? settings.height : null,
    frameRate: typeof settings?.frameRate === "number" ? settings.frameRate : null,
    facingMode: typeof settings?.facingMode === "string" ? settings.facingMode : null,
  };
}

export function collectPeerSenderDiagnostics(peers: Iterable<RTCPeerConnection>): PeerVideoSenderDiagnostic[] {
  const result: PeerVideoSenderDiagnostic[] = [];
  let peerIndex = 0;
  for (const peer of peers) {
    const inspection = inspectPeerVideoTransceiver(peer);
    result.push({
      peerIndex,
      connectionState: peer.connectionState ?? "unknown",
      iceConnectionState: peer.iceConnectionState ?? "unknown",
      signalingState: peer.signalingState ?? "unknown",
      hasVideoSender: Boolean(inspection.sender),
      senderTrackState: inspection.sender?.track?.readyState ?? null,
      transceiverMid: inspection.transceiver?.mid ?? null,
      transceiverDirection: inspection.transceiver?.direction ?? null,
      transceiverCurrentDirection: inspection.transceiver?.currentDirection ?? null,
    });
    peerIndex += 1;
  }
  return result;
}

export async function collectVideoOutboundStats(
  sender: RTCRtpSender | null | undefined,
): Promise<VideoOutboundStatsSnapshot | null> {
  if (!sender || typeof sender.getStats !== "function") return null;
  try {
    const stats = await sender.getStats();
    let best: VideoOutboundStatsSnapshot | null = null;
    stats.forEach((report) => {
      if (report?.type !== "outbound-rtp") return;
      const mediaKind = (report as { kind?: string; mediaType?: string }).kind
        ?? (report as { mediaType?: string }).mediaType;
      if (mediaKind && mediaKind !== "video") return;
      const candidate: VideoOutboundStatsSnapshot = {
        framesSent: Number((report as { framesSent?: number }).framesSent ?? 0),
        framesEncoded: Number((report as { framesEncoded?: number }).framesEncoded ?? 0),
        packetsSent: Number((report as { packetsSent?: number }).packetsSent ?? 0),
        bytesSent: Number((report as { bytesSent?: number }).bytesSent ?? 0),
        frameWidth: typeof (report as { frameWidth?: unknown }).frameWidth === "number"
          ? (report as { frameWidth: number }).frameWidth
          : null,
        frameHeight: typeof (report as { frameHeight?: unknown }).frameHeight === "number"
          ? (report as { frameHeight: number }).frameHeight
          : null,
        qualityLimitationReason: typeof (report as { qualityLimitationReason?: unknown }).qualityLimitationReason === "string"
          ? (report as { qualityLimitationReason: string }).qualityLimitationReason
          : null,
        active: typeof (report as { active?: unknown }).active === "boolean"
          ? (report as { active: boolean }).active
          : null,
      };
      if (!best || candidate.bytesSent > best.bytesSent || candidate.framesEncoded > best.framesEncoded) {
        best = candidate;
      }
    });
    return best;
  } catch {
    return null;
  }
}

export type RtpDirectionSummary = {
  bytes: number;
  packets: number;
  packetsLost: number;
  framesEncoded: number;
  framesSent: number;
  framesDecoded: number;
  framesReceived: number;
};

export type SelectedCandidatePairDiagnostic = {
  state: string;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  protocol: string | null;
  roundTripTimeSeconds: number | null;
  bytesSent: number;
  bytesReceived: number;
};

export type CandidatePairPath = "relay" | "server-reflexive" | "peer-reflexive" | "host" | "unknown";

export function classifyCandidatePairPath(
  localCandidateType: string | null | undefined,
  remoteCandidateType: string | null | undefined,
): CandidatePairPath {
  const candidateTypes = [localCandidateType, remoteCandidateType];
  if (candidateTypes.includes("relay")) return "relay";
  if (candidateTypes.includes("srflx")) return "server-reflexive";
  if (candidateTypes.includes("prflx")) return "peer-reflexive";
  if (candidateTypes.includes("host")) return "host";
  return "unknown";
}

export type PeerTransportStatsReport = {
  connectionState: string;
  iceConnectionState: string;
  iceGatheringState: string;
  signalingState: string;
  selectedCandidatePair: SelectedCandidatePairDiagnostic | null;
  remoteReportedPacketLossRate: number | null;
  outboundAudio: RtpDirectionSummary;
  outboundVideo: RtpDirectionSummary;
  inboundAudio: RtpDirectionSummary;
  inboundVideo: RtpDirectionSummary;
};

function emptyRtpSummary(): RtpDirectionSummary {
  return {
    bytes: 0,
    packets: 0,
    packetsLost: 0,
    framesEncoded: 0,
    framesSent: 0,
    framesDecoded: 0,
    framesReceived: 0,
  };
}

export async function inspectPeerTransportStats(
  peer: RTCPeerConnection | null | undefined,
): Promise<PeerTransportStatsReport | null> {
  if (!peer || typeof peer.getStats !== "function") return null;
  try {
    const stats = await peer.getStats();
    const candidates = new Map<string, { candidateType: string | null; protocol: string | null }>();
    let selectedPairId: string | null = null;
    const rawPairs: Array<{
      id: string;
      state: string;
      nominated: boolean;
      selected: boolean;
      localCandidateId: string;
      remoteCandidateId: string;
      bytesSent: number;
      bytesReceived: number;
      roundTripTimeSeconds: number | null;
    }> = [];
    const outboundAudio = emptyRtpSummary();
    const outboundVideo = emptyRtpSummary();
    const inboundAudio = emptyRtpSummary();
    const inboundVideo = emptyRtpSummary();
    const remoteReportedLossRates: number[] = [];

    stats.forEach((rawReport, statId) => {
      const report = rawReport as Record<string, unknown>;
      const type = typeof report.type === "string" ? report.type : "";
      if (type === "transport" && typeof report.selectedCandidatePairId === "string") {
        selectedPairId = report.selectedCandidatePairId;
      } else if (type === "local-candidate" || type === "remote-candidate") {
        candidates.set(statId, {
          candidateType: typeof report.candidateType === "string" ? report.candidateType : null,
          protocol: typeof report.protocol === "string" ? report.protocol : null,
        });
      } else if (type === "candidate-pair") {
        rawPairs.push({
          id: statId,
          state: typeof report.state === "string" ? report.state : "unknown",
          nominated: Boolean(report.nominated),
          selected: Boolean(report.selected),
          localCandidateId: typeof report.localCandidateId === "string" ? report.localCandidateId : "",
          remoteCandidateId: typeof report.remoteCandidateId === "string" ? report.remoteCandidateId : "",
          bytesSent: Number(report.bytesSent ?? 0),
          bytesReceived: Number(report.bytesReceived ?? 0),
          roundTripTimeSeconds: typeof report.currentRoundTripTime === "number" ? report.currentRoundTripTime : null,
        });
      } else if (type === "outbound-rtp") {
        const mediaKind = report.kind ?? report.mediaType;
        const target = mediaKind === "audio" ? outboundAudio : mediaKind === "video" ? outboundVideo : null;
        if (target) {
          target.bytes += Number(report.bytesSent ?? 0);
          target.packets += Number(report.packetsSent ?? 0);
          target.framesEncoded += Number(report.framesEncoded ?? 0);
          target.framesSent += Number(report.framesSent ?? 0);
        }
      } else if (type === "inbound-rtp") {
        const mediaKind = report.kind ?? report.mediaType;
        const target = mediaKind === "audio" ? inboundAudio : mediaKind === "video" ? inboundVideo : null;
        if (target) {
          target.bytes += Number(report.bytesReceived ?? 0);
          target.packets += Number(report.packetsReceived ?? 0);
          target.packetsLost += Math.max(0, Number(report.packetsLost ?? 0));
          target.framesDecoded += Number(report.framesDecoded ?? 0);
          target.framesReceived += Number(report.framesReceived ?? 0);
        }
      } else if (type === "remote-inbound-rtp" && typeof report.fractionLost === "number") {
        remoteReportedLossRates.push(Math.min(1, Math.max(0, report.fractionLost)));
      }
    });

    const chosenPair =
      rawPairs.find((pair) => selectedPairId && pair.id === selectedPairId) ??
      rawPairs.find((pair) => pair.selected || (pair.nominated && pair.state === "succeeded")) ??
      rawPairs.find((pair) => pair.state === "succeeded") ??
      null;
    const localCand = chosenPair ? candidates.get(chosenPair.localCandidateId) : undefined;
    const remoteCand = chosenPair ? candidates.get(chosenPair.remoteCandidateId) : undefined;

    return {
      connectionState: peer.connectionState ?? "unknown",
      iceConnectionState: peer.iceConnectionState ?? "unknown",
      iceGatheringState: peer.iceGatheringState ?? "unknown",
      signalingState: peer.signalingState ?? "unknown",
      selectedCandidatePair: chosenPair
        ? {
            state: chosenPair.state,
            localCandidateType: localCand?.candidateType ?? null,
            remoteCandidateType: remoteCand?.candidateType ?? null,
            protocol: localCand?.protocol ?? remoteCand?.protocol ?? null,
            roundTripTimeSeconds: chosenPair.roundTripTimeSeconds,
            bytesSent: chosenPair.bytesSent,
            bytesReceived: chosenPair.bytesReceived,
          }
        : null,
      remoteReportedPacketLossRate: remoteReportedLossRates.length > 0 ? Math.max(...remoteReportedLossRates) : null,
      outboundAudio,
      outboundVideo,
      inboundAudio,
      inboundVideo,
    };
  } catch {
    return null;
  }
}

export type P2PConnectionQuality = "excellent" | "good" | "poor" | "lost" | "unknown";

export function classifyP2PConnectionQuality(
  report: PeerTransportStatsReport,
  previous?: PeerTransportStatsReport,
): P2PConnectionQuality {
  if (
    report.connectionState === "failed" || report.connectionState === "closed" ||
    report.iceConnectionState === "failed" || report.iceConnectionState === "closed"
  ) {
    return "lost";
  }
  if (
    report.connectionState !== "connected" &&
    report.iceConnectionState !== "connected" &&
    report.iceConnectionState !== "completed"
  ) {
    return "unknown";
  }

  const rtt = report.selectedCandidatePair?.roundTripTimeSeconds ?? null;
  const receivedNow = report.inboundAudio.packets + report.inboundVideo.packets;
  const lostNow = report.inboundAudio.packetsLost + report.inboundVideo.packetsLost;
  const receivedBefore = previous ? previous.inboundAudio.packets + previous.inboundVideo.packets : 0;
  const lostBefore = previous ? previous.inboundAudio.packetsLost + previous.inboundVideo.packetsLost : 0;
  const inboundPackets = previous && receivedNow >= receivedBefore ? receivedNow - receivedBefore : receivedNow;
  const lostPackets = previous && lostNow >= lostBefore ? lostNow - lostBefore : lostNow;
  const hasPacketSample = inboundPackets + lostPackets > 0;
  const inboundLossRate = hasPacketSample ? lostPackets / (inboundPackets + lostPackets) : null;
  const lossRate = report.remoteReportedPacketLossRate === null
    ? inboundLossRate
    : inboundLossRate === null
      ? report.remoteReportedPacketLossRate
      : Math.max(inboundLossRate, report.remoteReportedPacketLossRate);
  if (rtt === null && lossRate === null) return "unknown";
  if ((rtt !== null && rtt >= 0.8) || (lossRate !== null && lossRate >= 0.1)) return "poor";
  if ((rtt !== null && rtt >= 0.35) || (lossRate !== null && lossRate >= 0.03)) return "good";
  return "excellent";
}

export function recordCameraSwitchDiagnostic(
  event: Omit<CameraSwitchDiagnosticEvent, "timestamp">,
): CameraSwitchDiagnosticEvent {
  const entry: CameraSwitchDiagnosticEvent = {
    timestamp: new Date().toISOString(),
    ...event,
  };
  cameraSwitchDiagnosticsBuffer.push(entry);
  if (cameraSwitchDiagnosticsBuffer.length > MAX_CAMERA_DIAGNOSTICS) {
    cameraSwitchDiagnosticsBuffer.splice(0, cameraSwitchDiagnosticsBuffer.length - MAX_CAMERA_DIAGNOSTICS);
  }
  if (typeof console !== "undefined") {
    const logFn = entry.outcome === "error"
      ? console.error
      : entry.outcome === "warn"
        ? console.warn
        : console.info;
    logFn?.(`[vidora:camera-switch:${entry.mode}] ${entry.stage}`, entry.details);
  }
  return entry;
}

export function getCameraSwitchDiagnostics(): readonly CameraSwitchDiagnosticEvent[] {
  return [...cameraSwitchDiagnosticsBuffer];
}

export function clearCameraSwitchDiagnostics(): void {
  cameraSwitchDiagnosticsBuffer.length = 0;
}

export function buildCameraSwitchConstraints(options: {
  deviceIds?: readonly string[];
  facingMode?: "user" | "environment" | null;
}): MediaTrackConstraints[] {
  const constraintsList: MediaTrackConstraints[] = [];
  const facing = options.facingMode ?? undefined;
  const deviceIds = (options.deviceIds ?? []).filter(Boolean);
  for (const id of deviceIds) {
    constraintsList.push({
      deviceId: { exact: id },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      ...(facing ? { facingMode: { ideal: facing } } : {}),
    });
  }
  if (facing) {
    constraintsList.push({ facingMode: { exact: facing }, width: { ideal: 1280 }, height: { ideal: 720 } });
    constraintsList.push({ facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } });
  }
  // Fallback without resolution hints so cameras that reject 1280x720 can still switch cleanly.
  for (const id of deviceIds) {
    constraintsList.push({
      deviceId: { exact: id },
      ...(facing ? { facingMode: { ideal: facing } } : {}),
    });
  }
  if (facing) {
    constraintsList.push({ facingMode: { exact: facing } });
    constraintsList.push({ facingMode: { ideal: facing } });
  }
  return constraintsList;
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
