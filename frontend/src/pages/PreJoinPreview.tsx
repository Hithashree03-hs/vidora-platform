import { useEffect, useRef, useState } from "react";
import { acquireCameraTrackWithLockRecovery, enumerateCallDevices, getParticipantInitials, type AvailableDevices } from "./callDeviceSelection";
import { attachVideoStream, getMediaAccessError, stopMediaStream } from "./callMedia";

export type PreJoinSettings = {
  cameraEnabled: boolean;
  microphoneEnabled: boolean;
  videoDeviceId?: string;
  audioDeviceId?: string;
};

export function PreJoinPreview({
  userName,
  meetingCode,
  isStarting,
  onJoin,
  onCancel,
}: {
  userName: string;
  meetingCode: string;
  isStarting?: boolean;
  onJoin: (settings: PreJoinSettings) => void;
  onCancel: () => void;
}) {
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(true);
  const [devices, setDevices] = useState<AvailableDevices>({ audioInputs: [], videoInputs: [], audioOutputs: [] });
  const [selectedVideoId, setSelectedVideoId] = useState<string>("");
  const [selectedAudioId, setSelectedAudioId] = useState<string>("");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [previewState, setPreviewState] = useState<"inactive" | "waiting" | "rendering" | "unavailable">("inactive");
  const [permissionError, setPermissionError] = useState<string>("");
  const [isInitializing, setIsInitializing] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewControllerRef = useRef<AbortController | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Initialize devices and preview stream
  useEffect(() => {
    let active = true;

    async function initPreview() {
      setIsInitializing(true);
      setPermissionError("");

      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Camera and microphone access is not supported by your browser.");
        }

        // Request user media to prompt permissions and acquire device labels
        const initialStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: true,
        });

        if (!active) {
          stopMediaStream(initialStream);
          return;
        }

        streamRef.current = initialStream;
        setStream(initialStream);

        // Enumerate devices now that permissions have been granted and match the active stream's devices
        const available = await enumerateCallDevices();
        if (active) {
          setDevices(available);
          const activeVideoId = initialStream.getVideoTracks()[0]?.getSettings?.().deviceId;
          const activeAudioId = initialStream.getAudioTracks()[0]?.getSettings?.().deviceId;
          const matchedVideo = activeVideoId
            ? available.videoInputs.find((device) => device.deviceId === activeVideoId)?.deviceId
            : undefined;
          const matchedAudio = activeAudioId
            ? available.audioInputs.find((device) => device.deviceId === activeAudioId)?.deviceId
            : undefined;
          if (matchedVideo ?? available.videoInputs[0]?.deviceId) {
            setSelectedVideoId(matchedVideo ?? available.videoInputs[0].deviceId);
          }
          if (matchedAudio ?? available.audioInputs[0]?.deviceId) {
            setSelectedAudioId(matchedAudio ?? available.audioInputs[0].deviceId);
          }
        }
      } catch (err) {
        if (!active) return;
        const msg = getMediaAccessError(err);
        setPermissionError(msg);

        // Even if permission failed, enumerate what we can
        const available = await enumerateCallDevices();
        if (active) setDevices(available);
      } finally {
        if (active) setIsInitializing(false);
      }
    }

    void initPreview();

    return () => {
      active = false;
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  // Handle camera device change
  const handleCameraChange = async (deviceId: string) => {
    setSelectedVideoId(deviceId);
    if (!cameraEnabled) return;

    const currentStream = streamRef.current;
    const oldTrack = currentStream?.getVideoTracks()[0] ?? null;
    const oldDeviceId = oldTrack?.getSettings?.().deviceId;
    try {
      const { nextTrack } = await acquireCameraTrackWithLockRecovery({
        constraintsList: [deviceId ? { deviceId: { exact: deviceId } } : {}],
        currentTrack: oldTrack,
        restoreConstraints: oldDeviceId ? { deviceId: { exact: oldDeviceId } } : undefined,
      });

      if (streamRef.current) {
        if (oldTrack && oldTrack !== nextTrack) {
          streamRef.current.removeTrack(oldTrack);
          if (oldTrack.readyState !== "ended") oldTrack.stop();
        }
        streamRef.current.addTrack(nextTrack);
        setStream(new MediaStream(streamRef.current.getTracks()));
      } else {
        nextTrack.stop();
      }
      setPermissionError("");
    } catch (err) {
      if (err && typeof err === "object" && "restoredTrack" in err) {
        const restored = (err as { restoredTrack?: MediaStreamTrack | null }).restoredTrack;
        if (restored && streamRef.current) {
          if (oldTrack) streamRef.current.removeTrack(oldTrack);
          streamRef.current.addTrack(restored);
          setStream(new MediaStream(streamRef.current.getTracks()));
          if (oldDeviceId) setSelectedVideoId(oldDeviceId);
        } else if (oldTrack && oldTrack.readyState === "ended" && streamRef.current) {
          streamRef.current.removeTrack(oldTrack);
          setStream(new MediaStream(streamRef.current.getTracks()));
        }
      }
      setPermissionError(getMediaAccessError(err));
    }
  };

  // Handle microphone device change
  const handleMicrophoneChange = async (deviceId: string) => {
    setSelectedAudioId(deviceId);
    if (!microphoneEnabled) return;

    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      });

      const nextAudioTrack = nextStream.getAudioTracks()[0];
      if (nextAudioTrack && streamRef.current) {
        const oldTrack = streamRef.current.getAudioTracks()[0];
        if (oldTrack) {
          streamRef.current.removeTrack(oldTrack);
          oldTrack.stop();
        }
        streamRef.current.addTrack(nextAudioTrack);
        setStream(new MediaStream(streamRef.current.getTracks()));
      }
    } catch (err) {
      setPermissionError(getMediaAccessError(err));
    }
  };

  // Toggle Camera
  const toggleCamera = () => {
    const nextState = !cameraEnabled;
    setCameraEnabled(nextState);
    if (streamRef.current) {
      streamRef.current.getVideoTracks().forEach((track) => {
        track.enabled = nextState;
      });
    }
  };

  // Toggle Microphone
  const toggleMicrophone = () => {
    const nextState = !microphoneEnabled;
    setMicrophoneEnabled(nextState);
    if (streamRef.current) {
      streamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = nextState;
      });
    }
  };

  // Attach stream to preview video
  useEffect(() => () => {
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    let active = true;
    let noTrackTimer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    let attachController: AbortController | null = null;
    previewControllerRef.current?.abort();
    previewControllerRef.current = controller;
    let boundTracks: MediaStreamTrack[] = [];
    const playbackEvents = ["loadeddata", "loadedmetadata", "canplay", "playing", "resize", "timeupdate"] as const;
    const markRendered = () => {
      if (active && video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) setPreviewState("rendering");
    };
    const markWaiting = () => { if (active) setPreviewState("waiting"); };
    const startAttachment = () => {
      if (!active || !video || !stream || !cameraEnabled) return;
      attachController?.abort();
      const nextAttach = new AbortController();
      attachController = nextAttach;
      const onOuterAbort = () => nextAttach.abort();
      controller.signal.addEventListener("abort", onOuterAbort, { once: true });
      setPreviewState("waiting");
      void attachVideoStream(video, stream, { signal: nextAttach.signal }).then((started) => {
        controller.signal.removeEventListener("abort", onOuterAbort);
        if (active && !nextAttach.signal.aborted) setPreviewState(started ? "rendering" : "unavailable");
      });
    };
    const onTrackUnmute = () => {
      startAttachment();
    };
    const unbindTracks = () => {
      boundTracks.forEach((track) => track.removeEventListener("unmute", onTrackUnmute));
      boundTracks = [];
    };
    const bindTracks = () => {
      unbindTracks();
      boundTracks = stream?.getVideoTracks() ?? [];
      boundTracks.forEach((track) => track.addEventListener("unmute", onTrackUnmute));
    };
    const onStreamTrackChange = () => {
      bindTracks();
      startAttachment();
    };
    if (video && stream && cameraEnabled) {
      startAttachment();
      playbackEvents.forEach((eventName) => video.addEventListener(eventName, markRendered));
      video.addEventListener("waiting", markWaiting);
      stream.addEventListener("addtrack", onStreamTrackChange);
      stream.addEventListener("removetrack", onStreamTrackChange);
      bindTracks();
    } else if (video) {
      video.srcObject = null;
      if (cameraEnabled) {
        setPreviewState("waiting");
        noTrackTimer = setTimeout(() => { if (active) setPreviewState("unavailable"); }, 5_000);
      } else {
        setPreviewState("inactive");
      }
    }
    return () => {
      active = false;
      if (noTrackTimer !== null) clearTimeout(noTrackTimer);
      attachController?.abort();
      controller.abort();
      previewControllerRef.current?.abort();
      previewControllerRef.current = null;
      playbackEvents.forEach((eventName) => video?.removeEventListener(eventName, markRendered));
      video?.removeEventListener("waiting", markWaiting);
      stream?.removeEventListener("addtrack", onStreamTrackChange);
      stream?.removeEventListener("removetrack", onStreamTrackChange);
      unbindTracks();
    };
  }, [stream, cameraEnabled]);

  const handleJoinClick = () => {
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    onJoin({
      cameraEnabled,
      microphoneEnabled,
      videoDeviceId: selectedVideoId || undefined,
      audioDeviceId: selectedAudioId || undefined,
    });
  };

  const initials = getParticipantInitials(userName);
  const noCameraAvailable = devices.videoInputs.length === 0 && !isInitializing;
  const noMicAvailable = devices.audioInputs.length === 0 && !isInitializing;

  return (
    <div className="prejoin-container" aria-label="Meeting pre-join device preview">
      <div className="prejoin-card">
        <div className="prejoin-header">
          <h2>Ready to join?</h2>
          <p className="prejoin-meeting-info">
            {isStarting ? "Starting a new meeting" : `Joining meeting ${meetingCode}`}
          </p>
          <p className="prejoin-user-info">
            Joining as <strong>{userName}</strong>
          </p>
        </div>

        {permissionError && (
          <div className="prejoin-alert" role="alert">
            <p>⚠️ {permissionError}</p>
          </div>
        )}

        {/* Video Preview Box */}
        <div className="prejoin-preview-box">
          {cameraEnabled && !noCameraAvailable ? (
            <>
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="prejoin-video"
                aria-label="Your camera preview"
              />
              {previewState !== "rendering" && (
                <div className="prejoin-video-state" role="status" aria-live="polite">
                  <span>{previewState === "unavailable" ? "Camera is enabled, but video frames are not arriving." : "Connecting camera..."}</span>
                  {previewState === "unavailable" && stream && (
                    <button
                      type="button"
                      onClick={() => {
                        const element = videoRef.current;
                        if (!element || !stream) return;
                        previewControllerRef.current?.abort();
                        const controller = new AbortController();
                        previewControllerRef.current = controller;
                        setPreviewState("waiting");
                        void attachVideoStream(element, stream, { signal: controller.signal }).then((started) => {
                          if (!controller.signal.aborted) setPreviewState(started ? "rendering" : "unavailable");
                        });
                      }}
                    >
                      Retry preview
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="prejoin-avatar-box">
              <div className="avatar-circle prejoin-avatar">{initials}</div>
              <p className="avatar-name">{userName}</p>
              <p className="prejoin-camera-state-text">
                {noCameraAvailable ? "No camera detected" : "Camera is turned off"}
              </p>
            </div>
          )}

          {/* Quick overlay controls */}
          <div className="prejoin-quick-controls">
            <button
              type="button"
              className={`preview-toggle-btn ${!microphoneEnabled ? "btn-off" : ""}`}
              onClick={toggleMicrophone}
              title={microphoneEnabled ? "Mute microphone" : "Unmute microphone"}
              disabled={noMicAvailable}
            >
              {microphoneEnabled ? "🎤 Mic On" : "🔇 Muted"}
            </button>
            <button
              type="button"
              className={`preview-toggle-btn ${!cameraEnabled ? "btn-off" : ""}`}
              onClick={toggleCamera}
              title={cameraEnabled ? "Turn camera off" : "Turn camera on"}
              disabled={noCameraAvailable}
            >
              {cameraEnabled ? "📷 Cam On" : "🚫 Cam Off"}
            </button>
          </div>
        </div>

        {/* Device Selectors */}
        <div className="prejoin-device-selectors">
          <div className="device-select-group">
            <label htmlFor="prejoin-camera-select">Camera</label>
            <select
              id="prejoin-camera-select"
              value={selectedVideoId}
              onChange={(e) => void handleCameraChange(e.target.value)}
              disabled={noCameraAvailable}
            >
              {devices.videoInputs.map((cam) => (
                <option key={cam.deviceId} value={cam.deviceId}>
                  {cam.label}
                </option>
              ))}
              {noCameraAvailable && <option value="">No camera available</option>}
            </select>
          </div>

          <div className="device-select-group">
            <label htmlFor="prejoin-mic-select">Microphone</label>
            <select
              id="prejoin-mic-select"
              value={selectedAudioId}
              onChange={(e) => void handleMicrophoneChange(e.target.value)}
              disabled={noMicAvailable}
            >
              {devices.audioInputs.map((mic) => (
                <option key={mic.deviceId} value={mic.deviceId}>
                  {mic.label}
                </option>
              ))}
              {noMicAvailable && <option value="">No microphone available</option>}
            </select>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="prejoin-actions">
          <button type="button" className="call-secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary-button prejoin-join-btn" onClick={handleJoinClick}>
            {isStarting ? "Start Meeting" : "Join Now"}
          </button>
        </div>
      </div>
    </div>
  );
}
