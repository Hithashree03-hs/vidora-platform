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
  CAMERA_HARDWARE_RELEASE_RETRY_DELAYS_MS,
  CAMERA_TRACK_READY_TIMEOUT_MS,
  CameraOperationCancelledError,
  isCameraHardwareBusyError,
  type CameraTrackVerification,
  waitForCameraTrackReady,
  waitForCameraHardwareRelease,
} from "./callDeviceSelection";
import { waitForVideoTrackFrame } from "./callMedia";

type LiveKitSdk = typeof import("livekit-client");
const DISCONNECTED = "disconnected" as ConnectionState;
type CameraFacingMode = "user" | "environment";
type RestartableCameraTrack = {
  mediaStreamTrack?: MediaStreamTrack;
  restartTrack?: (options: { deviceId?: string; facingMode?: CameraFacingMode }) => Promise<void>;
};
type CameraOperationContext = { signal?: AbortSignal; generation: number; room: Room };

export type LiveKitRemoteStreamMap = Record<string, MediaStream>;

export type LiveKitClientCallbacks = {
  onParticipantConnected?: (participant: RemoteParticipant) => void;
  onParticipantDisconnected?: (participant: RemoteParticipant) => void;
  onStreamsChanged?: (streams: LiveKitRemoteStreamMap) => void;
  onTrackMuteChanged?: (userId: string, kind: "audio" | "video", muted: boolean) => void;
  onScreenShareChanged?: (sharing: boolean) => void;
  onActiveSpeakersChanged?: (speakerUserIds: string[]) => void;
  onConnectionStateChanged?: (state: ConnectionState) => void;
  onConnectionQualityChanged?: (userId: string, quality: "excellent" | "good" | "poor" | "lost") => void;
  onReconnected?: () => void;
  onError?: (error: Error) => void;
};

