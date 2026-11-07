import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { formatMediaDuration } from "./mediaDuration";
import {
  getPlaybackResolutionLabel,
  getPlaybackSpeedAfterShortcut,
  getSeekPreviewTime,
  playbackSpeeds,
  shouldSeekToSavedPosition,
} from "./playbackControls";

const formatTime = (seconds: number) => formatMediaDuration(seconds) ?? "--:--";
const speeds = playbackSpeeds;

export default function VideoPlayer({
  src, title, captionUrl, captionLanguage = "en", startAt = 0, onProgress, onDurationChange, onEnded, onNext,
}: { src: string; title: string; captionUrl?: string | null; captionLanguage?: string | null; startAt?: number; onProgress: (seconds: number) => void; onDurationChange: (seconds: number) => void; onEnded: (durationSeconds: number) => void; onNext?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const previewVideo = useRef<HTMLVideoElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState<number>(1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isLive, setIsLive] = useState(false);
  const [buffered, setBuffered] = useState(0);
  const [resolution, setResolution] = useState("unavailable");
  const [previewSupported, setPreviewSupported] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [preview, setPreview] = useState<{ time: number; leftPercent: number } | null>(null);
  const [theater, setTheater] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [hasCaptions, setHasCaptions] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [playbackError, setPlaybackError] = useState("");
  const hideTimer = useRef<number | null>(null);
  const seekSaveTimer = useRef<number | null>(null);
  const lastReportedTime = useRef<number | null>(null);
  const lastPeriodicTime = useRef(0);
  const hasStarted = useRef(false);
  const ended = useRef(false);
  const onProgressRef = useRef(onProgress);
  const onDurationChangeRef = useRef(onDurationChange);
  const onNextRef = useRef(onNext);
  const onEndedRef = useRef(onEnded);
  onProgressRef.current = onProgress;
  onDurationChangeRef.current = onDurationChange;
  onNextRef.current = onNext;
  onEndedRef.current = onEnded;

  const submitProgress = useCallback((position: number, force = false) => {
    if (!Number.isFinite(position) || position < 0) return;
    const last = lastReportedTime.current;
    if (last !== null && Math.abs(position - last) < 1 && !force) return;
    lastReportedTime.current = position;
    onProgressRef.current(position);
  }, []);

  const show = useCallback(() => {
    setShowControls(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (!video.current?.paused && !shell.current?.querySelector(".vidora-player-controls :focus")) setShowControls(false);
    }, 3000);
  }, []);

  useEffect(() => () => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    if (seekSaveTimer.current !== null) window.clearTimeout(seekSaveTimer.current);
    const element = video.current;
    if (element && hasStarted.current && !ended.current && lastReportedTime.current !== null &&
      Math.abs(element.currentTime - lastReportedTime.current) >= 1) {
      submitProgress(element.currentTime);
    }
  }, [submitProgress]);

  useEffect(() => {
    setPreview(null);
    setPreviewReady(false);
    setPreviewSupported(false);
  }, [src]);

  const updatePreview = (event: PointerEvent<HTMLDivElement>) => {
    const element = previewVideo.current;
    const rect = event.currentTarget.getBoundingClientRect();
    const previewTime = getSeekPreviewTime(event.clientX, rect.left, rect.width, duration);
    if (previewTime === null || !previewSupported || !element || element.seekable.length === 0) {
      setPreview(null);
      return;
    }
    const safeTime = Math.min(previewTime, Math.max(0, duration - 0.1));
    if (Math.abs(element.currentTime - safeTime) >= 1) {
      setPreviewReady(false);
      try { element.currentTime = safeTime; }
      catch { setPreviewSupported(false); setPreview(null); return; }
    }
    setPreview({ time: safeTime, leftPercent: Math.max(10, Math.min(90, ((event.clientX - rect.left) / rect.width) * 100)) });
  };

  const refreshPreviewAvailability = (element: HTMLVideoElement) => {
    setPreviewSupported(Number.isFinite(element.duration) && element.duration > 0 && element.seekable.length > 0);
  };

  useEffect(() => {
    if (!video.current) return;
    video.current.volume = volume;
    video.current.muted = muted;
  }, [muted, volume]);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (element.readyState >= 1) {
      const dur = element.duration;
      const finiteDuration = Number.isFinite(dur) && dur > 0 ? dur : null;
      if (finiteDuration !== null && shouldSeekToSavedPosition(startAt, finiteDuration)) {
        if (Math.abs(element.currentTime - startAt) >= 1) {
          try {
            element.currentTime = startAt;
            setTime(startAt);
            lastPeriodicTime.current = startAt;
            lastReportedTime.current = startAt;
          } catch {
            // Browser prevented seeking before user interaction or media ready
          }
        }
      }
    }
  }, [src, startAt]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) { setCountdown(null); onNextRef.current?.(); return; }
    const timer = window.setTimeout(() => setCountdown((current) => current === null ? null : current - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  const togglePlay = useCallback(async () => {
    const element = video.current;
    if (!element) return;
    if (element.paused) {
      try { await element.play(); setPlaybackError(""); }
      catch { setPlaybackError("Playback could not start. Check the video source and browser media permissions."); setShowControls(true); }
    } else element.pause();
  }, []);

  const seek = useCallback((by: number) => {
    const element = video.current;
    if (!element) return;
    if (duration > 0) {
      element.currentTime = Math.max(0, Math.min(duration, element.currentTime + by));
      return;
    }
    const seekable = element.seekable;
    if (seekable.length) {
      element.currentTime = Math.max(seekable.start(0), Math.min(seekable.end(seekable.length - 1), element.currentTime + by));
    }
  }, [duration]);

  const setPlaybackSpeed = useCallback((next: number) => {
    setSpeed(next);
    if (video.current) video.current.playbackRate = next;
  }, []);

  const fullscreen = useCallback(async () => {
    if (!shell.current) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await shell.current.requestFullscreen();
      setPlaybackError("");
    } catch { setPlaybackError("Fullscreen is not available in this browser or was blocked."); }
  }, []);

  const pictureInPicture = useCallback(async () => {
    const element = video.current;
    if (!element || !document.pictureInPictureEnabled || typeof element.requestPictureInPicture !== "function") {
      setPlaybackError("Picture-in-picture is not supported for this video in your browser.");
      return;
    }
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await element.requestPictureInPicture();
      setPlaybackError("");
    } catch { setPlaybackError("Picture-in-picture could not be started in this browser."); }
  }, []);

  const toggleCaptions = useCallback(() => {
    const tracks = video.current?.textTracks;
    if (!tracks?.length) return;
    const next = !captionsOn;
    for (let index = 0; index < tracks.length; index += 1) tracks[index].mode = next ? "showing" : "disabled";
    setCaptionsOn(next);
  }, [captionsOn]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const typingTarget = ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A"].includes(tag) ||
        target?.isContentEditable || Boolean(target?.closest('[contenteditable="true"], [role="textbox"]'));
      if (!video.current || !shell.current?.contains(document.activeElement) || typingTarget ||
        event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;

      let handled = true;
      if (event.code === "Space") void togglePlay();
      else if (event.key === "ArrowLeft") seek(event.shiftKey ? -30 : -10);
      else if (event.key === "ArrowRight") seek(event.shiftKey ? 30 : 10);
      else if (event.key === "ArrowUp") setVolume((current) => Math.min(1, current + 0.05));
      else if (event.key === "ArrowDown") setVolume((current) => Math.max(0, current - 0.05));
      else if (event.key.toLowerCase() === "m") setMuted((current) => !current);
      else if (event.key.toLowerCase() === "f") void fullscreen();
      else if (event.key.toLowerCase() === "p") void pictureInPicture();
      else if (event.key.toLowerCase() === "t") setTheater((current) => !current);
      else if (event.key.toLowerCase() === "c" && hasCaptions) toggleCaptions();
      else if (event.key === "[") setPlaybackSpeed(getPlaybackSpeedAfterShortcut(speed, -1));
      else if (event.key === "]") setPlaybackSpeed(getPlaybackSpeedAfterShortcut(speed, 1));
      else if (event.key.toLowerCase() === "n" && onNextRef.current && !event.repeat) onNextRef.current();
      else handled = false;
      if (handled) {
        event.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [fullscreen, hasCaptions, pictureInPicture, seek, setPlaybackSpeed, show, speed, toggleCaptions, togglePlay]);

  return <div ref={shell} tabIndex={0} aria-label="Video player. Focus here to use keyboard shortcuts." className={`vidora-player${theater ? " theater" : ""}`} onMouseMove={show} onTouchStart={show} onBlur={show} onMouseLeave={() => { if (playing && !shell.current?.querySelector(".vidora-player-controls :focus")) setShowControls(false); }}>
    <video
      ref={video}
      src={src}
      crossOrigin="anonymous"
      playsInline
      preload="metadata"
      onLoadStart={() => setIsBuffering(true)}
      onPlay={(event) => {
        const position = event.currentTarget.currentTime;
        hasStarted.current = true;
        ended.current = false;
        lastPeriodicTime.current = position;
        submitProgress(position, true);
        setPlaying(true);
        setIsBuffering(false);
        setCountdown(null);
        show();
      }}
      onPlaying={() => setIsBuffering(false)}
      onPause={(event) => {
        setPlaying(false);
        setIsBuffering(false);
        setShowControls(true);
        if (!ended.current) submitProgress(event.currentTarget.currentTime);
      }}
      onLoadedMetadata={(event) => {
        const element = event.currentTarget;
        setPlaybackError("");
        const actualDuration = element.duration;
        const finiteDuration = Number.isFinite(actualDuration) && actualDuration > 0 ? actualDuration : null;
        setDuration(finiteDuration ?? 0);
        setIsLive(actualDuration === Number.POSITIVE_INFINITY);
        onDurationChangeRef.current(finiteDuration ?? 0);
        setResolution(getPlaybackResolutionLabel(element.videoWidth, element.videoHeight));
        setHasCaptions(element.textTracks.length > 0);
        if (finiteDuration !== null && shouldSeekToSavedPosition(startAt, finiteDuration)) {
          try {
            element.currentTime = startAt;
            setTime(startAt);
            lastPeriodicTime.current = startAt;
            lastReportedTime.current = startAt;
          } catch {
            // Browser prevented seeking before user interaction or media ready
          }
        }
      }}
      onLoadedData={() => setIsBuffering(false)}
      onCanPlay={() => setIsBuffering(false)}
      onTimeUpdate={(event) => {
        const element = event.currentTarget;
        setTime(element.currentTime);
        if (element.currentTime - lastPeriodicTime.current >= 10) {
          lastPeriodicTime.current = element.currentTime;
          submitProgress(element.currentTime);
        }
      }}
      onSeeking={() => { if (seekSaveTimer.current !== null) window.clearTimeout(seekSaveTimer.current); }}
      onSeeked={(event) => {
        const position = event.currentTarget.currentTime;
        lastPeriodicTime.current = position;
        seekSaveTimer.current = window.setTimeout(() => {
          seekSaveTimer.current = null;
          submitProgress(position);
        }, 750);
      }}
      onProgress={(event) => {
        const element = event.currentTarget;
        if (element.buffered.length) setBuffered(element.buffered.end(element.buffered.length - 1));
      }}
      onWaiting={(event) => { if (!event.currentTarget.paused) setIsBuffering(true); setShowControls(true); }}
      onStalled={(event) => { if (!event.currentTarget.paused) setIsBuffering(true); }}
      onEnded={(event) => {
        ended.current = true;
        setIsBuffering(false);
        if (seekSaveTimer.current !== null) {
          window.clearTimeout(seekSaveTimer.current);
          seekSaveTimer.current = null;
        }
        const finalPosition = duration || event.currentTarget.currentTime;
        lastReportedTime.current = finalPosition;
        lastPeriodicTime.current = finalPosition;
        onEndedRef.current(finalPosition);
        setCountdown(onNextRef.current ? 5 : null);
      }}
      onError={() => { setIsBuffering(false); setPlaybackError("This hosted video could not be loaded. Check the lesson media URL and try again."); setShowControls(true); }}
      muted={muted}
      style={{ width: "100%", maxHeight: theater ? "90vh" : "70vh", display: "block" }}
    >
      {captionUrl && <track kind="captions" src={captionUrl} srcLang={captionLanguage ?? "en"} label={captionLanguage ?? "Captions"} onLoad={() => setHasCaptions(true)} />}
    </video>
    {isBuffering && !playbackError && <div className="vidora-player-loading" role="status" aria-live="polite"><span className="vidora-player-spinner" aria-hidden="true" /><span>{isLive ? "Connecting to live video…" : "Loading video…"}</span></div>}
    {playbackError && <p role="alert" style={{ position: "absolute", top: 10, left: 10, right: 10, margin: 0, padding: "8px 10px", color: "#fff", background: "#7f1d1ddd", borderRadius: 6 }}>{playbackError}</p>}
    {countdown !== null && <div role="status" style={{ position: "absolute", top: 16, right: 16, background: "#111d", padding: 12 }}>Next lesson in {countdown}s <button onClick={() => setCountdown(null)}>Cancel</button> <button onClick={() => { setCountdown(null); onNextRef.current?.(); }}>Play next</button></div>}
    {showControls && <div className="vidora-player-controls" style={{ position: "absolute", bottom: 0, left: 0, right: 0, padding: 12, background: "linear-gradient(transparent,#000d)" }}>
      <div className="vidora-player-duration">{formatTime(time)} / {duration > 0 ? formatTime(duration) : (isLive ? "Live" : "Duration unavailable")} / {duration > 0 ? `−${formatTime(Math.max(0, duration - time))}` : "--:--"}</div>
      <div>{title} · Source resolution: {resolution} {video.current && !video.current.paused ? "· Playing" : "· Paused"}</div>
      <div className="vidora-player-timeline" style={{ position: "relative", height: 18 }} onPointerMove={updatePreview} onPointerLeave={() => { setPreview(null); setPreviewReady(false); }}>
        <video ref={previewVideo} src={src} crossOrigin="anonymous" muted playsInline preload="metadata" aria-hidden="true" tabIndex={-1}
          onLoadedMetadata={(event) => refreshPreviewAvailability(event.currentTarget)}
          onLoadedData={(event) => refreshPreviewAvailability(event.currentTarget)}
          onCanPlay={(event) => refreshPreviewAvailability(event.currentTarget)}
          onProgress={(event) => refreshPreviewAvailability(event.currentTarget)}
          onSeeked={() => setPreviewReady(true)} onError={() => { setPreviewSupported(false); setPreview(null); }}
          style={{ position: "absolute", display: preview && previewReady ? "block" : "none", left: `${preview?.leftPercent ?? 50}%`, bottom: 18, transform: "translateX(-50%)", width: 160, aspectRatio: "16 / 9", objectFit: "contain", background: "#000", pointerEvents: "none", zIndex: 5 }} />
        {preview && previewReady && <span aria-label={`Preview at ${formatTime(preview.time)}`} style={{ position: "absolute", left: `${preview.leftPercent}%`, bottom: 18, transform: "translateX(-50%)", zIndex: 6, color: "white", background: "#111d", padding: "2px 5px", fontSize: 11, pointerEvents: "none" }}>{formatTime(preview.time)}</span>}
        <div className="vidora-player-timeline-track" /><div className="vidora-player-timeline-buffered" style={{ width: `${duration ? buffered / duration * 100 : 0}%` }} /><div className="vidora-player-timeline-played" style={{ width: `${duration ? time / duration * 100 : 0}%` }} /><input aria-label="Seek video" type="range" min={0} max={duration} step={0.1} value={Math.min(time, duration)} disabled={duration <= 0} onChange={(event) => { if (video.current) video.current.currentTime = Number(event.target.value); }} />
      </div>
      <div className="vidora-player-actions" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <button type="button" aria-label={playing ? "Pause video" : "Play video"} onClick={() => void togglePlay()}>{playing ? "Pause" : "Play"}</button><button type="button" aria-label="Back 10 seconds" onClick={() => seek(-10)}>−10s</button><button type="button" aria-label="Forward 10 seconds" onClick={() => seek(10)}>+10s</button>
        <button type="button" onClick={() => setMuted((current) => !current)}>{muted ? "Unmute" : "Mute"}</button>
        <input aria-label="Volume" type="range" min={0} max={1} step={0.01} value={muted ? 0 : volume} onChange={(event) => { setVolume(Number(event.target.value)); setMuted(false); }} />
        <select aria-label="Playback speed" value={speed} onChange={(event) => setPlaybackSpeed(Number(event.target.value))}>{speeds.map((item) => <option key={item} value={item}>{item}×</option>)}</select>
        {hasCaptions && <button type="button" onClick={toggleCaptions}>{captionsOn ? "Captions off" : "Captions on"}</button>}
        <button type="button" onClick={() => setTheater((current) => !current)}>{theater ? "Exit theater" : "Theater"}</button><button type="button" onClick={() => void pictureInPicture()}>PiP</button><button type="button" onClick={() => void fullscreen()}>Fullscreen</button>
      </div>
      <details className="vidora-player-shortcuts"><summary>Keyboard shortcuts</summary><p>Space play/pause · ←/→ seek 10s · Shift+←/→ seek 30s · ↑/↓ volume · M mute · [/] speed · F fullscreen · P picture-in-picture · T theater · C captions · N next lesson</p></details>
    </div>}
  </div>;
}
