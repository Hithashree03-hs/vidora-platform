import { useEffect, useRef, useState } from "react";
import { getParticipantInitials } from "./callDeviceSelection";
import { attachVideoStream } from "./callMedia";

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

  useEffect(() => {
    let active = true;
    const element = videoRef.current;
    if (!element) return;
    const controller = new AbortController();
    let noTrackTimer: ReturnType<typeof setTimeout> | null = null;
    previewControllerRef.current?.abort();
    previewControllerRef.current = controller;
    const videoTracks = stream?.getVideoTracks() ?? [];
    const reportVideoState = (state: ParticipantVideoState) => {
      if (!active) return;
      setVideoState(state);
      if (reportedVideoStateRef.current !== state) {
        reportedVideoStateRef.current = state;
        onVideoStateChange?.(state);
      }
    };
    const markWaiting = () => reportVideoState("waiting");
    const markUnavailable = () => reportVideoState("unavailable");
    const markPlaying = () => {
      if (active && element.readyState >= 2 && element.videoWidth > 0 && element.videoHeight > 0) {
        reportVideoState("rendering");
      }
    };
    const onTrackUnmute = () => {
      if (stream && !isCameraOff) {
        void attachVideoStream(element, stream, { signal: controller.signal }).then((started) => {
          reportVideoState(started ? "rendering" : "unavailable");
        });
      }
    };
    const onStreamTrackChange = () => {
      if (stream && !isCameraOff) {
        reportVideoState("waiting");
        void attachVideoStream(element, stream, { signal: controller.signal }).then((started) => {
          reportVideoState(started ? "rendering" : "unavailable");
        });
      }
    };

    if (stream && !isCameraOff) {
      reportVideoState("waiting");
      void attachVideoStream(element, stream, { signal: controller.signal }).then((started) => {
        reportVideoState(started ? "rendering" : "unavailable");
      });
      element.addEventListener("waiting", markWaiting);
      element.addEventListener("stalled", markWaiting);
      element.addEventListener("playing", markPlaying);
      element.addEventListener("loadeddata", markPlaying);
      stream.addEventListener("addtrack", onStreamTrackChange);
      stream.addEventListener("removetrack", onStreamTrackChange);
      videoTracks.forEach((track) => {
        track.addEventListener("mute", markWaiting);
        track.addEventListener("unmute", onTrackUnmute);
        track.addEventListener("ended", markUnavailable);
      });
    } else {
      element.srcObject = null;
      reportVideoState(isCameraOff ? "inactive" : "waiting");
      if (!isCameraOff) noTrackTimer = setTimeout(() => reportVideoState("unavailable"), 5_000);
    }

    return () => {
      active = false;
      if (noTrackTimer !== null) clearTimeout(noTrackTimer);
      controller.abort();
      previewControllerRef.current?.abort();
      previewControllerRef.current = null;
      element.removeEventListener("waiting", markWaiting);
      element.removeEventListener("stalled", markWaiting);
      element.removeEventListener("playing", markPlaying);
      element.removeEventListener("loadeddata", markPlaying);
      stream?.removeEventListener("addtrack", onStreamTrackChange);
      stream?.removeEventListener("removetrack", onStreamTrackChange);
      videoTracks.forEach((track) => {
        track.removeEventListener("mute", markWaiting);
        track.removeEventListener("unmute", onTrackUnmute);
        track.removeEventListener("ended", markUnavailable);
      });
      if (element?.srcObject === stream) {
        element.srcObject = null;
      }
    };
  }, [stream, isCameraOff, onVideoStateChange]);

  const initials = getParticipantInitials(name);

  return (
    <article
      className={`participant-tile ${isSpeaking ? "tile-speaking" : ""} ${isCameraOff ? "tile-camera-off" : ""} ${isPresenterStage ? "presenter-stage-tile" : ""}`}
      data-user-id={userId}
      aria-label={`${name} ${isLocal ? "(You)" : ""}`}
    >
      {/* Video element when camera is on */}
      {!isCameraOff && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isLocal}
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
            <span className={`badge badge-conn ${connectionState === "reconnecting" ? "badge-reconnecting" : "badge-poor"}`}>
              {connectionState === "reconnecting" ? "🔄 Reconnecting" : "⚠️ " + connectionState}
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
          <span>{videoState === "unavailable" ? "Video isn’t arriving." : "Connecting video…"}</span>
          {videoState === "unavailable" && stream && (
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
                void attachVideoStream(element, stream, { signal: controller.signal }).then((started) => {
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