export class LiveKitCallSession {
  private room: Room | null = null;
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
        await room.localParticipant.setCameraEnabled(true, {
          ...(options.videoDeviceId ? { deviceId: options.videoDeviceId } : {}),
          ...(!options.videoDeviceId && this.preferredCameraFacingMode ? { facingMode: this.preferredCameraFacingMode } : {}),
        }).catch((err) => {
          this.callbacks.onError?.(new Error(`Could not publish camera: ${err.message}`));
        });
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
      }
    });

    room.on(sdk.RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.source === sdk.Track.Source.ScreenShare) {
        this.callbacks.onScreenShareChanged?.(false);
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
      (track: RemoteTrack, _publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        const userId = participant.identity;
        let stream = this.remoteStreams[userId];
        if (!stream) {
          stream = new MediaStream();
          this.remoteStreams[userId] = stream;
        }

        if (track.mediaStreamTrack) {
          // Remove existing track of same kind if any
          const existing = track.kind === sdk.Track.Kind.Video
            ? stream.getVideoTracks()
            : stream.getAudioTracks();
          existing.forEach((t) => stream.removeTrack(t));

          stream.addTrack(track.mediaStreamTrack);
        }

        this.callbacks.onStreamsChanged?.({ ...this.remoteStreams });
      },
    );

    room.on(
      sdk.RoomEvent.TrackUnsubscribed,
      (track: RemoteTrack, _publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        const userId = participant.identity;
        const stream = this.remoteStreams[userId];
        if (stream && track.mediaStreamTrack) {
          stream.removeTrack(track.mediaStreamTrack);
          if (stream.getTracks().length === 0) {
            delete this.remoteStreams[userId];
          }
          this.callbacks.onStreamsChanged?.({ ...this.remoteStreams });
        }
      },
    );

    room.on(sdk.RoomEvent.TrackMuted, (publication: TrackPublication, participant: Participant) => {
      const kind = publication.kind === sdk.Track.Kind.Audio ? "audio" : "video";
      this.callbacks.onTrackMuteChanged?.(participant.identity, kind, true);
    });

    room.on(sdk.RoomEvent.TrackUnmuted, (publication: TrackPublication, participant: Participant) => {
      const kind = publication.kind === sdk.Track.Kind.Audio ? "audio" : "video";
      this.callbacks.onTrackMuteChanged?.(participant.identity, kind, false);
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
      const options = enabled
        ? (deviceId ?? this.preferredVideoDeviceId)
          ? { deviceId: (deviceId ?? this.preferredVideoDeviceId)! }
          : this.preferredCameraFacingMode
            ? { facingMode: this.preferredCameraFacingMode }
            : undefined
        : undefined;
      await this.room.localParticipant.setCameraEnabled(enabled, options);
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

  public async switchCamera(
    deviceId: string,
    facingMode: "user" | "environment" | null = null,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!this.room) return false;
    const room = this.room;
    const operation: CameraOperationContext = { signal, generation: this.cameraOperationGeneration, room };
    const prevDeviceId = this.preferredVideoDeviceId;
    const prevFacing = this.preferredCameraFacingMode;
    if (!this.isCameraEnabled()) {
      this.preferredVideoDeviceId = deviceId;
      this.preferredCameraFacingMode = facingMode;
      return true;
    }

    const previousTrack = this.getActiveVideoTrack();
    const previousSettings = this.getCameraTrackSettings(previousTrack);
    const previousDeviceId = previousSettings?.deviceId || prevDeviceId;
    const previousFacing = previousSettings?.facingMode === "user" || previousSettings?.facingMode === "environment"
      ? previousSettings.facingMode
      : prevFacing ?? undefined;
    let failure: unknown = new Error("Could not switch camera device");
    try {
      const switched = await room.switchActiveDevice("videoinput", deviceId);
      if (!this.isCameraOperationCurrent(operation)) {
        this.stopLateCameraTrack(room, previousTrack);
        return false;
      }
      const verification = switched !== false
        ? await this.waitForCameraMatch(deviceId, facingMode ?? undefined, previousTrack, operation)
        : null;
      if (verification) {
        if (!this.isCameraOperationCurrent(operation)) return false;
        this.cameraVerification = verification;
        this.preferredVideoDeviceId = deviceId;
        this.preferredCameraFacingMode = facingMode;
        return true;
      }
      failure = new Error("The selected camera did not become active.");
    } catch (err) {
      failure = err;
    }

    try {
      const verification = await this.restartCamera({ deviceId, ...(facingMode ? { facingMode } : {}) }, operation, previousTrack);
      if (verification) {
        if (!this.isCameraOperationCurrent(operation)) return false;
        this.cameraVerification = verification;
        this.preferredVideoDeviceId = deviceId;
        this.preferredCameraFacingMode = facingMode;
        return true;
      }
    } catch (err) {
      failure = err;
    }

    if (facingMode && this.isCameraOperationCurrent(operation)) {
      try {
        const verification = await this.restartCamera({ facingMode }, operation, previousTrack);
        if (verification) {
          if (!this.isCameraOperationCurrent(operation)) return false;
          this.cameraVerification = verification;
          this.preferredVideoDeviceId = this.getCameraTrackSettings()?.deviceId || undefined;
          this.preferredCameraFacingMode = facingMode;
          return true;
        }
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
      : new Error(restored ? "Could not switch camera device; the previous camera was restored." : "Could not switch camera device or restore the previous camera."));
    return false;
  }

  /**
   * Switches the current camera facing mode in place. If the camera is off,
   * remembers the preference without activating hardware until enabled.
   */
  public async switchCameraFacingMode(
    facingMode: CameraFacingMode,
    targetDeviceId?: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!this.room) return false;
    const room = this.room;
    const operation: CameraOperationContext = { signal, generation: this.cameraOperationGeneration, room };
    const prevFacing = this.preferredCameraFacingMode;
    const prevDeviceId = this.preferredVideoDeviceId;
    if (!this.isCameraEnabled()) {
      this.preferredCameraFacingMode = facingMode;
      this.preferredVideoDeviceId = targetDeviceId;
      return true;
    }

    const previousTrack = this.getActiveVideoTrack();
    const previousSettings = this.getCameraTrackSettings(previousTrack);
    const previousDeviceId = previousSettings?.deviceId || prevDeviceId;
    const previousFacing = previousSettings?.facingMode === "user" || previousSettings?.facingMode === "environment"
      ? previousSettings.facingMode
      : prevFacing ?? undefined;
    let failure: unknown = new Error("Could not switch camera facing mode");

    if (targetDeviceId) {
      try {
        const switched = await room.switchActiveDevice("videoinput", targetDeviceId);
        if (!this.isCameraOperationCurrent(operation)) {
          this.stopLateCameraTrack(room, previousTrack);
          return false;
        }
        const verification = switched !== false
          ? await this.waitForCameraMatch(targetDeviceId, facingMode, previousTrack, operation)
          : null;
        if (verification) {
          if (!this.isCameraOperationCurrent(operation)) return false;
          this.cameraVerification = verification;
          this.preferredCameraFacingMode = facingMode;
          this.preferredVideoDeviceId = targetDeviceId;
          return true;
        }
        failure = new Error("The selected camera did not become active.");
      } catch (err) {
        failure = err;
      }
    }

    try {
      const verification = await this.restartCamera({ ...(targetDeviceId ? { deviceId: targetDeviceId } : {}), facingMode }, operation, previousTrack);
      if (verification) {
        if (!this.isCameraOperationCurrent(operation)) return false;
        this.cameraVerification = verification;
        const activeDeviceId = this.getCameraTrackSettings()?.deviceId;
        this.preferredCameraFacingMode = facingMode;
        this.preferredVideoDeviceId = activeDeviceId || undefined;
        return true;
      }
      failure = new Error("The requested camera direction did not become active.");
    } catch (err) {
      failure = err;
    }

    if (targetDeviceId && this.isCameraOperationCurrent(operation)) {
      try {
        const verification = await this.restartCamera({ facingMode }, operation, previousTrack);
        if (verification) {
          if (!this.isCameraOperationCurrent(operation)) return false;
          this.cameraVerification = verification;
          this.preferredCameraFacingMode = facingMode;
          this.preferredVideoDeviceId = this.getCameraTrackSettings()?.deviceId || undefined;
          return true;
        }
      } catch (err) {
        failure = err;
      }
    }

    if (!this.isCameraOperationCurrent(operation)) return false;

      const restoredCamera = await this.restorePreviousCamera(previousDeviceId, previousFacing, operation, previousTrack);
    if (!this.isCameraOperationCurrent(operation)) return false;
    const restored = restoredCamera !== null;
    this.preferredCameraFacingMode = restored
      ? restoredCamera.facingMode ?? previousFacing ?? prevFacing ?? null
      : prevFacing;
    this.preferredVideoDeviceId = restored
      ? restoredCamera.deviceId ?? previousDeviceId ?? prevDeviceId
      : prevDeviceId;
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
