import { useEffect, useRef, useState } from "react";
import { getParticipantInitials } from "./callDeviceSelection";
import { attachVideoStreamWithRetries } from "./callMedia";

export type GridParticipant = {
  userId: string;
  name: string;
  stream: MediaStream | null;
  onVideoStateChange?: (state: ParticipantVideoState) => void;
  isLocal: boolean;
  isMuted: boolean;
  isCameraOff: boolean;
  isSpeaking: boolean;
  isHost?: boolean;
  isCoHost?: boolean;
  isHandRaised?: boolean;
  isScreenSharing?: boolean;
  connectionState?: string;
};

export type FloatingReaction = {
  id: string;
  emoji: string;
  senderName?: string;
  xPercent?: number;
};

export type ParticipantVideoState = "inactive" | "waiting" | "rendering" | "unavailable";

export function ParticipantTile({
  participant,
  isPresenterStage = false,
}: {
  participant: GridParticipant;
  isPresenterStage?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const previewControllerRef = useRef<AbortController | null>(null);
  const reportedVideoStateRef = useRef<ParticipantVideoState>("inactive");
  const [videoState, setVideoState] = useState<ParticipantVideoState>("inactive");
  const {
    userId,
    name,
    stream,
    onVideoStateChange,
    isLocal,
    isMuted,
    isCameraOff,
    isSpeaking,
    isHost,
    isCoHost,
    isHandRaised,
    isScreenSharing,
    connectionState,
  } = participant;

  useEffect(() => () => {
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (audioRef.current) {
      audioRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || isLocal) return;
    let active = true;
    let resumeHandler: (() => void) | null = null;

    const detachResumeHandler = () => {
      if (!resumeHandler || typeof window === "undefined") return;
      window.removeEventListener("pointerdown", resumeHandler);
      window.removeEventListener("keydown", resumeHandler);
      resumeHandler = null;
    };

    const attemptAudioPlay = () => {
      void audio.play().then(detachResumeHandler).catch((err: unknown) => {
        const errName = err && typeof err === "object" && "name" in err ? String(err.name) : "";
        if (!active || errName !== "NotAllowedError" || resumeHandler || typeof window === "undefined") return;
        resumeHandler = () => {
          if (active && audio.srcObject) attemptAudioPlay();
        };
        window.addEventListener("pointerdown", resumeHandler, { passive: true });
        window.addEventListener("keydown", resumeHandler, { passive: true });
      });
    };

    const syncRemoteAudio = () => {
      const audioTracks = stream?.getAudioTracks().filter((track) => track.readyState !== "ended") ?? [];
      if (audioTracks.length === 0) {
        detachResumeHandler();
        if (audio.srcObject !== null) audio.srcObject = null;
        return;
      }
      const existing = audio.srcObject instanceof MediaStream ? audio.srcObject.getAudioTracks() : [];
      const unchanged = existing.length === audioTracks.length && existing.every((t, i) => t === audioTracks[i]);
      if (!unchanged) {
        audio.srcObject = new MediaStream(audioTracks);
        attemptAudioPlay();
      }
    };

    syncRemoteAudio();
    if (!stream || typeof stream.addEventListener !== "function") {
      return () => {
        active = false;
        detachResumeHandler();
      };
    }
    stream.addEventListener("addtrack", syncRemoteAudio);
    stream.addEventListener("removetrack", syncRemoteAudio);
    return () => {
      active = false;
      detachResumeHandler();
      stream.removeEventListener("addtrack", syncRemoteAudio);
      stream.removeEventListener("removetrack", syncRemoteAudio);
    };
  }, [stream, isLocal]);

  useEffect(() => {
    let active = true;
    const element = videoRef.current;
    if (!element) return;
    const controller = new AbortController();
    let attachController: AbortController | null = null;
    let noTrackTimer: ReturnType<typeof setTimeout> | null = null;
    previewControllerRef.current?.abort();
    previewControllerRef.current = controller;
    let boundTracks: MediaStreamTrack[] = [];
    let frameRecoveryId: number | null = null;
    const playbackEvents = ["playing", "loadeddata", "loadedmetadata", "canplay", "resize", "timeupdate"] as const;

    const clearNoTrackTimer = () => {
      if (noTrackTimer !== null) {
        clearTimeout(noTrackTimer);
        noTrackTimer = null;
      }
    };
    const stopFrameRecoveryMonitor = () => {
      if (frameRecoveryId !== null && typeof element.cancelVideoFrameCallback === "function") {
        element.cancelVideoFrameCallback(frameRecoveryId);
      }
      frameRecoveryId = null;
    };
    const hasLiveVideoTrack = () => Boolean(stream?.getVideoTracks().some((track) => track.readyState !== "ended"));
    const reportVideoState = (state: ParticipantVideoState) => {
      if (!active) return;
      if (state === "rendering") stopFrameRecoveryMonitor();
      setVideoState(state);
      if (reportedVideoStateRef.current !== state) {
        reportedVideoStateRef.current = state;
        onVideoStateChange?.(state);
      }
    };
    const startFrameRecoveryMonitor = () => {
      if (
        !active ||
        isCameraOff ||
        !hasLiveVideoTrack() ||
        frameRecoveryId !== null ||
        typeof element.requestVideoFrameCallback !== "function"
      ) {
        return;
      }
      const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
        frameRecoveryId = null;
        if (!active || isCameraOff || !hasLiveVideoTrack()) return;
        if (
          (metadata.width > 0 && metadata.height > 0) ||
          (element.readyState >= 2 && element.videoWidth > 0 && element.videoHeight > 0)
        ) {
          reportVideoState("rendering");
          return;
        }
        startFrameRecoveryMonitor();
      };
      frameRecoveryId = element.requestVideoFrameCallback(onFrame);
    };
    const markWaiting = () => {
      reportVideoState("waiting");
      startFrameRecoveryMonitor();
    };
    const markUnavailable = () => {
      if (!hasLiveVideoTrack()) {
        stopFrameRecoveryMonitor();
        reportVideoState("unavailable");
      }
    };
    const markPlaying = () => {
      if (active && element.readyState >= 2 && element.videoWidth > 0 && element.videoHeight > 0 && hasLiveVideoTrack()) {
        reportVideoState("rendering");
      }
    };
    const startAttachment = () => {
      if (!active || !stream || isCameraOff) return;
      clearNoTrackTimer();
      attachController?.abort();
      const nextAttach = new AbortController();
      attachController = nextAttach;
      const onOuterAbort = () => nextAttach.abort();
      controller.signal.addEventListener("abort", onOuterAbort, { once: true });
      reportVideoState("waiting");
      startFrameRecoveryMonitor();
      void attachVideoStreamWithRetries(element, stream, { signal: nextAttach.signal }).then((started) => {
        controller.signal.removeEventListener("abort", onOuterAbort);
        if (!active || nextAttach.signal.aborted) return;
        if (started) {
          reportVideoState("rendering");
        } else {
          reportVideoState("unavailable");
          startFrameRecoveryMonitor();
        }
      });
    };
    const onTrackUnmute = () => {
      if (stream && !isCameraOff && hasLiveVideoTrack()) {
        if (
          reportedVideoStateRef.current === "rendering" &&
          element.srcObject === stream &&
          element.readyState >= 2 &&
          element.videoWidth > 0 &&
          !element.paused
        ) {
          return;
        }
        startAttachment();
      }
    };
    const unbindTrackListeners = () => {
      boundTracks.forEach((track) => {
        track.removeEventListener("mute", markWaiting);
        track.removeEventListener("unmute", onTrackUnmute);
        track.removeEventListener("ended", markUnavailable);
      });
      boundTracks = [];
    };
    const bindTrackListeners = () => {
      unbindTrackListeners();
      boundTracks = stream?.getVideoTracks() ?? [];
      boundTracks.forEach((track) => {
        track.addEventListener("mute", markWaiting);
        track.addEventListener("unmute", onTrackUnmute);
        track.addEventListener("ended", markUnavailable);
      });
    };
    const onStreamTrackChange = () => {
      if (!active || !stream || isCameraOff) return;
      bindTrackListeners();
      if (hasLiveVideoTrack()) {
        startAttachment();
      } else {
        attachController?.abort();
        reportVideoState("waiting");
        if (noTrackTimer === null) {
          noTrackTimer = setTimeout(() => {
            if (active && !hasLiveVideoTrack()) reportVideoState("unavailable");
          }, 5_000);
        }
      }
    };

    if (stream && !isCameraOff) {
      element.addEventListener("waiting", markWaiting);
      element.addEventListener("stalled", markWaiting);
      playbackEvents.forEach((eventName) => element.addEventListener(eventName, markPlaying));
      stream.addEventListener("addtrack", onStreamTrackChange);
      stream.addEventListener("removetrack", onStreamTrackChange);
      bindTrackListeners();
      if (hasLiveVideoTrack()) {
        startAttachment();
      } else {
        reportVideoState("waiting");
        noTrackTimer = setTimeout(() => {
          if (active && !hasLiveVideoTrack()) reportVideoState("unavailable");
        }, 5_000);
      }
    } else {
      element.srcObject = null;
      reportVideoState(isCameraOff ? "inactive" : "waiting");
      if (!isCameraOff) noTrackTimer = setTimeout(() => reportVideoState("unavailable"), 5_000);
    }

    return () => {
      active = false;
      clearNoTrackTimer();
      stopFrameRecoveryMonitor();
      attachController?.abort();
      controller.abort();
      previewControllerRef.current?.abort();
      previewControllerRef.current = null;
      element.removeEventListener("waiting", markWaiting);
      element.removeEventListener("stalled", markWaiting);
      playbackEvents.forEach((eventName) => element.removeEventListener(eventName, markPlaying));
      stream?.removeEventListener("addtrack", onStreamTrackChange);
      stream?.removeEventListener("removetrack", onStreamTrackChange);
      unbindTrackListeners();
    };
  }, [stream, isCameraOff, onVideoStateChange]);

  const initials = getParticipantInitials(name);
  const connectionFailed = !isLocal && (connectionState === "failed" || connectionState === "lost");

  return (
    <article
      className={`participant-tile ${isSpeaking ? "tile-speaking" : ""} ${isCameraOff ? "tile-camera-off" : ""} ${isPresenterStage ? "presenter-stage-tile" : ""}`}
      data-user-id={userId}
      aria-label={`${name} ${isLocal ? "(You)" : ""}`}
    >
      {/* Remote audio playback stays mounted even when camera is off */}
      {!isLocal && <audio ref={audioRef} autoPlay playsInline className="participant-audio" />}

      {/* Video element when camera is on */}
      {!isCameraOff && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="participant-video"
        />
      )}

      {/* Avatar placeholder when camera is off */}
      {isCameraOff && (
        <div className="avatar-placeholder" aria-label={`${name} camera off`}>
          <div className="avatar-circle">{initials}</div>
          <span className="avatar-name">{name}</span>
          <span className="camera-off-indicator">Camera off</span>
        </div>
      )}

      {/* Badges Overlay */}
      <div className="tile-top-badges">
        <div className="role-badges">
          {isLocal && <span className="badge badge-you">You</span>}
          {isHost && <span className="badge badge-host">Host</span>}
          {!isHost && isCoHost && <span className="badge badge-cohost">Co-host</span>}
          {connectionState && connectionState !== "connected" && (
            <span className={`badge badge-conn ${connectionState === "reconnecting" ? "badge-reconnecting" : connectionState === "poor" || connectionState === "lost" || connectionState === "failed" ? "badge-poor" : connectionState === "excellent" || connectionState === "good" ? "badge-quality-good" : ""}`}>
              {connectionState === "reconnecting" ? "Reconnecting" : connectionState === "excellent" ? "Excellent connection" : connectionState === "good" ? "Good connection" : connectionState === "poor" ? "Poor connection" : connectionState === "lost" ? "Connection lost" : `Connection ${connectionState}`}
            </span>
          )}
        </div>
        <div className="status-badges">
          {isHandRaised && <span className="badge badge-hand" title="Hand raised">✋ Hand raised</span>}
          {isScreenSharing && <span className="badge badge-screen" title="Sharing screen">🖥️ Sharing</span>}
        </div>
      </div>

      {!isCameraOff && videoState !== "rendering" && (
        <div className="video-state-overlay" role="status" aria-live="polite">
          <span>
            {connectionFailed
              ? "Connection failed — remote video could not connect."
              : videoState === "unavailable"
                ? "Video isn’t arriving."
                : "Connecting video…"}
          </span>
          {!connectionFailed && videoState === "unavailable" && stream && (
            <button
              type="button"
              className="play-blocked-overlay-btn"
              onClick={() => {
                const element = videoRef.current;
                if (!element || !stream) return;
                previewControllerRef.current?.abort();
                const controller = new AbortController();
                previewControllerRef.current = controller;
                setVideoState("waiting");
                reportedVideoStateRef.current = "waiting";
                onVideoStateChange?.("waiting");
                void attachVideoStreamWithRetries(element, stream, { signal: controller.signal }).then((started) => {
                  if (!controller.signal.aborted) {
                    const nextState = started ? "rendering" : "unavailable";
                    setVideoState(nextState);
                    reportedVideoStateRef.current = nextState;
                    onVideoStateChange?.(nextState);
                  }
                });
              }}
            >
              {isLocal ? "Retry camera preview" : "Retry video"}
            </button>
          )}
        </div>
      )}

      {/* Bottom Info Bar */}
      <div className="tile-bottom-bar">
        <span className="participant-display-name">
          {name} {isLocal ? "(You)" : ""}
        </span>
        <span className={`mic-badge ${isMuted ? "mic-muted" : isSpeaking ? "mic-speaking" : "mic-active"}`}>
          {isMuted ? "🔇 Muted" : isSpeaking ? "🔊 Speaking" : "🎤 On"}
        </span>
      </div>

    </article>
  );
}

