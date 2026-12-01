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

type LiveKitSdk = typeof import("livekit-client");
const DISCONNECTED = "disconnected" as ConnectionState;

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

  public getActiveVideoTrack(): MediaStreamTrack | null {
    if (!this.room) return null;
    const cameraPub = this.room.localParticipant.getTrackPublications().find((publication) => publication.source === "camera");
    const track = cameraPub?.track?.mediaStreamTrack;
    return track && track.readyState !== "ended" ? track : null;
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

  public async switchCamera(deviceId: string, facingMode: "user" | "environment" | null = null): Promise<boolean> {
    if (!this.room) return false;
    const prevDeviceId = this.preferredVideoDeviceId;
    const prevFacing = this.preferredCameraFacingMode;
    this.preferredVideoDeviceId = deviceId;
    this.preferredCameraFacingMode = facingMode;
    if (!this.isCameraEnabled()) {
      return true;
    }
    try {
      const switched = await this.room.switchActiveDevice("videoinput", deviceId);
      if (switched === false) {
        this.preferredVideoDeviceId = prevDeviceId;
        this.preferredCameraFacingMode = prevFacing;
        this.callbacks.onError?.(new Error("Could not switch camera device"));
        return false;
      }
      return true;
    } catch (err) {
      this.preferredVideoDeviceId = prevDeviceId;
      this.preferredCameraFacingMode = prevFacing;
      this.callbacks.onError?.(err instanceof Error ? err : new Error("Could not switch camera device"));
      return false;
    }
  }

  /**
   * Switches the current camera facing mode in place. If the camera is off,
   * remembers the preference without activating hardware until enabled.
   */
  public async switchCameraFacingMode(
    facingMode: "user" | "environment",
    targetDeviceId?: string,
  ): Promise<boolean> {
    if (!this.room) return false;
    const prevFacing = this.preferredCameraFacingMode;
    const prevDeviceId = this.preferredVideoDeviceId;
    this.preferredCameraFacingMode = facingMode;
    this.preferredVideoDeviceId = targetDeviceId;
    if (!this.isCameraEnabled()) {
      return true;
    }

    if (targetDeviceId) {
      try {
        const switched = await this.room.switchActiveDevice("videoinput", targetDeviceId);
        if (switched !== false) {
          return true;
        }
      } catch {
        // Fall through to track restart with facingMode below.
      }
    }

    const camera = this.room.localParticipant.getTrackPublications().find((publication) => publication.source === "camera")?.track as
      | { restartTrack?: (options: { facingMode: "user" | "environment" }) => Promise<void> }
      | undefined;
    if (!camera?.restartTrack) {
      this.preferredCameraFacingMode = prevFacing;
      this.preferredVideoDeviceId = prevDeviceId;
      this.callbacks.onError?.(new Error("Could not switch camera facing mode"));
      return false;
    }
    try {
      await camera.restartTrack({ facingMode });
      this.preferredVideoDeviceId = undefined;
      return true;
    } catch (err) {
      this.preferredCameraFacingMode = prevFacing;
      this.preferredVideoDeviceId = prevDeviceId;
      this.callbacks.onError?.(err instanceof Error ? err : new Error("Could not switch camera facing mode"));
      return false;
    }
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
    if (this.room) {
      try {
        await this.room.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.room = null;
    }
    this.encryptionWorker?.terminate();
    this.encryptionWorker = null;
    this.remoteStreams = {};
    this.preferredCameraFacingMode = null;
    this.preferredVideoDeviceId = undefined;
  }
}
