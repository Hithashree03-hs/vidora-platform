/**
 * LiveKit SFU Client Integration
 * Wraps livekit-client Room to handle media tracks, participants, active speakers,
 * and device switching for Vidora calls.
 */
import type {
  ConnectionQuality,
  ConnectionState,
  Participant,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  TrackPublication,
} from "livekit-client";
import {
  acquireCameraTrackWithLockRecovery,
  buildCameraSwitchConstraints,
  CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS,
  CAMERA_TRACK_READY_TIMEOUT_MS,
  CameraOperationCancelledError,
  CameraSwitchError,
  collectVideoOutboundStats,
  describeVideoTrackDiagnostics,
  getCameraTrackVerification,
  isCameraTrackHealthy,
  isCameraHardwareBusyError,
  isTrackLive,
  recordCameraSwitchDiagnostic,
  sanitizeCameraDiagnosticError,
  stopTrackIfLive,
  type CameraTrackVerification,
  waitForCameraTrackReady,
  waitForCameraHardwareRelease,
} from "./callDeviceSelection";
import { waitForVideoTrackFrame } from "./callMedia";

type LiveKitSdk = typeof import("livekit-client");
const DISCONNECTED = "disconnected" as ConnectionState;
type CameraFacingMode = "user" | "environment";
type SimulcastCodecSenderEntry = {
  mediaStreamTrack?: MediaStreamTrack;
  sender?: RTCRtpSender;
};
type RestartableCameraTrack = {
  mediaStreamTrack?: MediaStreamTrack;
  sender?: RTCRtpSender;
  isMuted?: boolean;
  isUpstreamPaused?: boolean;
  simulcastCodecs?: Map<string, SimulcastCodecSenderEntry>;
  restartTrack?: (options: { deviceId?: string; facingMode?: CameraFacingMode }) => Promise<void>;
  replaceTrack?: (track: MediaStreamTrack, options?: { userProvidedTrack?: boolean }) => Promise<unknown>;
  setDeviceId?: (deviceId: ConstrainDOMString) => Promise<boolean>;
  resumeUpstream?: () => Promise<void>;
  unmute?: () => Promise<unknown>;
};
type CameraOperationContext = { signal?: AbortSignal; generation: number; room: Room };

export type LiveKitRemoteStreamMap = Record<string, MediaStream>;

export type LiveKitClientCallbacks = {
  onParticipantConnected?: (participant: RemoteParticipant) => void;
  onParticipantDisconnected?: (participant: RemoteParticipant) => void;
  onStreamsChanged?: (streams: LiveKitRemoteStreamMap) => void;
  onTrackMuteChanged?: (userId: string, kind: "audio" | "video", muted: boolean) => void;
  onLocalCameraStateChanged?: (enabled: boolean) => void;
  onScreenShareChanged?: (sharing: boolean) => void;
  onActiveSpeakersChanged?: (speakerUserIds: string[]) => void;
  onConnectionStateChanged?: (state: ConnectionState) => void;
  onConnectionQualityChanged?: (userId: string, quality: "excellent" | "good" | "poor" | "lost") => void;
  onReconnected?: () => void;
  onError?: (error: Error) => void;
};

export class LiveKitCallSession {
  private room: Room | null = null;
  private sdk: LiveKitSdk | null = null;
  private encryptionWorker: Worker | null = null;
  private preferredCameraFacingMode: "user" | "environment" | null = null;
  private preferredVideoDeviceId: string | undefined = undefined;
  private remoteStreams: LiveKitRemoteStreamMap = {};
  private callbacks: LiveKitClientCallbacks = {};
  private cameraOperationGeneration = 0;
  private cameraVerification: CameraTrackVerification | null = null;

  constructor(callbacks: LiveKitClientCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public getRoom(): Room | null {
    return this.room;
  }

  public getConnectionState(): ConnectionState {
    return this.room?.state ?? DISCONNECTED;
  }

  public async connect(
    serverUrl: string,
    token: string,
    options: {
      cameraEnabled?: boolean;
      microphoneEnabled?: boolean;
      videoDeviceId?: string;
      audioDeviceId?: string;
      encryptionKey?: string | null;
    } = {},
  ): Promise<Room> {
    // Defer the large SDK download until a user actually joins an SFU call.
    const sdk = await import("livekit-client");

    // If a room already exists, disconnect first
    await this.disconnect();
    this.sdk = sdk;

    let e2eeOptions: { keyProvider: InstanceType<LiveKitSdk["ExternalE2EEKeyProvider"]>; worker: Worker } | undefined;
    if (options.encryptionKey) {
      if (!sdk.isE2EESupported()) {
        throw new Error("This browser cannot enable end-to-end encrypted LiveKit media. Use a supported browser or join by peer-to-peer mode.");
      }
      const keyProvider = new sdk.ExternalE2EEKeyProvider();
      await keyProvider.setKey(options.encryptionKey);
      const worker = new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), { type: "module" });
      this.encryptionWorker = worker;
      e2eeOptions = { keyProvider, worker };
    }

    let room: Room;
    try {
      room = new sdk.Room({
        adaptiveStream: true,
        dynacast: true,
        ...(e2eeOptions ? { e2ee: e2eeOptions } : {}),
      });
    } catch (error) {
      this.encryptionWorker?.terminate();
      this.encryptionWorker = null;
      throw error;
    }
    this.room = room;
    this.remoteStreams = {};
    this.preferredVideoDeviceId = options.videoDeviceId;

