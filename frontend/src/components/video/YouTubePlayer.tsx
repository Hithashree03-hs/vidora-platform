import { useEffect, useRef, useState } from "react";
import { createYouTubeEmbedUrl, createYouTubePlayerConfig } from "./youtube";
import { vidoraPlaybackCoordinator } from "./playbackCoordinator";

type PlayerEvent<T = unknown> = { target: YouTubeApiPlayer; data: T };
type YouTubeApiPlayer = {
  destroy: () => void;
  pauseVideo: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
};
type YouTubeApi = {
  PlayerState: { ENDED: number; PAUSED: number; PLAYING: number };
  Player: new (element: HTMLElement, options: ReturnType<typeof createYouTubePlayerConfig> & {
    events: {
      onReady: (event: PlayerEvent) => void;
      onStateChange: (event: PlayerEvent<number>) => void;
      onError: (event: PlayerEvent<number>) => void;
    };
  }) => YouTubeApiPlayer;
};

declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let youtubeApiPromise: Promise<YouTubeApi> | null = null;

function loadYouTubeApi(): Promise<YouTubeApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeApiPromise) return youtubeApiPromise;

  youtubeApiPromise = new Promise<YouTubeApi>((resolve, reject) => {
    const scriptUrl = "https://www.youtube.com/iframe_api";
    let timeout: number;
    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      window.clearTimeout(timeout);
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error("YouTube player API did not initialize."));
    };

    timeout = window.setTimeout(() => reject(new Error("YouTube player API could not be loaded.")), 15_000);
    const script = document.querySelector<HTMLScriptElement>(`script[src="${scriptUrl}"]`);
    if (!script) {
      const newScript = document.createElement("script");
      newScript.src = scriptUrl;
      newScript.async = true;
      newScript.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("YouTube player API could not be loaded."));
      };
      document.head.appendChild(newScript);
    }
  }).catch((error: unknown) => {
    youtubeApiPromise = null;
    throw error;
  });

  return youtubeApiPromise;
}

export default function YouTubePlayer({
  videoId,
  title,
  startAt = 0,
  onProgress,
  onDurationChange,
  onEnded,
  onNext,
  playbackBlockedMessage,
}: {
  videoId: string;
  title: string;
  startAt?: number;
  onProgress: (seconds: number) => void;
  onDurationChange: (seconds: number) => void;
  onEnded: (durationSeconds: number) => void;
  onNext?: () => void;
  playbackBlockedMessage?: string;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const player = useRef<YouTubeApiPlayer | null>(null);
  const playbackRegistrationRef = useRef<ReturnType<typeof vidoraPlaybackCoordinator.register> | null>(null);
  const pollTimer = useRef<number | null>(null);
  const lastSaved = useRef<number | null>(null);
  const initialStartAt = useRef(startAt);
  const hasPlayed = useRef(false);
  const onProgressRef = useRef(onProgress);
  const onDurationChangeRef = useRef(onDurationChange);
  const onEndedRef = useRef(onEnded);
  const onNextRef = useRef(onNext);
  const [error, setError] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const blockedMessageRef = useRef(playbackBlockedMessage);
  blockedMessageRef.current = playbackBlockedMessage;

  onProgressRef.current = onProgress;
  onDurationChangeRef.current = onDurationChange;
  onEndedRef.current = onEnded;
  onNextRef.current = onNext;

  useEffect(() => {
    const registration = vidoraPlaybackCoordinator.register(() => player.current?.pauseVideo());
    playbackRegistrationRef.current = registration;
    return () => {
      playbackRegistrationRef.current = null;
      registration.unregister();
    };
  }, []);

  useEffect(() => {
    if (!playbackBlockedMessage) return;
    player.current?.pauseVideo();
    setCountdown(null);
  }, [playbackBlockedMessage]);

  const saveProgress = (seconds: number, force = false) => {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    if (lastSaved.current !== null && Math.abs(seconds - lastSaved.current) < 1 && !force) return;
    lastSaved.current = seconds;
    onProgressRef.current(seconds);
  };

  useEffect(() => {
    let cancelled = false;
    const clearPoll = () => {
      if (pollTimer.current !== null) window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    };

    if (!iframe.current) return;
    void loadYouTubeApi()
      .then((api) => {
        if (cancelled || !iframe.current) return;
        player.current = new api.Player(iframe.current, {
          ...createYouTubePlayerConfig(videoId, window.location.origin),
          events: {
            onReady: (event) => {
              const duration = event.target.getDuration();
              if (duration > 0) onDurationChangeRef.current(duration);
              if (initialStartAt.current > 0) event.target.seekTo(initialStartAt.current, true);
            },
            onStateChange: (event) => {
              if (event.data === api.PlayerState.PLAYING) {
                if (blockedMessageRef.current) {
                  event.target.pauseVideo();
                  return;
                }
                playbackRegistrationRef.current?.claimPlayback();
                hasPlayed.current = true;
                saveProgress(event.target.getCurrentTime(), true);
                setCountdown(null);
                if (pollTimer.current === null) {
                  pollTimer.current = window.setInterval(() => {
                    const current = player.current;
                    if (!current || current.getPlayerState() !== api.PlayerState.PLAYING) return;
                    const seconds = current.getCurrentTime();
                    const duration = current.getDuration();
                    if (duration > 0) onDurationChangeRef.current(duration);
                    if (lastSaved.current !== null && seconds - lastSaved.current >= 10) {
                      saveProgress(seconds);
                    }
                  }, 5_000);
                }
              } else if (event.data === api.PlayerState.ENDED) {
                clearPoll();
                const duration = event.target.getDuration();
                const current = duration || event.target.getCurrentTime();
                lastSaved.current = current;
                onEndedRef.current(current);
                setCountdown(onNextRef.current ? 5 : null);
              } else if (event.data === api.PlayerState.PAUSED) {
                clearPoll();
                if (hasPlayed.current) saveProgress(event.target.getCurrentTime());
              } else {
                clearPoll();
              }
            },
            onError: () => {
              clearPoll();
              setError(true);
            },
          },
        });
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });

    return () => {
      cancelled = true;
      clearPoll();
      if (hasPlayed.current && player.current) saveProgress(player.current.getCurrentTime());
      player.current?.destroy();
      player.current = null;
    };
  }, [videoId]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      onNextRef.current?.();
      return;
    }
    const timer = window.setTimeout(() => setCountdown((current) => current === null ? null : current - 1), 1_000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  if (error) {
    return (
      <div className="panel" role="alert">
        <p>This YouTube video is unavailable or embedding is disabled.</p>
        <a href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Try opening it on YouTube</a>
      </div>
    );
  }

  return (
    <div className="vidora-player" style={{ position: "relative", background: "#000", width: "100%", aspectRatio: "16 / 9" }}>
      <iframe
        ref={iframe}
        title={`${title} — YouTube video`}
        src={createYouTubeEmbedUrl(videoId, window.location.origin)}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
        style={{ width: "100%", height: "100%", border: 0 }}
      />
      {playbackBlockedMessage && <div className="vidora-player-recovery-overlay" role="alert" aria-live="assertive">
        <p className="vidora-player-recovery-msg">{playbackBlockedMessage}</p>
        <small>Your allowance refreshes at midnight IST.</small>
      </div>}
      {countdown !== null && <div className="vidora-player-countdown" role="status" style={{ position: "absolute", top: 16, right: 16, background: "#111d", color: "white", padding: 12 }}>Next lesson in {countdown}s <button onClick={() => setCountdown(null)}>Cancel</button> <button onClick={() => { setCountdown(null); onNextRef.current?.(); }}>Play next</button></div>}
    </div>
  );
}