export function ParticipantVideoGrid({
  participants,
  isFullscreen,
  onToggleFullscreen,
  floatingReactions,
  layoutMode,
  onToggleLayoutMode,
}: {
  participants: GridParticipant[];
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  floatingReactions?: FloatingReaction[];
  layoutMode?: "grid" | "presenter";
  onToggleLayoutMode?: () => void;
}) {
  const count = participants.length;
  const hasScreenShare = participants.some((p) => p.isScreenSharing);
  const activeLayout = layoutMode ?? (hasScreenShare ? "presenter" : "grid");

  const layoutClass = count <= 1 ? "grid-layout-1" : count === 2 ? "grid-layout-2" : count <= 4 ? "grid-layout-4" : "grid-layout-multi";

  const presenter = participants.find((p) => p.isScreenSharing) ?? participants[0];
  const otherParticipants = participants.filter((p) => p !== presenter);

  return (
    <div className={`video-grid-container ${isFullscreen ? "grid-fullscreen" : ""} layout-${activeLayout}`}>
      {/* Floating Reactions Overlay */}
      {floatingReactions && floatingReactions.length > 0 && (
        <div className="floating-reactions-container" aria-hidden="true">
          {floatingReactions.map((r) => (
            <div
              key={r.id}
              className="floating-reaction-item"
              style={{ left: `${r.xPercent ?? 50}%` }}
            >
              <span className="reaction-emoji">{r.emoji}</span>
              {r.senderName && <span className="reaction-sender">{r.senderName}</span>}
            </div>
          ))}
        </div>
      )}

      {/* Grid Toolbar */}
      <div className="grid-toolbar">
        {onToggleLayoutMode && (
          <button
            type="button"
            className="layout-toggle-btn"
            onClick={onToggleLayoutMode}
            title={activeLayout === "presenter" ? "Switch to grid layout" : "Switch to presenter layout"}
          >
            {activeLayout === "presenter" ? "🔲 Grid layout" : "🖼️ Presenter layout"}
          </button>
        )}
        {onToggleFullscreen && (
          <button
            type="button"
            className="fullscreen-toggle-btn"
            onClick={onToggleFullscreen}
            title={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          >
            {isFullscreen ? "⛶ Exit fullscreen" : "⛶ Fullscreen"}
          </button>
        )}
      </div>

      {/* Presenter Stage Layout */}
      {activeLayout === "presenter" && presenter ? (
        <div className="presenter-container">
          <div className="presenter-stage">
            <ParticipantTile participant={presenter} isPresenterStage />
          </div>
          {otherParticipants.length > 0 && (
            <div className="presenter-filmstrip">
              {otherParticipants.map((p) => (
                <div key={p.userId} className="filmstrip-tile-wrapper">
                  <ParticipantTile participant={p} />
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* Standard Grid Layout */
        <div className={`video-grid ${layoutClass}`}>
          {participants.map((p) => (
            <ParticipantTile key={p.userId} participant={p} />
          ))}
        </div>
      )}
    </div>
  );
}