    this.bindRoomEvents(room, sdk);

    try {
      await room.connect(serverUrl, token);

      // Supplying an E2EE manager only configures the worker and key provider.
      // LiveKit also requires explicit activation before local tracks are published.
      if (e2eeOptions) {
        await room.setE2EEEnabled(true);
      }

      // Publish local media according to initial state
      if (options.cameraEnabled !== false) {
        const cameraOptions = {
          ...(options.videoDeviceId ? { deviceId: options.videoDeviceId } : {}),
          ...(!options.videoDeviceId && this.preferredCameraFacingMode ? { facingMode: this.preferredCameraFacingMode } : {}),
        };
        let publishError: unknown = null;
        for (let attempt = 0; attempt <= CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS.length; attempt += 1) {
          try {
            await room.localParticipant.setCameraEnabled(true, cameraOptions);
            publishError = null;
            break;
          } catch (err) {
            publishError = err;
            if (!isCameraHardwareBusyError(err) || attempt === CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS.length) {
              break;
            }
            await waitForCameraHardwareRelease(CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[attempt]);
          }
        }
        if (publishError) {
          const errMessage = publishError instanceof Error ? publishError.message : String(publishError);
          this.callbacks.onError?.(new Error(`Could not publish camera: ${errMessage}`));
        }
      } else {
        await room.localParticipant.setCameraEnabled(false).catch(() => undefined);
      }

      if (options.microphoneEnabled !== false) {
        await room.localParticipant.setMicrophoneEnabled(true, {
          deviceId: options.audioDeviceId,
        }).catch((err) => {
          this.callbacks.onError?.(new Error(`Could not publish microphone: ${err.message}`));
        });
      } else {
        await room.localParticipant.setMicrophoneEnabled(false).catch(() => undefined);
      }

      return room;
    } catch (error) {
      await this.disconnect();
      throw error;
    }
  }

  private bindRoomEvents(room: Room, sdk: LiveKitSdk): void {
    room.on(sdk.RoomEvent.Connected, () => {
      this.callbacks.onConnectionStateChanged?.(room.state);
    });

    room.on(sdk.RoomEvent.Reconnecting, () => {
      this.callbacks.onConnectionStateChanged?.(sdk.ConnectionState.Reconnecting);
    });

    room.on(sdk.RoomEvent.Reconnected, () => {
      this.callbacks.onConnectionStateChanged?.(sdk.ConnectionState.Connected);
      this.callbacks.onReconnected?.();
    });

    room.on(
      sdk.RoomEvent.ConnectionQualityChanged,
      (quality: ConnectionQuality, participant: Participant) => {
        let mappedQuality: "excellent" | "good" | "poor" | "lost" = "good";
        if (quality === sdk.ConnectionQuality.Excellent) mappedQuality = "excellent";
        else if (quality === sdk.ConnectionQuality.Good) mappedQuality = "good";
        else if (quality === sdk.ConnectionQuality.Poor) mappedQuality = "poor";
        else if (quality === sdk.ConnectionQuality.Lost) mappedQuality = "lost";

        this.callbacks.onConnectionQualityChanged?.(participant.identity, mappedQuality);
      },
    );

    room.on(sdk.RoomEvent.Disconnected, () => {
      this.callbacks.onConnectionStateChanged?.(sdk.ConnectionState.Disconnected);
      this.remoteStreams = {};
      this.callbacks.onStreamsChanged?.(this.remoteStreams);
    });

    room.on(sdk.RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
      this.callbacks.onParticipantConnected?.(participant);
    });

    room.on(sdk.RoomEvent.LocalTrackPublished, (publication) => {
      if (publication.source === sdk.Track.Source.ScreenShare) {
        this.callbacks.onScreenShareChanged?.(true);
      } else if (publication.source === sdk.Track.Source.Camera) {
        this.callbacks.onLocalCameraStateChanged?.(this.isCameraEnabled());
      }
    });

    room.on(sdk.RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.source === sdk.Track.Source.ScreenShare) {
        this.callbacks.onScreenShareChanged?.(false);
      } else if (publication.source === sdk.Track.Source.Camera) {
        this.callbacks.onLocalCameraStateChanged?.(this.isCameraEnabled());
      }
    });

    room.on(sdk.RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
      const userId = participant.identity;
      if (this.remoteStreams[userId]) {
        delete this.remoteStreams[userId];
        this.callbacks.onStreamsChanged?.({ ...this.remoteStreams });
      }
      this.callbacks.onParticipantDisconnected?.(participant);
    });

    room.on(
      sdk.RoomEvent.TrackSubscribed,
      (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        const userId = participant.identity;
        const previousTracks = this.remoteStreams[userId]?.getTracks() ?? [];
        const preservedTracks = track.mediaStreamTrack
          ? previousTracks.filter((existing) => existing.kind !== track.kind && existing.readyState !== "ended")
          : previousTracks;
        const nextTracks = track.mediaStreamTrack
          ? [...preservedTracks, track.mediaStreamTrack]
          : preservedTracks;
        this.remoteStreams[userId] = new MediaStream(nextTracks);

        this.callbacks.onStreamsChanged?.({ ...this.remoteStreams });
        const kind = track.kind === "audio" ? "audio" : "video";
        this.callbacks.onTrackMuteChanged?.(participant.identity, kind, Boolean(publication?.isMuted));
      },
    );

    room.on(
      sdk.RoomEvent.TrackUnsubscribed,
      (track: RemoteTrack, _publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        const userId = participant.identity;
        const stream = this.remoteStreams[userId];
        if (stream && track.mediaStreamTrack) {
          const remaining = stream.getTracks().filter(
            (existing) => existing !== track.mediaStreamTrack && existing.readyState !== "ended",
          );
          if (remaining.length === 0) {
            delete this.remoteStreams[userId];
          } else {
            this.remoteStreams[userId] = new MediaStream(remaining);
          }
          this.callbacks.onStreamsChanged?.({ ...this.remoteStreams });
        }
      },
    );

    room.on(sdk.RoomEvent.TrackMuted, (publication: TrackPublication, participant: Participant) => {
      const kind = publication.kind === sdk.Track.Kind.Audio ? "audio" : "video";
      this.callbacks.onTrackMuteChanged?.(participant.identity, kind, true);
      if (participant === room.localParticipant && publication.source === sdk.Track.Source.Camera) {
        this.callbacks.onLocalCameraStateChanged?.(this.isCameraEnabled());
      }
    });

    room.on(sdk.RoomEvent.TrackUnmuted, (publication: TrackPublication, participant: Participant) => {
      const kind = publication.kind === sdk.Track.Kind.Audio ? "audio" : "video";
      this.callbacks.onTrackMuteChanged?.(participant.identity, kind, false);
      if (participant === room.localParticipant && publication.source === sdk.Track.Source.Camera) {
        this.callbacks.onLocalCameraStateChanged?.(this.isCameraEnabled());
      }
    });

    room.on(sdk.RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      const speakerIds = speakers.map((s) => s.identity);
      this.callbacks.onActiveSpeakersChanged?.(speakerIds);
    });
  }

  public async setCameraEnabled(enabled: boolean, deviceId?: string): Promise<boolean> {
    if (!this.room) return false;
    try {
      if (deviceId) {
        this.preferredVideoDeviceId = deviceId;
        this.preferredCameraFacingMode = null;
      }
      const targetDeviceId = deviceId ?? this.preferredVideoDeviceId;
      const existingCamera = this.getCameraRestartTrack();
      if (enabled && existingCamera?.isMuted && targetDeviceId && typeof existingCamera.setDeviceId === "function") {
        await existingCamera.setDeviceId({ exact: targetDeviceId }).catch(() => undefined);
      }
      const options = enabled
        ? targetDeviceId
          ? { deviceId: targetDeviceId }
          : this.preferredCameraFacingMode
            ? { facingMode: this.preferredCameraFacingMode }
            : undefined
        : undefined;
      await this.room.localParticipant.setCameraEnabled(enabled, options);
      const isEnabled = this.isCameraEnabled();
      if (enabled && isEnabled && (this.preferredVideoDeviceId || this.preferredCameraFacingMode)) {
        const activeTrack = this.getActiveVideoTrack();
        const settings = this.getCameraTrackSettings(activeTrack);
        const deviceMismatch = Boolean(
          this.preferredVideoDeviceId && settings?.deviceId && settings.deviceId !== this.preferredVideoDeviceId,
        );
        const facingMismatch = Boolean(
          this.preferredCameraFacingMode && settings?.facingMode && settings.facingMode !== this.preferredCameraFacingMode,
        );
        if (activeTrack && (deviceMismatch || facingMismatch)) {
          if (this.preferredCameraFacingMode) {
            await this.switchCameraFacingMode(this.preferredCameraFacingMode, this.preferredVideoDeviceId);
          } else if (this.preferredVideoDeviceId) {
            await this.switchCamera(this.preferredVideoDeviceId, this.preferredCameraFacingMode);
          }
        }
      }
      return this.isCameraEnabled() === enabled;
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err : new Error("Could not toggle camera"));
      return false;
    }
  }

  public isCameraEnabled(): boolean {
    return Boolean(this.room?.localParticipant.isCameraEnabled);
  }

  public getCameraVerification(): CameraTrackVerification | null {
    return this.cameraVerification;
  }

  public getPreferredVideoDeviceId(): string | undefined {
    return this.preferredVideoDeviceId;
  }

  public getPreferredCameraFacingMode(): CameraFacingMode | null {
    return this.preferredCameraFacingMode;
  }

  public getActiveVideoTrack(): MediaStreamTrack | null {
    if (!this.room) return null;
    const cameraPub = this.room.localParticipant.getTrackPublications().find((publication) => publication.source === "camera");
    const track = cameraPub?.track?.mediaStreamTrack;
    return track?.kind === "video" && track.readyState === "live" ? track : null;
  }

  private getCameraRestartTrack(): RestartableCameraTrack | null {
    const publication = this.room?.localParticipant.getTrackPublications().find((item) => item.source === "camera");
    return (publication?.track as RestartableCameraTrack | undefined) ?? null;
  }

  private stopLateCameraTrack(room: Room, previousTrack: MediaStreamTrack | null): void {
    const publication = room.localParticipant.getTrackPublications().find((item) => item.source === "camera");
    const lateTrack = (publication?.track as RestartableCameraTrack | undefined)?.mediaStreamTrack;
    if (lateTrack && lateTrack !== previousTrack && lateTrack.readyState !== "ended") lateTrack.stop();
  }

  private getCameraTrackSettings(track = this.getActiveVideoTrack()): MediaTrackSettings | undefined {
    try {
      return track?.getSettings?.();
    } catch {
      return undefined;
    }
  }

  private cameraMatches(
    deviceId: string | undefined,
    facingMode: CameraFacingMode | undefined,
    previousTrack: MediaStreamTrack | null,
    requestAccepted: boolean,
  ): CameraTrackVerification | null {
    const track = this.getActiveVideoTrack();
    if (!track || track.enabled === false) return null;
    const settings = this.getCameraTrackSettings(track);
    if (deviceId && settings?.deviceId && settings.deviceId !== deviceId) return null;
    if (facingMode && settings?.facingMode && settings.facingMode !== facingMode) return null;
    const deviceSettingVerified = !deviceId || settings?.deviceId === deviceId;
    const facingSettingVerified = !facingMode || settings?.facingMode === facingMode;
    if ((settings?.deviceId || settings?.facingMode) && deviceSettingVerified && facingSettingVerified) return "settings";
    // Missing getSettings values are not treated as a match by themselves. A
    // completed SDK selection/restart must also replace the published track.
    if (requestAccepted && previousTrack && track !== previousTrack) return "constraint";
    return null;
  }

  private isCameraOperationCurrent(operation: CameraOperationContext): boolean {
    return this.room === operation.room &&
      this.cameraOperationGeneration === operation.generation &&
      !operation.signal?.aborted;
  }

  private async waitForCameraMatch(
    deviceId: string | undefined,
    facingMode: CameraFacingMode | undefined,
    previousTrack: MediaStreamTrack | null,
    operation: CameraOperationContext,
  ): Promise<CameraTrackVerification | null> {
    const deadline = Date.now() + CAMERA_TRACK_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!this.isCameraOperationCurrent(operation)) return null;
      const track = this.getActiveVideoTrack();
      // The SDK's restartTrack stops the previous MediaStreamTrack before
      // acquiring its replacement. If acquisition failed, there is no active
      // track to poll; return so the bounded hardware-release recovery can run.
      if (!track) return null;
      const verification = this.cameraMatches(deviceId, facingMode, previousTrack, true);
      if (verification) {
        const ready = await waitForCameraTrackReady(track, Math.max(0, deadline - Date.now()), operation.signal);
        if (!this.isCameraOperationCurrent(operation)) return null;
        if (!ready) return null;
        const rendered = await waitForVideoTrackFrame(track, { signal: operation.signal });
        if (!this.isCameraOperationCurrent(operation)) return null;
        return rendered ? this.cameraMatches(deviceId, facingMode, previousTrack, true) : null;
      }
      await new Promise((resolve) => {
        const onAbort = () => {
          clearTimeout(timeout);
          operation.signal?.removeEventListener("abort", onAbort);
          resolve(undefined);
        };
        const timeout = setTimeout(() => {
          operation.signal?.removeEventListener("abort", onAbort);
          resolve(undefined);
        }, 50);
        operation.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    return null;
  }

  private async restartCamera(
    options: { deviceId?: string; facingMode?: CameraFacingMode },
    operation: CameraOperationContext,
    previousTrack: MediaStreamTrack | null,
  ): Promise<CameraTrackVerification | null> {
    const camera = this.getCameraRestartTrack();
    if (!camera?.restartTrack || !this.isCameraOperationCurrent(operation)) return null;
    let restartError: unknown = null;
    for (let attempt = 0; attempt < CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS.length; attempt += 1) {
      if (!this.isCameraOperationCurrent(operation)) return null;
      if (!this.getActiveVideoTrack()) {
        await waitForCameraHardwareRelease(CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS[attempt], operation.signal);
        if (!this.isCameraOperationCurrent(operation)) return null;
      }
      try {
        await camera.restartTrack(options);
        restartError = null;
        break;
      } catch (err) {
        restartError = err;
        if (!this.isCameraOperationCurrent(operation)) return null;
        if (!isCameraHardwareBusyError(err) || attempt === CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS.length - 1) {
          throw err;
        }
      }
    }
    if (restartError) throw restartError;
    if (!this.isCameraOperationCurrent(operation)) {
      const lateTrack = camera.mediaStreamTrack ?? null;
      if (lateTrack && lateTrack !== previousTrack && lateTrack.readyState !== "ended") lateTrack.stop();
      return null;
    }
    return this.waitForCameraMatch(options.deviceId, options.facingMode, previousTrack, operation);
  }

  private async restorePreviousCamera(
    deviceId?: string,
    facingMode?: CameraFacingMode,
    operation?: CameraOperationContext,
    previousTrack: MediaStreamTrack | null = null,
  ): Promise<{ deviceId?: string; facingMode?: CameraFacingMode } | null> {
    const attempts: Array<{
      options: { deviceId?: string; facingMode?: CameraFacingMode };
      expectedDeviceId?: string;
      expectedFacingMode?: CameraFacingMode;
    }> = [];
    if (deviceId && facingMode) {
      attempts.push({ options: { deviceId, facingMode }, expectedDeviceId: deviceId, expectedFacingMode: facingMode });
    }
    if (deviceId) attempts.push({ options: { deviceId }, expectedDeviceId: deviceId, expectedFacingMode: facingMode });
    if (facingMode) attempts.push({ options: { facingMode }, expectedFacingMode: facingMode });
    for (const attempt of attempts) {
      if (operation && !this.isCameraOperationCurrent(operation)) return null;
      try {
        const verification = operation
          ? await this.restartCamera(attempt.options, operation, previousTrack)
          : null;
        if (operation && verification) {
          const settings = this.getCameraTrackSettings();
          return {
            deviceId: settings?.deviceId,
            facingMode: settings?.facingMode === "user" || settings?.facingMode === "environment"
              ? settings.facingMode
              : undefined,
          };
        } else if (!operation) return null;
      } catch {
        // Try the other saved selector when the device ID is no longer usable.
      }
    }
    return null;
  }

  public async setMicrophoneEnabled(enabled: boolean, deviceId?: string): Promise<boolean> {
    if (!this.room) return false;
    try {
      await this.room.localParticipant.setMicrophoneEnabled(enabled, deviceId ? { deviceId } : undefined);
      return this.isMicrophoneEnabled() === enabled;
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err : new Error("Could not toggle microphone"));
      return false;
    }
  }

  public isMicrophoneEnabled(): boolean {
    return Boolean(this.room?.localParticipant.isMicrophoneEnabled);
  }

  /** Returns a display stream containing local media publications, if present. */
  public getLocalMediaStream(): MediaStream | null {
    if (!this.room || typeof MediaStream === "undefined") return null;
    const publications = this.room.localParticipant.getTrackPublications();
    const tracks = publications
      .filter((publication) => publication.source === "screen_share" || publication.source === "camera" || publication.source === "microphone")
      .sort((left, right) => {
        // When presenting, show the shared screen in the local video tile.
        if (left.source === "screen_share") return -1;
        if (right.source === "screen_share") return 1;
        return 0;
      })
      .map((publication) => publication.track?.mediaStreamTrack)
      .filter((track): track is MediaStreamTrack => Boolean(track && track.readyState !== "ended"));
    return tracks.length ? new MediaStream(tracks) : null;
  }

  private async adoptLocalVideoTrack(
    room: Room,
    camera: RestartableCameraTrack | null,
    nextTrack: MediaStreamTrack,
    operation: CameraOperationContext,
  ): Promise<boolean> {
    if (!this.isCameraOperationCurrent(operation)) {
      stopTrackIfLive(nextTrack);
      return false;
    }
    if (!isTrackLive(nextTrack)) {
      throw new Error("Replacement camera track is not live.");
    }
    const activeCamera = this.getCameraRestartTrack() ?? camera;
    const canReplaceInPlace = Boolean(
      activeCamera &&
      typeof activeCamera.replaceTrack === "function" &&
      activeCamera.sender &&
      activeCamera.sender.transport?.state !== "closed" &&
      !activeCamera.isMuted,
    );

    let method: "replaceTrack" | "republish" = "republish";
    let needsRepublish = !canReplaceInPlace;

    if (canReplaceInPlace && activeCamera?.replaceTrack) {
      method = "replaceTrack";
      await activeCamera.replaceTrack(nextTrack, { userProvidedTrack: false });
      if (!this.isCameraOperationCurrent(operation)) {
        stopTrackIfLive(nextTrack);
        return false;
      }
      if (activeCamera.isUpstreamPaused && typeof activeCamera.resumeUpstream === "function") {
        await activeCamera.resumeUpstream().catch(() => undefined);
      }
      if (activeCamera.isMuted) {
        await activeCamera.unmute?.().catch(() => undefined);
      }
      if (activeCamera.isMuted || activeCamera.sender?.transport?.state === "closed" || !isTrackLive(nextTrack)) {
        needsRepublish = isTrackLive(nextTrack);
        recordCameraSwitchDiagnostic({
          mode: "livekit",
          stage: "replace-fallback-republish",
          outcome: "warn",
          details: {
            isMuted: Boolean(activeCamera.isMuted),
            transportState: activeCamera.sender?.transport?.state ?? null,
            nextTrack: describeVideoTrackDiagnostics(nextTrack),
          },
        });
      } else if (activeCamera.simulcastCodecs) {
        const sourceForClones = activeCamera.mediaStreamTrack ?? nextTrack;
        for (const simulcastEntry of activeCamera.simulcastCodecs.values()) {
          if (simulcastEntry.sender && simulcastEntry.sender.transport?.state !== "closed") {
            const oldSimulcastTrack = simulcastEntry.mediaStreamTrack;
            const cloned = sourceForClones.clone();
            simulcastEntry.mediaStreamTrack = cloned;
            await simulcastEntry.sender.replaceTrack(cloned);
            if (oldSimulcastTrack && oldSimulcastTrack !== cloned && oldSimulcastTrack !== nextTrack) {
              stopTrackIfLive(oldSimulcastTrack);
            }
          }
        }
      }
    }

    if (needsRepublish) {
      method = "republish";
      if (activeCamera) {
        await room.localParticipant.unpublishTrack(activeCamera as never, true).catch(() => undefined);
      }
      if (!this.isCameraOperationCurrent(operation)) {
        stopTrackIfLive(nextTrack);
        return false;
      }
      if (!isTrackLive(nextTrack)) {
        throw new Error("Replacement camera track ended before republish.");
      }
      nextTrack.enabled = true;
      const LocalVideoTrackCtor = this.sdk?.LocalVideoTrack;
      const trackToPublish = LocalVideoTrackCtor
        ? new LocalVideoTrackCtor(nextTrack, nextTrack.getConstraints(), false)
        : nextTrack;
      await room.localParticipant.publishTrack(
        trackToPublish as never,
        { source: this.sdk?.Track.Source.Camera ?? ("camera" as never) },
      );
      if (!this.isCameraOperationCurrent(operation)) {
        stopTrackIfLive(nextTrack);
        return false;
      }
    }

    const updatedCamera = this.getCameraRestartTrack() ?? activeCamera;
    const outboundStats = await collectVideoOutboundStats(updatedCamera?.sender);
    recordCameraSwitchDiagnostic({
      mode: "livekit",
      stage: "adopt-complete",
      outcome: "info",
      details: {
        method,
        hasSender: Boolean(updatedCamera?.sender),
        senderTrackState: updatedCamera?.sender?.track?.readyState ?? null,
        transportState: updatedCamera?.sender?.transport?.state ?? null,
        isMuted: Boolean(updatedCamera?.isMuted),
        isUpstreamPaused: Boolean(updatedCamera?.isUpstreamPaused),
        nextTrack: describeVideoTrackDiagnostics(this.getActiveVideoTrack() ?? nextTrack),
        outboundStats,
      },
    });

    const resolvedDeviceId = this.getCameraTrackSettings(nextTrack)?.deviceId;
    if (resolvedDeviceId) {
      const localParticipant = room.localParticipant as { activeDeviceMap?: Map<MediaDeviceKind, string> };
      localParticipant.activeDeviceMap?.set?.("videoinput", resolvedDeviceId);
      const roomWithDefaults = room as unknown as {
        options?: { videoCaptureDefaults?: { deviceId?: ConstrainDOMString } };
      };
      if (roomWithDefaults.options?.videoCaptureDefaults) {
        roomWithDefaults.options.videoCaptureDefaults.deviceId = { exact: resolvedDeviceId };
      }
    }
    return true;
  }

  private async switchWithReplaceTrack(options: {
    room: Room;
    camera: RestartableCameraTrack;
    operation: CameraOperationContext;
    previousTrack: MediaStreamTrack | null;
    previousDeviceId?: string;
    previousFacing?: CameraFacingMode;
    prevDeviceId?: string;
    prevFacing: CameraFacingMode | null;
    candidateDeviceIds: string[];
    facingMode: CameraFacingMode | null;
    disallowSameDeviceId?: string;
    defaultFailureMessage: string;
  }): Promise<boolean> {
    const {
      room,
      camera,
      operation,
      previousTrack,
      previousDeviceId,
      previousFacing,
      prevDeviceId,
      prevFacing,
      candidateDeviceIds,
      facingMode,
      disallowSameDeviceId,
      defaultFailureMessage,
    } = options;

    const constraintsList = buildCameraSwitchConstraints({
      deviceIds: candidateDeviceIds,
      facingMode,
    });

    const restoreConstraintsList = buildCameraSwitchConstraints({
      deviceIds: previousDeviceId ? [previousDeviceId] : [],
      facingMode: previousFacing,
    });

    let failure: unknown = new Error(defaultFailureMessage);
    let previousTrackStopped = false;
    let restoredTrack: MediaStreamTrack | null = null;
    let acquiredTrack: MediaStreamTrack | null = null;

    recordCameraSwitchDiagnostic({
      mode: "livekit",
      stage: "switch-start",
      outcome: "info",
      details: {
        targetFacing: facingMode,
        candidateCount: candidateDeviceIds.length,
        previousTrack: describeVideoTrackDiagnostics(previousTrack),
        senderHasTrack: Boolean(camera.sender?.track),
      },
    });

    try {
      const acquired = await acquireCameraTrackWithLockRecovery({
        constraintsList,
        currentTrack: previousTrack,
        disallowSameDeviceId,
        allowSameDeviceIdIfFacingModeMatches: facingMode ?? undefined,
        restoreConstraints: restoreConstraintsList[0],
        restoreConstraintsList,
        signal: operation.signal,
      });
      previousTrackStopped = acquired.previousTrackStopped;
      acquiredTrack = acquired.nextTrack;
      if (!this.isCameraOperationCurrent(operation)) {
        if (acquired.nextTrack.readyState !== "ended") acquired.nextTrack.stop();
        return false;
      }

      const adopted = await this.adoptLocalVideoTrack(room, camera, acquired.nextTrack, operation);
      if (!adopted) return false;

      const activeTrack = this.getActiveVideoTrack() ?? acquired.nextTrack;
      const settings = this.getCameraTrackSettings(activeTrack);
      const resolvedFacing = settings?.facingMode === "user" || settings?.facingMode === "environment"
        ? settings.facingMode
        : facingMode;
      this.cameraVerification = acquired.verification;
      this.preferredVideoDeviceId = settings?.deviceId || candidateDeviceIds[0] || undefined;
      this.preferredCameraFacingMode = resolvedFacing ?? null;
      return true;
    } catch (err) {
      recordCameraSwitchDiagnostic({
        mode: "livekit",
        stage: "switch-error",
        outcome: "warn",
        details: {
          error: sanitizeCameraDiagnosticError(err),
          previousTrackStopped,
          previousTrack: describeVideoTrackDiagnostics(previousTrack),
        },
      });
      if (acquiredTrack && acquiredTrack !== this.getActiveVideoTrack() && acquiredTrack.readyState !== "ended") {
        acquiredTrack.stop();
      }
      if (err instanceof CameraOperationCancelledError || !this.isCameraOperationCurrent(operation)) {
        if (err instanceof CameraSwitchError && err.restoredTrack && err.restoredTrack.readyState !== "ended") {
          err.restoredTrack.stop();
        }
        return false;
      }
      failure = err instanceof CameraSwitchError ? ((err as Error & { cause?: unknown }).cause ?? err) : err;
      if (err instanceof CameraSwitchError) {
        // Keep the acquisition result: a later LiveKit replace/adoption error
        // must not erase the fact that the old Android camera was released.
        previousTrackStopped = previousTrackStopped || err.previousTrackStopped || !isCameraTrackHealthy(previousTrack);
        restoredTrack = err.restoredTrack ?? restoredTrack;
      } else {
        previousTrackStopped = previousTrackStopped || !isCameraTrackHealthy(previousTrack);
      }
      if (
        restoredTrack &&
        !isCameraTrackHealthy(restoredTrack) &&
        restoredTrack !== previousTrack &&
        restoredTrack !== this.getActiveVideoTrack() &&
        restoredTrack.readyState !== "ended"
      ) {
        restoredTrack.stop();
        restoredTrack = null;
      }
      if ((!restoredTrack || !isCameraTrackHealthy(restoredTrack)) && previousTrackStopped && restoreConstraintsList.length > 0) {
        try {
          const recovered = await acquireCameraTrackWithLockRecovery({
            constraintsList: restoreConstraintsList,
            currentTrack: previousTrack?.readyState === "live" ? previousTrack : null,
            signal: operation.signal,
          });
          restoredTrack = recovered.nextTrack;
        } catch {
          restoredTrack = null;
        }
      }
    }

    let restored = false;
    if (previousTrackStopped) {
      if (restoredTrack && isCameraTrackHealthy(restoredTrack)) {
        try {
          restored = await this.adoptLocalVideoTrack(room, camera, restoredTrack, operation);
        } catch {
          if (restoredTrack.readyState !== "ended") restoredTrack.stop();
          restored = false;
        }
      }
      if (!this.isCameraOperationCurrent(operation)) return false;

      if (restored && restoredTrack) {
        const settings = this.getCameraTrackSettings(restoredTrack);
        const restoredFacing = settings?.facingMode === "user" || settings?.facingMode === "environment"
          ? settings.facingMode
          : previousFacing ?? prevFacing ?? null;
        this.cameraVerification = getCameraTrackVerification(restoredTrack, restoreConstraintsList[0], true);
        this.preferredVideoDeviceId = settings?.deviceId ?? previousDeviceId ?? prevDeviceId;
        this.preferredCameraFacingMode = restoredFacing;
      } else {
        this.preferredVideoDeviceId = prevDeviceId;
        this.preferredCameraFacingMode = prevFacing;
        try {
          await room.localParticipant.setCameraEnabled(false);
          if (!this.isCameraOperationCurrent(operation)) return false;
        } catch {
          // Keep the saved selector so the user can try enabling the camera again.
        }
      }
    } else {
      this.preferredVideoDeviceId = prevDeviceId;
      this.preferredCameraFacingMode = prevFacing;
    }

    if (!this.isCameraOperationCurrent(operation)) return false;
    this.callbacks.onError?.(failure instanceof Error ? failure : new Error(defaultFailureMessage));
    return false;
  }

  private async switchCameraInternal(options: {
    candidateDeviceIds: string[];
    facingMode: CameraFacingMode | null;
    signal?: AbortSignal;
    requireDeviceIdMatchOnSwitchActiveDevice: boolean;
    defaultFailureMessage: string;
  }): Promise<boolean> {
    if (!this.room) return false;
    const room = this.room;
    this.cameraOperationGeneration += 1;
    const operation: CameraOperationContext = {
      signal: options.signal,
      generation: this.cameraOperationGeneration,
      room,
    };
    const prevDeviceId = this.preferredVideoDeviceId;
    const prevFacing = this.preferredCameraFacingMode;
    const primaryTargetId = options.candidateDeviceIds[0];

    if (!this.isCameraEnabled()) {
      this.preferredVideoDeviceId = primaryTargetId;
      this.preferredCameraFacingMode = options.facingMode;
      const mutedCamera = this.getCameraRestartTrack();
      if (primaryTargetId && typeof mutedCamera?.setDeviceId === "function") {
        await mutedCamera.setDeviceId({ exact: primaryTargetId }).catch(() => undefined);
      }
      return true;
    }

    const previousTrack = this.getActiveVideoTrack();
    const previousSettings = this.getCameraTrackSettings(previousTrack);
    const previousDeviceId = previousSettings?.deviceId || prevDeviceId;
    const previousFacing = previousSettings?.facingMode === "user" || previousSettings?.facingMode === "environment"
      ? previousSettings.facingMode
      : prevFacing ?? undefined;
    const camera = this.getCameraRestartTrack();

    if (
      camera &&
      typeof camera.replaceTrack === "function" &&
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function"
    ) {
      return this.switchWithReplaceTrack({
        room,
        camera,
        operation,
        previousTrack,
        previousDeviceId,
        previousFacing,
        prevDeviceId,
        prevFacing,
        candidateDeviceIds: options.candidateDeviceIds,
        facingMode: options.facingMode,
        disallowSameDeviceId: previousDeviceId,
        defaultFailureMessage: options.defaultFailureMessage,
      });
    }

    let failure: unknown = new Error(options.defaultFailureMessage);
    for (const targetDeviceId of options.candidateDeviceIds) {
      if (!this.isCameraOperationCurrent(operation)) return false;
      try {
        const switched = await room.switchActiveDevice("videoinput", targetDeviceId);
        if (!this.isCameraOperationCurrent(operation)) {
          this.stopLateCameraTrack(room, previousTrack);
          return false;
        }
        const verification = switched !== false
          ? await this.waitForCameraMatch(targetDeviceId, options.facingMode ?? undefined, previousTrack, operation)
          : null;
        if (verification) {
          if (!this.isCameraOperationCurrent(operation)) return false;
          this.cameraVerification = verification;
          this.preferredVideoDeviceId = targetDeviceId;
          this.preferredCameraFacingMode = options.facingMode;
          return true;
        }
        failure = new Error("The selected camera did not become active.");
      } catch (err) {
        failure = err;
      }

      if (!this.isCameraOperationCurrent(operation)) return false;
      try {
        const verification = await this.restartCamera(
          { deviceId: targetDeviceId, ...(options.facingMode ? { facingMode: options.facingMode } : {}) },
          operation,
          previousTrack,
        );
        if (verification) {
          if (!this.isCameraOperationCurrent(operation)) return false;
          this.cameraVerification = verification;
          this.preferredVideoDeviceId = options.requireDeviceIdMatchOnSwitchActiveDevice
            ? targetDeviceId
            : (this.getCameraTrackSettings()?.deviceId || undefined);
          this.preferredCameraFacingMode = options.facingMode;
          return true;
        }
        failure = new Error("The requested camera direction did not become active.");
      } catch (err) {
        failure = err;
      }
    }

    if (options.facingMode && this.isCameraOperationCurrent(operation)) {
      try {
        const verification = await this.restartCamera({ facingMode: options.facingMode }, operation, previousTrack);
        if (verification) {
          if (!this.isCameraOperationCurrent(operation)) return false;
          this.cameraVerification = verification;
          this.preferredVideoDeviceId = this.getCameraTrackSettings()?.deviceId || undefined;
          this.preferredCameraFacingMode = options.facingMode;
          return true;
        }
        failure = new Error("The requested camera direction did not become active.");
      } catch (err) {
        failure = err;
      }
    }

    if (!this.isCameraOperationCurrent(operation)) return false;

    const restoredCamera = await this.restorePreviousCamera(previousDeviceId, previousFacing, operation, previousTrack);
    if (!this.isCameraOperationCurrent(operation)) return false;
    const restored = restoredCamera !== null;
    this.preferredVideoDeviceId = restored
      ? restoredCamera.deviceId ?? previousDeviceId ?? prevDeviceId
      : prevDeviceId;
    this.preferredCameraFacingMode = restored
      ? restoredCamera.facingMode ?? previousFacing ?? prevFacing ?? null
      : prevFacing;
    if (!restored) {
      try {
        await room.localParticipant.setCameraEnabled(false);
        if (!this.isCameraOperationCurrent(operation)) return false;
      } catch {
        // Keep the saved selector so the user can try enabling the camera again.
      }
    }
    if (!this.isCameraOperationCurrent(operation)) return false;
    this.callbacks.onError?.(failure instanceof Error
      ? failure
      : new Error(restored ? "Could not switch camera; the previous camera was restored." : "Could not switch camera or restore the previous camera."));
    return false;
  }

  public async switchCamera(
    deviceId: string,
    facingMode: "user" | "environment" | null = null,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.switchCameraInternal({
      candidateDeviceIds: deviceId ? [deviceId] : [],
      facingMode,
      signal,
      requireDeviceIdMatchOnSwitchActiveDevice: true,
      defaultFailureMessage: "Could not switch camera device",
    });
  }

  /**
   * Switches the current camera facing mode in place. If the camera is off,
   * remembers the preference without activating hardware until enabled.
   */
  public async switchCameraFacingMode(
    facingMode: CameraFacingMode,
    targetDeviceId?: string | string[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    const candidateDeviceIds = Array.isArray(targetDeviceId)
      ? targetDeviceId.filter(Boolean)
      : targetDeviceId
        ? [targetDeviceId]
        : [];
    return this.switchCameraInternal({
      candidateDeviceIds,
      facingMode,
      signal,
      requireDeviceIdMatchOnSwitchActiveDevice: false,
      defaultFailureMessage: "Could not switch camera facing mode",
    });
  }

  public async switchMicrophone(deviceId: string): Promise<boolean> {
    if (!this.room) return false;
    try {
      const switched = await this.room.switchActiveDevice("audioinput", deviceId);
      if (switched === false) {
        this.callbacks.onError?.(new Error("Could not switch microphone device"));
        return false;
      }
      return true;
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err : new Error("Could not switch microphone device"));
      return false;
    }
  }

  public async setScreenShareEnabled(enabled: boolean): Promise<boolean> {
    if (!this.room) return false;
    try {
      await this.room.localParticipant.setScreenShareEnabled(enabled);
      return true;
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err : new Error("Could not toggle screen share"));
      return false;
    }
  }

  public async disconnect(): Promise<void> {
    this.cameraOperationGeneration += 1;
    this.cameraVerification = null;
    this.sdk = null;
    const room = this.room;
    this.room = null;
    if (room) {
      try {
        await room.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.encryptionWorker?.terminate();
    this.encryptionWorker = null;
    this.remoteStreams = {};
    this.preferredCameraFacingMode = null;
    this.preferredVideoDeviceId = undefined;
  }
}
