import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent, TouchEvent } from "react";
import { formatMediaDuration, getMediaProgressPercent, readMediaDuration, resolveLessonMediaDuration, watchMediaDurationChanges } from "./mediaDuration";
import {
  getPlaybackResolutionLabel,
  getPlaybackSpeedAfterShortcut,
  getSeekPreviewTime,
  playbackSpeeds,
  shouldSeekToSavedPosition,
  getPlaybackStateLabel,
  getStoredAudioPreferences,
  storeAudioPreferences,
  type AudioPreferences,
  type NetworkPlaybackStatus,
  getRetryDelayMs,
  isRecoverablePlaybackError,
  getRecoveryStreamUrl,
  getPlaybackStatusDisplay,
  MAX_RETRY_ATTEMPTS,
  type VideoQualityOption,
  filterAvailableQualities,
  resolveEffectiveQuality,
  getDisplayQualityLabel,
  shouldDowngradeQualityOnStall,
  quantizePreviewTime,
  getSeekOffset,
  seekVideoElement,
  SEEK_BACKWARD_SECONDS,
  SEEK_FORWARD_SECONDS,
} from "./playbackControls";
import {
  exitCrossBrowserFullscreen,
  exitCrossBrowserPictureInPicture,
  getPictureInPictureCapabilities,
  isCurrentlyFullscreen,
  isCurrentlyPictureInPicture,
  requestCrossBrowserFullscreen,
  requestCrossBrowserPictureInPicture,
  resolveTouchTapAction,
} from "./crossBrowserMedia";
import { handlePlayerSeekKeydown, registerPlayerKeyboardListener } from "./playerKeyboard";
import { vidoraPlaybackCoordinator } from "./playbackCoordinator";
import { normalizeSubtitleTracks, syncSubtitleTextTrackModes, type SubtitleTrackOption } from "./subtitleTracks";
import {
  hasMediaSourceChanged,
  getRecoveryPosition,
  getNextRecoveryAttempt,
  isPlaybackWaitingForData,
  shouldTreatMediaEventAsBuffering,
} from "./mediaReadiness";

const formatTime = (seconds: number) => formatMediaDuration(seconds) ?? "--:--";
const speeds = playbackSpeeds;

export interface VideoPlayerProps {
  src: string;
  title: string;
  captionUrl?: string | null;
  captionLanguage?: string | null;
  subtitles?: SubtitleTrackOption[];
  startAt?: number;
  expectedDurationSeconds?: number | null;
  completed?: boolean;
  playbackBlockedMessage?: string;
  qualities?: VideoQualityOption[];
  defaultQuality?: string;
  previewThumbnailUrlTemplate?: string | null;
  hasStaticThumbnails?: boolean;
  onQualityChange?: (qualityId: string) => void;
  onProgress: (seconds: number, mediaDurationSeconds: number) => void;
  onDurationChange: (seconds: number) => void;
  onEnded: (durationSeconds: number, mediaDurationSeconds: number) => void;
  onPrevious?: () => void;
  hasPrevious?: boolean;
  onNext?: () => void;
  hasNext?: boolean;
}

export default function VideoPlayer({
  src,
  title,
  captionUrl,
  captionLanguage,
  subtitles,
  startAt = 0,
  expectedDurationSeconds,
  completed = false,
  playbackBlockedMessage,
  qualities,
  defaultQuality,
  previewThumbnailUrlTemplate,
  hasStaticThumbnails = false,
  onQualityChange,
  onProgress,
  onDurationChange,
  onEnded,
  onPrevious,
  hasPrevious,
  onNext,
  hasNext,
}: VideoPlayerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const playbackRegistrationRef = useRef<ReturnType<typeof vidoraPlaybackCoordinator.register> | null>(null);
  const previousSourceRef = useRef(src);
  const startAtRef = useRef(startAt);
  startAtRef.current = startAt;
  const availableSubtitleTracks = useMemo(
    () => normalizeSubtitleTracks(subtitles, { url: captionUrl, language: captionLanguage }),
    [captionLanguage, captionUrl, subtitles],
  );
  const lastSelectedSubtitleLanguageRef = useRef<string | null>(null);

  const initialAudioRef = useRef<AudioPreferences | null>(null);
  if (!initialAudioRef.current) {
    initialAudioRef.current = getStoredAudioPreferences();
  }

  const availableQualities = useMemo(() => {
    const filtered = filterAvailableQualities(qualities);
    if (filtered.length > 0) return filtered;
    return [{ id: "1080p", label: "1080p", resolution: "1920x1080", src }];
  }, [qualities, src]);

  const [selectedQuality, setSelectedQuality] = useState<string>(() => {
    if (defaultQuality && availableQualities.some((q) => q.id === defaultQuality)) {
      return defaultQuality;
    }
    const hasAuto = availableQualities.some((q) => q.id === "auto");
    return hasAuto ? "auto" : availableQualities[0]?.id || "1080p";
  });

  const [autoResolvedQualityId, setAutoResolvedQualityId] = useState<string | null>(null);

  const effectiveQualityOption = useMemo(() => {
    if (selectedQuality === "auto" && autoResolvedQualityId) {
      const override = availableQualities.find((q) => q.id === autoResolvedQualityId);
      if (override) return override;
    }
    return resolveEffectiveQuality(selectedQuality, availableQualities, false);
  }, [selectedQuality, autoResolvedQualityId, availableQualities]);

  const [activeSrc, setActiveSrc] = useState(() => {
    return effectiveQualityOption ? effectiveQualityOption.src : src;
  });
  const activeSrcRef = useRef(activeSrc);
  activeSrcRef.current = activeSrc;

  const [qualityFallbackNotice, setQualityFallbackNotice] = useState<string | null>(null);
  const [playerNotice, setPlayerNotice] = useState<string | null>(null);
  const playerNoticeTimerRef = useRef<number | null>(null);

  const showPlayerNotice = useCallback((message: string) => {
    setPlayerNotice(message);
    if (playerNoticeTimerRef.current !== null) {
      window.clearTimeout(playerNoticeTimerRef.current);
    }
    playerNoticeTimerRef.current = window.setTimeout(() => {
      setPlayerNotice(null);
      playerNoticeTimerRef.current = null;
    }, 4500);
  }, []);

  const [hoverPreview, setHoverPreview] = useState<{
    time: number;
    leftPercent: number;
    thumbnailUrl: string | null;
  } | null>(null);

  const thumbnailCacheRef = useRef<Map<number, string>>(new Map());
  const thumbnailAbortRef = useRef<AbortController | null>(null);
  const thumbnailTimerRef = useRef<number | null>(null);

  const isQualitySwitchingRef = useRef<boolean>(false);
  const qualitySwitchRestoreTimeRef = useRef<number>(0);
  const qualitySwitchWasPlayingRef = useRef<boolean>(false);
  const qualityRestorePendingSeekRef = useRef<boolean>(false);
  const qualityRestoreTimerRef = useRef<number | null>(null);
  const previousWorkingQualityRef = useRef<string>(selectedQuality);
  const stallCountRef = useRef<number>(0);

  const [playing, setPlaying] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [muted, setMuted] = useState(initialAudioRef.current.muted);
  const [volume, setVolume] = useState(initialAudioRef.current.volume);
  const [speed, setSpeed] = useState<number>(1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const durationRef = useRef(0);
  const mediaMetadataLoadedRef = useRef(false);
  const expectedDurationRef = useRef(expectedDurationSeconds);
  expectedDurationRef.current = expectedDurationSeconds;
  const [isLive, setIsLive] = useState(false);
  const isLiveRef = useRef(false);
  const [buffered, setBuffered] = useState(0);
  const [resolution, setResolution] = useState("unavailable");
  const [theater, setTheater] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [selectedSubtitleLanguage, setSelectedSubtitleLanguage] = useState<string | null>(null);
  const selectedSubtitleLanguageRef = useRef<string | null>(null);
  selectedSubtitleLanguageRef.current = selectedSubtitleLanguage;
  const failedSubtitleNoticesRef = useRef<Map<string, string>>(new Map());
  const [subtitleMenuOpen, setSubtitleMenuOpen] = useState(false);
  const subtitleMenuOpenRef = useRef(false);
  subtitleMenuOpenRef.current = subtitleMenuOpen;
  const [subtitleErrorMessage, setSubtitleErrorMessage] = useState<string | null>(null);
  const [isBuffering, setIsBuffering] = useState(true);
  const [playbackError, setPlaybackError] = useState("");
  const playbackBlockedMessageRef = useRef(playbackBlockedMessage);
  playbackBlockedMessageRef.current = playbackBlockedMessage;
  const [pipSupported, setPipSupported] = useState(() => (
    typeof document !== "undefined" && Boolean(document.pictureInPictureEnabled)
  ));

  useEffect(() => {
    if (!playbackBlockedMessage) return;
    video.current?.pause();
    setPlaying(false);
    setIsBuffering(false);
    setPlaybackError("");
    setCountdown(null);
    setSubtitleMenuOpen(false);
  }, [playbackBlockedMessage]);

  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== "undefined" ? navigator.onLine : true));
  const [networkStatus, setNetworkStatus] = useState<NetworkPlaybackStatus>("connecting");
  const [retryAttempt, setRetryAttempt] = useState<number>(0);
  const [isRetrying, setIsRetrying] = useState<boolean>(false);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPiP, setIsPiP] = useState(false);
  const [seekFeedback, setSeekFeedback] = useState<{ direction: "forward" | "backward"; text: string; key: number } | null>(null);

  const hideTimer = useRef<number | null>(null);
  const seekSaveTimer = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const isDataStarvedRef = useRef<boolean>(false);
  const seekFeedbackTimerRef = useRef<number | null>(null);
  const keyboardHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const singleTapTimerRef = useRef<number | null>(null);
  const lastTouchCoord = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastTouchEndTimeRef = useRef(0);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const isInteractingWithControlsRef = useRef<boolean>(false);

  const retryCountRef = useRef<number>(0);
  const isRetryingRef = useRef<boolean>(false);
  const wasPlayingRef = useRef<boolean>(false);
  const savedPositionRef = useRef<number>(startAt || 0);
  const isRecoveringRef = useRef<boolean>(false);
  const lastReportedTime = useRef<number | null>(null);
  const lastPeriodicTime = useRef(0);
  const hasStarted = useRef(false);
  const ended = useRef(false);

  useEffect(() => {
    const registration = vidoraPlaybackCoordinator.register(() => video.current?.pause());
    playbackRegistrationRef.current = registration;
    return () => {
      playbackRegistrationRef.current = null;
      registration.unregister();
    };
  }, []);

  const isPreviousDisabled = !onPrevious || (hasPrevious !== undefined && !hasPrevious);
  const isNextDisabled = !onNext || (hasNext !== undefined && !hasNext);

  const onProgressRef = useRef(onProgress);
  const onDurationChangeRef = useRef(onDurationChange);
  const onPreviousRef = useRef(onPrevious);
  const onNextRef = useRef(onNext);
  const onEndedRef = useRef(onEnded);
  const isPreviousDisabledRef = useRef(isPreviousDisabled);
  const isNextDisabledRef = useRef(isNextDisabled);

  onProgressRef.current = onProgress;
  onDurationChangeRef.current = onDurationChange;
  onPreviousRef.current = onPrevious;
  onNextRef.current = onNext;
  onEndedRef.current = onEnded;
  isPreviousDisabledRef.current = isPreviousDisabled;
  isNextDisabledRef.current = isNextDisabled;

  const applyMediaDuration = useCallback((snapshot: ReturnType<typeof readMediaDuration>) => {
    const durationChanged = durationRef.current !== snapshot.durationSeconds;
    durationRef.current = snapshot.durationSeconds;
    if (durationChanged) {
      setDuration(snapshot.durationSeconds);
      onDurationChangeRef.current(snapshot.durationSeconds);
    }
    if (isLiveRef.current !== snapshot.isLive) {
      isLiveRef.current = snapshot.isLive;
      setIsLive(snapshot.isLive);
    }
  }, []);

  const syncMediaDuration = useCallback((element: Pick<HTMLMediaElement, "duration">) => {
    applyMediaDuration(resolveLessonMediaDuration(
      element.duration,
      expectedDurationRef.current,
      mediaMetadataLoadedRef.current,
    ));
  }, [applyMediaDuration]);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    return watchMediaDurationChanges(element, applyMediaDuration);
  }, [applyMediaDuration]);

  const submitProgress = useCallback((position: number, force = false) => {
    if (!Number.isFinite(position) || position < 0) return;
    const last = lastReportedTime.current;
    if (last !== null && Math.abs(position - last) < 1 && !force) return;
    lastReportedTime.current = position;
    const mediaDuration = video.current
      ? resolveLessonMediaDuration(
          video.current.duration,
          expectedDurationRef.current,
          mediaMetadataLoadedRef.current,
        ).durationSeconds
      : durationRef.current;
    onProgressRef.current(position, mediaDuration);
  }, []);

  const show = useCallback(() => {
    setShowControls(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      const isFocused = Boolean(shell.current?.querySelector(".vidora-player-controls :focus"));
      const isInteracting = isInteractingWithControlsRef.current;
      if (!video.current?.paused && !isFocused && !isInteracting && !subtitleMenuOpenRef.current) {
        setShowControls(false);
      }
    }, 3000);
  }, []);

  const clearStallTimer = useCallback(() => {
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    isDataStarvedRef.current = false;
  }, []);

  const executeRecovery = useCallback(async (isManual = false) => {
    if (isRetryingRef.current) return;
    const attempt = getNextRecoveryAttempt(retryCountRef.current, isManual);
    if (!isManual && attempt > MAX_RETRY_ATTEMPTS) {
      setNetworkStatus("playback-failed");
      setPlaybackError("Playback failed after multiple retry attempts. Please check your connection and click Retry Playback.");
      setIsBuffering(false);
      setPlaying(false);
      return;
    }
    clearStallTimer();
    isRetryingRef.current = true;
    setIsRetrying(true);
    setNetworkStatus("retrying");

    const element = video.current;
    if (element) {
      savedPositionRef.current = getRecoveryPosition(element.currentTime, savedPositionRef.current);
      if (isManual) {
        wasPlayingRef.current = true;
      }
    }
    isRecoveringRef.current = true;

    retryCountRef.current = attempt;
    setRetryAttempt(attempt);

    const recoveryUrl = getRecoveryStreamUrl(activeSrcRef.current, attempt);

    if (element) {
      try {
        element.pause();
      } catch (err) {
        console.error("Video stream recovery load error:", err);
      }
    }
    // Updating React's src prop is the single source reload. Setting element.src
    // and calling load() here as well can restart the same media request twice.
    setActiveSrc(recoveryUrl);
  }, []);

  const triggerInterruptionRecovery = useCallback((errorMessage?: string, permanent = false) => {
    if (isRetryingRef.current || retryTimerRef.current !== null) return;
    clearStallTimer();

    if (video.current) {
      if (!video.current.paused) {
        wasPlayingRef.current = true;
      }
      savedPositionRef.current = getRecoveryPosition(video.current.currentTime, savedPositionRef.current);
    }

    const currentOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
    if (!currentOnline) {
      setNetworkStatus("connection-lost");
      setPlaybackError("Connection lost. Waiting for internet connection to restore…");
      return;
    }

    const recoverable = !permanent && isRecoverablePlaybackError(errorMessage, currentOnline);
    if (!recoverable) {
      setNetworkStatus("playback-failed");
      setPlaybackError(errorMessage || "Playback failed. Stream is unavailable or access was denied.");
      setIsBuffering(false);
      setPlaying(false);
      setIsRetrying(false);
      isRetryingRef.current = false;
      return;
    }

    const currentAttempt = retryCountRef.current;
    if (currentAttempt >= MAX_RETRY_ATTEMPTS) {
      setNetworkStatus("playback-failed");
      setPlaybackError(errorMessage || "Playback failed after multiple retry attempts. Please check your network and click Retry Playback.");
      setIsBuffering(false);
      setPlaying(false);
      setIsRetrying(false);
      isRetryingRef.current = false;
      return;
    }

    const nextAttempt = getNextRecoveryAttempt(currentAttempt);
    const delayMs = getRetryDelayMs(nextAttempt) ?? 1000;

    setNetworkStatus("retrying");
    setRetryAttempt(nextAttempt);
    setPlaybackError(`Playback interrupted. Retrying automatically in ${delayMs / 1000}s (attempt ${nextAttempt} of ${MAX_RETRY_ATTEMPTS})…`);
    setIsBuffering(true);

    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      void executeRecovery(false);
    }, delayMs);
  }, [clearStallTimer, executeRecovery]);

  const handleMediaStarvation = useCallback((
    eventType: "waiting" | "stalled",
    errorMessage: string,
  ) => {
    const element = video.current;
    if (!element || !shouldTreatMediaEventAsBuffering(eventType, element.paused, element.readyState)) return;

    setIsBuffering(true);
    setNetworkStatus("buffering");
    if (eventType === "waiting") setShowControls(true);

    if (!isDataStarvedRef.current) {
      isDataStarvedRef.current = true;
      if (selectedQuality === "auto" && !isQualitySwitchingRef.current) {
        stallCountRef.current += 1;
        const targetDowngrade = shouldDowngradeQualityOnStall(
          stallCountRef.current,
          effectiveQualityOption?.id || "1080p",
          availableQualities,
        );
        if (targetDowngrade) {
          const downgradeOption = availableQualities.find((q) => q.id === targetDowngrade);
          if (downgradeOption) {
            isQualitySwitchingRef.current = true;
            previousWorkingQualityRef.current = effectiveQualityOption?.id || selectedQuality;
            qualitySwitchRestoreTimeRef.current = element.currentTime || time;
            qualityRestorePendingSeekRef.current = qualitySwitchRestoreTimeRef.current > 0;
            qualitySwitchWasPlayingRef.current = !element.paused;
            setAutoResolvedQualityId(downgradeOption.id);
            showPlayerNotice(`Switched quality to ${downgradeOption.label} for smooth playback.`);
            clearStallTimer();
            setActiveSrc(downgradeOption.src);
            return;
          }
        }
      }
    }

    if (stallTimerRef.current === null) {
      stallTimerRef.current = window.setTimeout(() => {
        stallTimerRef.current = null;
        const current = video.current;
        if (!current || !isPlaybackWaitingForData(current.paused, current.readyState)) {
          isDataStarvedRef.current = false;
          if (current) {
            setIsBuffering(false);
            if (!current.paused) {
              setPlaying(true);
              setNetworkStatus("playing");
            }
          }
          return;
        }
        if (isRetryingRef.current && isRecoveringRef.current) {
          isRetryingRef.current = false;
          isRecoveringRef.current = false;
          setIsRetrying(false);
        }
        triggerInterruptionRecovery(errorMessage);
      }, 6000);
    }
  }, [availableQualities, clearStallTimer, effectiveQualityOption?.id, selectedQuality, showPlayerNotice, time, triggerInterruptionRecovery]);

  const handleManualRetry = useCallback(() => {
    if (playbackBlockedMessage) return;
    if (isRetryingRef.current) return;
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    retryCountRef.current = 0;
    setRetryAttempt(0);
    setPlaybackError("");
    void executeRecovery(true);
  }, [executeRecovery, playbackBlockedMessage]);

  const showSeekFeedback = useCallback((direction: "forward" | "backward") => {
    if (seekFeedbackTimerRef.current !== null) {
      window.clearTimeout(seekFeedbackTimerRef.current);
    }
    setSeekFeedback({
      direction,
      text: direction === "forward"
        ? "+" + SEEK_FORWARD_SECONDS + "s ⏭"
        : "⏮ −" + SEEK_BACKWARD_SECONDS + "s",
      key: Date.now(),
    });
    seekFeedbackTimerRef.current = window.setTimeout(() => {
      setSeekFeedback(null);
      seekFeedbackTimerRef.current = null;
    }, 650);
  }, []);

  const seek = useCallback((by: number) => {
    const element = video.current;
    if (!element) return;
    seekVideoElement(element, by, duration);
  }, [duration]);

  const togglePlay = useCallback(async () => {
    if (playbackBlockedMessage) return;
    const element = video.current;
    if (!element) return;
    if (element.paused || element.ended) {
      if (element.ended) {
        ended.current = false;
        setHasEnded(false);
      }
      try {
        await element.play();
        setPlaybackError("");
      } catch (err) {
        const errName = err instanceof DOMException || err instanceof Error ? err.name : "";
        if (errName === "AbortError") {
          return;
        }
        if (errName === "NotAllowedError") {
          setPlaying(false);
          setIsBuffering(false);
          setShowControls(true);
          showPlayerNotice("Automatic playback was blocked by the browser. Press Play or tap the video to start.");
          return;
        }
        triggerInterruptionRecovery("Playback could not start. Check your connection or click Retry Playback.");
        setShowControls(true);
      }
    } else {
      element.pause();
    }
  }, [playbackBlockedMessage, showPlayerNotice, triggerInterruptionRecovery]);

  const fullscreen = useCallback(async () => {
    const element = video.current;
    const container = shell.current;
    if (!container) return;

    try {
      if (isCurrentlyFullscreen(element)) {
        await exitCrossBrowserFullscreen(element);
        setIsFullscreen(false);
      } else {
        await requestCrossBrowserFullscreen(element, container);
        setIsFullscreen(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Fullscreen is not available in this browser or was blocked.";
      showPlayerNotice(msg);
    }
  }, [showPlayerNotice]);

  const pictureInPicture = useCallback(async () => {
    const element = video.current;
    if (!element) return;

    const caps = getPictureInPictureCapabilities(element);
    setPipSupported(caps.supported);
    if (!caps.supported && !isCurrentlyPictureInPicture(element)) {
      showPlayerNotice("Picture-in-picture is not supported in this browser.");
      return;
    }

    try {
      if (isCurrentlyPictureInPicture(element)) {
        await exitCrossBrowserPictureInPicture(element);
        setIsPiP(false);
      } else {
        await requestCrossBrowserPictureInPicture(element);
        setIsPiP(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Picture-in-picture is not available right now.";
      showPlayerNotice(msg);
    }
  }, [showPlayerNotice]);

  // Synchronize fullscreen & PiP state with native browser events
  useEffect(() => {
    const element = video.current;

    const updateFullscreenState = () => {
      setIsFullscreen(isCurrentlyFullscreen(video.current));
    };

    const handleEnterPiP = () => setIsPiP(true);
    const handleLeavePiP = () => setIsPiP(false);
    const handlePresentationMode = () => {
      if (element) {
        setIsPiP((element as any).webkitPresentationMode === "picture-in-picture");
        setIsFullscreen(Boolean((element as any).webkitDisplayingFullscreen));
      }
    };

    document.addEventListener("fullscreenchange", updateFullscreenState);
    document.addEventListener("webkitfullscreenchange", updateFullscreenState);
    document.addEventListener("mozfullscreenchange", updateFullscreenState);
    document.addEventListener("MSFullscreenChange", updateFullscreenState);

    if (element) {
      element.addEventListener("enterpictureinpicture", handleEnterPiP);
      element.addEventListener("leavepictureinpicture", handleLeavePiP);
      element.addEventListener("webkitbeginfullscreen", updateFullscreenState);
      element.addEventListener("webkitendfullscreen", updateFullscreenState);
      element.addEventListener("webkitpresentationmodechanged", handlePresentationMode);
    }

    return () => {
      document.removeEventListener("fullscreenchange", updateFullscreenState);
      document.removeEventListener("webkitfullscreenchange", updateFullscreenState);
      document.removeEventListener("mozfullscreenchange", updateFullscreenState);
      document.removeEventListener("MSFullscreenChange", updateFullscreenState);

      if (element) {
        element.removeEventListener("enterpictureinpicture", handleEnterPiP);
        element.removeEventListener("leavepictureinpicture", handleLeavePiP);
        element.removeEventListener("webkitbeginfullscreen", updateFullscreenState);
        element.removeEventListener("webkitendfullscreen", updateFullscreenState);
        element.removeEventListener("webkitpresentationmodechanged", handlePresentationMode);
      }
    };
  }, []);

  useEffect(() => {
    const flushActiveProgress = () => {
      if (seekSaveTimer.current !== null) {
        window.clearTimeout(seekSaveTimer.current);
        seekSaveTimer.current = null;
      }
      const element = video.current;
      if (element && hasStarted.current && !ended.current &&
        (lastReportedTime.current === null || Math.abs(element.currentTime - lastReportedTime.current) >= 1)) {
        submitProgress(element.currentTime, lastReportedTime.current === null);
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushActiveProgress();
      }
    };

    window.addEventListener("pagehide", flushActiveProgress);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("pagehide", flushActiveProgress);
      document.removeEventListener("visibilitychange", handleVisibilityChange);

      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (seekSaveTimer.current !== null) window.clearTimeout(seekSaveTimer.current);
      if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
      if (stallTimerRef.current !== null) window.clearTimeout(stallTimerRef.current);
      if (seekFeedbackTimerRef.current !== null) window.clearTimeout(seekFeedbackTimerRef.current);
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
      if (playerNoticeTimerRef.current !== null) window.clearTimeout(playerNoticeTimerRef.current);
      if (qualityRestoreTimerRef.current !== null) window.clearTimeout(qualityRestoreTimerRef.current);

      flushActiveProgress();
    };
  }, [submitProgress]);

  useEffect(() => {
    const handlePointerRelease = () => {
      if (isInteractingWithControlsRef.current) {
        isInteractingWithControlsRef.current = false;
        show();
      }
    };
    const handlePointerDownOutsideMenu = (event: globalThis.PointerEvent) => {
      if (!subtitleMenuOpenRef.current) return;
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".vidora-player-subtitles")) {
        setSubtitleMenuOpen(false);
      }
    };

    window.addEventListener("pointerup", handlePointerRelease);
    window.addEventListener("pointercancel", handlePointerRelease);
    document.addEventListener("pointerdown", handlePointerDownOutsideMenu);
    return () => {
      window.removeEventListener("pointerup", handlePointerRelease);
      window.removeEventListener("pointercancel", handlePointerRelease);
      document.removeEventListener("pointerdown", handlePointerDownOutsideMenu);
    };
  }, [show]);

  useEffect(() => {
    setPipSupported(getPictureInPictureCapabilities(video.current).supported);
  }, [src]);

  // startAt is a resume point, not a source identity. Parent progress updates
  // change it while watching; only a source change should reset and reload media.
  useEffect(() => {
    if (!hasMediaSourceChanged(previousSourceRef.current, src)) return;
    previousSourceRef.current = src;
    const resumePosition = startAtRef.current || 0;

    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (seekFeedbackTimerRef.current !== null) {
      window.clearTimeout(seekFeedbackTimerRef.current);
      seekFeedbackTimerRef.current = null;
    }
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
    if (qualityRestoreTimerRef.current !== null) {
      window.clearTimeout(qualityRestoreTimerRef.current);
      qualityRestoreTimerRef.current = null;
    }

    retryCountRef.current = 0;
    stallCountRef.current = 0;
    setRetryAttempt(0);
    setIsRetrying(false);
    isRetryingRef.current = false;
    isRecoveringRef.current = false;
    isQualitySwitchingRef.current = false;
    qualityRestorePendingSeekRef.current = false;
    wasPlayingRef.current = false;
    mediaMetadataLoadedRef.current = false;
    isDataStarvedRef.current = false;
    failedSubtitleNoticesRef.current.clear();

    const preferredQuality = defaultQuality && availableQualities.some((q) => q.id === defaultQuality)
      ? defaultQuality
      : availableQualities.some((q) => q.id === "auto")
        ? "auto"
        : availableQualities[0]?.id || "1080p";
    const resolvedEffective = resolveEffectiveQuality(preferredQuality, availableQualities, false);
    setAutoResolvedQualityId(null);
    setSelectedQuality(preferredQuality);
    previousWorkingQualityRef.current = preferredQuality;
    setActiveSrc(resolvedEffective ? resolvedEffective.src : src);

    const element = video.current;
    setHoverPreview(null);
    thumbnailCacheRef.current.forEach((url) => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    });
    thumbnailCacheRef.current.clear();
    setTime(resumePosition);
    savedPositionRef.current = resumePosition;
    durationRef.current = 0;
    isLiveRef.current = false;
    setDuration(0);
    setIsLive(false);
    setBuffered(0);
    setPlaying(false);
    setHasEnded(false);
    setIsBuffering(true);
    setNetworkStatus("connecting");
    setPlaybackError("");
    setQualityFallbackNotice(null);
    setPlayerNotice(null);
    setSubtitleErrorMessage(null);
    setSubtitleMenuOpen(false);
    setCountdown(null);
    hasStarted.current = false;
    ended.current = false;
    lastReportedTime.current = null;
    lastPeriodicTime.current = resumePosition;

    if (element) element.pause();
  }, [src, availableQualities, defaultQuality]);

  useEffect(() => {
    if (availableQualities.some((q) => q.id === selectedQuality)) return;
    const fallbackQuality = availableQualities.some((q) => q.id === "auto")
      ? "auto"
      : availableQualities[0]?.id || "1080p";
    const resolved = resolveEffectiveQuality(fallbackQuality, availableQualities, false);
    setAutoResolvedQualityId(null);
    setSelectedQuality(fallbackQuality);
    previousWorkingQualityRef.current = fallbackQuality;
    setActiveSrc(resolved ? resolved.src : src);
  }, [availableQualities, selectedQuality, src]);

  useEffect(() => {
    const handleOffline = () => {
      setIsOnline(false);
      setNetworkStatus("connection-lost");
      setPlaybackError("Connection lost. Waiting for internet connection to restore…");
      const element = video.current;
      if (element) {
        if (!element.paused) wasPlayingRef.current = true;
        savedPositionRef.current = getRecoveryPosition(element.currentTime, savedPositionRef.current);
        if (!element.paused) element.pause();
      }
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (stallTimerRef.current !== null) {
        window.clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }
      isDataStarvedRef.current = false;
      if (isRetryingRef.current || isRecoveringRef.current) {
        isRetryingRef.current = false;
        isRecoveringRef.current = false;
        setIsRetrying(false);
      }
    };

    const handleOnline = () => {
      setIsOnline(true);
      if (networkStatus === "connection-lost" || playbackError) {
        setPlaybackError("Connection restored. Reconnecting video stream…");
        void executeRecovery(false);
      }
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [executeRecovery, networkStatus, playbackError]);

  const updatePreview = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const previewTime = getSeekPreviewTime(event.clientX, rect.left, rect.width, duration);
    if (previewTime === null || duration <= 0) {
      setHoverPreview(null);
      return;
    }
    const safeTime = Math.min(previewTime, Math.max(0, duration - 0.1));
    const leftPercent = Math.max(10, Math.min(90, ((event.clientX - rect.left) / rect.width) * 100));

    if (!hasStaticThumbnails || !previewThumbnailUrlTemplate) {
      setHoverPreview({ time: safeTime, leftPercent, thumbnailUrl: null });
      return;
    }

    const quantized = quantizePreviewTime(safeTime, 2);
    const cached = thumbnailCacheRef.current.get(quantized);
    if (cached) {
      setHoverPreview({ time: safeTime, leftPercent, thumbnailUrl: cached });
      return;
    }

    setHoverPreview({ time: safeTime, leftPercent, thumbnailUrl: null });

    if (thumbnailTimerRef.current !== null) {
      window.clearTimeout(thumbnailTimerRef.current);
    }

    thumbnailTimerRef.current = window.setTimeout(() => {
      thumbnailAbortRef.current?.abort();
      const controller = new AbortController();
      thumbnailAbortRef.current = controller;

      const targetThumbUrl = previewThumbnailUrlTemplate.replace("{time}", String(quantized));
      fetch(targetThumbUrl, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error("Thumbnail unavailable");
          return res.blob();
        })
        .then((blob) => {
          const objectUrl = URL.createObjectURL(blob);
          thumbnailCacheRef.current.set(quantized, objectUrl);
          setHoverPreview((prev) => {
            if (!prev) return null;
            return { ...prev, thumbnailUrl: objectUrl };
          });
        })
        .catch(() => {
          // Keep lightweight timestamp preview without broken thumbnail
        });
    }, 50);
  };

  const handlePointerLeaveTimeline = () => {
    if (thumbnailTimerRef.current !== null) {
      window.clearTimeout(thumbnailTimerRef.current);
      thumbnailTimerRef.current = null;
    }
    thumbnailAbortRef.current?.abort();
    setHoverPreview(null);
  };

  const handleQualityChange = useCallback((newQualityId: string) => {
    if (newQualityId === selectedQuality) return;
    const targetOption = availableQualities.find((q) => q.id === newQualityId);
    if (!targetOption) return;

    const element = video.current;
    const currentPos = element ? element.currentTime : time;
    const wasPlaying = element ? (!element.paused && !element.ended && !playbackBlockedMessageRef.current) : (playing && !playbackBlockedMessageRef.current);

    if (qualityRestoreTimerRef.current !== null) {
      window.clearTimeout(qualityRestoreTimerRef.current);
      qualityRestoreTimerRef.current = null;
    }
    isQualitySwitchingRef.current = true;
    qualitySwitchRestoreTimeRef.current = currentPos;
    qualityRestorePendingSeekRef.current = currentPos > 0;
    qualitySwitchWasPlayingRef.current = wasPlaying;
    previousWorkingQualityRef.current = selectedQuality;
    setAutoResolvedQualityId(null);
    setQualityFallbackNotice(null);

    setSelectedQuality(newQualityId);
    onQualityChange?.(newQualityId);

    const effective = resolveEffectiveQuality(newQualityId, availableQualities, false);
    setActiveSrc(effective ? effective.src : targetOption.src);
  }, [selectedQuality, availableQualities, time, playing, onQualityChange]);

  useEffect(() => {
    return () => {
      thumbnailAbortRef.current?.abort();
      if (thumbnailTimerRef.current !== null) {
        window.clearTimeout(thumbnailTimerRef.current);
      }
      thumbnailCacheRef.current.forEach((url) => {
        try { URL.revokeObjectURL(url); } catch {}
      });
      thumbnailCacheRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!video.current) return;
    video.current.volume = volume;
    video.current.muted = muted;
    storeAudioPreferences({ volume, muted });
  }, [muted, volume]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) { setCountdown(null); onNextRef.current?.(); return; }
    const timer = window.setTimeout(() => setCountdown((current) => current === null ? null : current - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  const setPlaybackSpeed = useCallback((next: number) => {
    setSpeed(next);
    if (video.current) video.current.playbackRate = next;
  }, []);

  const activeSubtitleTrack = availableSubtitleTracks.find(
    (track) => track.language.toLowerCase() === selectedSubtitleLanguage?.toLowerCase(),
  );

  const applySubtitleSelection = useCallback(() => {
    const textTracks = video.current?.textTracks;
    if (textTracks) {
      syncSubtitleTextTrackModes(textTracks, availableSubtitleTracks, selectedSubtitleLanguage);
    }
    const lang = selectedSubtitleLanguageRef.current;
    if (lang && video.current) {
      const key = lang.toLowerCase();
      const matchedTrack = Array.from(video.current.querySelectorAll("track")).find(
        (t) => t.srclang.toLowerCase() === key,
      );
      const cached = failedSubtitleNoticesRef.current.get(key);
      if (cached || matchedTrack?.readyState === 3) {
        const notice = cached || `Subtitles could not be loaded for ${matchedTrack?.label || lang}.`;
        failedSubtitleNoticesRef.current.set(key, notice);
        setSubtitleErrorMessage(notice);
        showPlayerNotice(notice);
      }
    }
  }, [availableSubtitleTracks, selectedSubtitleLanguage, showPlayerNotice]);

  useEffect(() => {
    applySubtitleSelection();
  }, [activeSrc, applySubtitleSelection]);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const handleTrackError = (event: Event) => {
      if (!(event.target instanceof HTMLTrackElement)) return;
      const lang = (event.target.srclang || "").trim();
      const key = lang.toLowerCase();
      const label = event.target.label || lang || "selected language";
      const notice = `Subtitles could not be loaded for ${label}.`;
      if (key) failedSubtitleNoticesRef.current.set(key, notice);
      setSubtitleErrorMessage(notice);
      if (selectedSubtitleLanguageRef.current?.toLowerCase() === key) {
        showPlayerNotice(notice);
      }
    };
    element.addEventListener("error", handleTrackError, true);
    return () => element.removeEventListener("error", handleTrackError, true);
  }, [showPlayerNotice]);

  const selectSubtitleLanguage = useCallback((language: string | null) => {
    if (language && !availableSubtitleTracks.some((track) => track.language === language)) return;
    if (language) lastSelectedSubtitleLanguageRef.current = language;
    const cachedNotice = language ? failedSubtitleNoticesRef.current.get(language.toLowerCase()) : null;
    const matchedTrack = language && video.current
      ? Array.from(video.current.querySelectorAll("track")).find((t) => t.srclang.toLowerCase() === language.toLowerCase())
      : null;
    const existingError = cachedNotice || (matchedTrack?.readyState === 3 ? `Subtitles could not be loaded for ${matchedTrack.label || language}.` : null);
    setSubtitleErrorMessage(existingError);
    if (existingError) showPlayerNotice(existingError);
    setSelectedSubtitleLanguage(language);
    setSubtitleMenuOpen(false);
    show();
  }, [availableSubtitleTracks, show, showPlayerNotice]);

  const toggleCaptions = useCallback(() => {
    if (!availableSubtitleTracks.length) return;
    setSubtitleErrorMessage(null);
    if (activeSubtitleTrack) {
      setSelectedSubtitleLanguage(null);
      return;
    }
    const preferred = availableSubtitleTracks.find(
      (track) => track.language.toLowerCase() === lastSelectedSubtitleLanguageRef.current?.toLowerCase(),
    );
    setSelectedSubtitleLanguage(preferred?.language ?? availableSubtitleTracks[0]?.language ?? null);
  }, [activeSubtitleTrack, availableSubtitleTracks]);

  keyboardHandlerRef.current = (event: KeyboardEvent) => {
    if (event.key === "Escape" && subtitleMenuOpenRef.current) {
      setSubtitleMenuOpen(false);
      event.preventDefault();
      show();
      return;
    }

    const isInsidePlayer = Boolean(shell.current?.contains(document.activeElement));
    const isBodyActive = document.activeElement === document.body || document.activeElement === null;
    const isPlayerFocused = isInsidePlayer || isBodyActive;

    const didSeek = handlePlayerSeekKeydown(
      event,
      video.current,
      isPlayerFocused,
      duration,
    );
    if (didSeek) {
      show();
      return;
    }

    const target = event.target as HTMLElement | null;
    const tag = target?.tagName ?? "";
    const typingTarget = ["INPUT", "TEXTAREA", "SELECT"].includes(tag) ||
      target?.isContentEditable || Boolean(target?.closest('[contenteditable="true"], [role="textbox"]'));
    if (!video.current || !isPlayerFocused || typingTarget ||
      event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;

    let handled = true;
    if (event.code === "Space") void togglePlay();
    else if (event.key === "ArrowUp") {
      setVolume((current) => Math.min(1, Math.round((current + 0.05) * 100) / 100));
      setMuted(false);
    }
    else if (event.key === "ArrowDown") setVolume((current) => Math.max(0, Math.round((current - 0.05) * 100) / 100));
    else if (event.key.toLowerCase() === "m") setMuted((current) => !current);
    else if (event.key.toLowerCase() === "f") void fullscreen();
    else if (event.key.toLowerCase() === "p") void pictureInPicture();
    else if (event.key.toLowerCase() === "t") setTheater((current) => !current);
    else if (event.key.toLowerCase() === "c") {
      if (availableSubtitleTracks.length > 0) toggleCaptions();
      else showPlayerNotice("No subtitles available for this lesson.");
    }
    else if (event.key === "[") setPlaybackSpeed(getPlaybackSpeedAfterShortcut(speed, -1));
    else if (event.key === "]") setPlaybackSpeed(getPlaybackSpeedAfterShortcut(speed, 1));
    else if (event.key.toLowerCase() === "n" && event.shiftKey && onPreviousRef.current && !isPreviousDisabledRef.current && !event.repeat) {
      onPreviousRef.current();
    } else if (event.key.toLowerCase() === "n" && !event.shiftKey && onNextRef.current && !isNextDisabledRef.current && !event.repeat) {
      onNextRef.current();
    } else handled = false;

    if (handled) {
      event.preventDefault();
      show();
    }
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyboardHandlerRef.current(event);
    return registerPlayerKeyboardListener(window, listener);
  }, []);

  // Touch gesture interactions on the video player
  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".vidora-player-controls") || target?.closest("button, input, select, a")) {
      isInteractingWithControlsRef.current = true;
      show();
      return;
    }
    isInteractingWithControlsRef.current = false;
    const touch = event.changedTouches[0];
    lastTouchCoord.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  };

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    lastTouchEndTimeRef.current = Date.now();
    const target = event.target as HTMLElement | null;
    if (target?.closest(".vidora-player-controls") || target?.closest("button, input, select, a")) {
      isInteractingWithControlsRef.current = false;
      show();
      return;
    }

    if (!shell.current || !lastTouchCoord.current) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - lastTouchCoord.current.x;
    const dy = touch.clientY - lastTouchCoord.current.y;
    const distance = Math.hypot(dx, dy);

    if (distance > 15) return; // Swiped/scrolled, not a tap

    const rect = shell.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relativeX = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));
    const now = Date.now();

    const isDoubleTap = Boolean(
      lastTapRef.current &&
      now - lastTapRef.current.time < 300 &&
      Math.hypot(touch.clientX - lastTapRef.current.x, touch.clientY - lastTapRef.current.y) < 45
    );

    if (isDoubleTap) {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = null;

      const action = resolveTouchTapAction(relativeX, true);
      if (action.type === "seek-backward") {
        seek(action.seconds);
        showSeekFeedback("backward");
        show();
      } else if (action.type === "seek-forward") {
        seek(action.seconds);
        showSeekFeedback("forward");
        show();
      } else if (action.type === "toggle-play") {
        void togglePlay();
        show();
      }
    } else {
      lastTapRef.current = { time: now, x: touch.clientX, y: touch.clientY };
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
      }
      singleTapTimerRef.current = window.setTimeout(() => {
        singleTapTimerRef.current = null;
        lastTapRef.current = null;
        setShowControls((prev) => !prev);
      }, 300);
    }
  };

  return (
    <div
      ref={shell}
      tabIndex={0}
      aria-label="Video player. Focus here to use keyboard shortcuts."
      className={`vidora-player${theater ? " theater" : ""}${isFullscreen ? " fullscreen" : ""}`}
      onMouseMove={show}
      onClick={() => {
        if (shell.current && !shell.current.contains(document.activeElement)) {
          shell.current.focus({ preventScroll: true });
        }
      }}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onBlur={show}
      onMouseLeave={() => {
        if (playing && !subtitleMenuOpenRef.current && !isInteractingWithControlsRef.current && !shell.current?.querySelector(".vidora-player-controls :focus")) {
          setShowControls(false);
        }
      }}
    >
      <video
        ref={video}
        src={activeSrc}
        crossOrigin="anonymous"
        playsInline
        preload="metadata"
        onClick={() => {
          if (Date.now() - lastTouchEndTimeRef.current < 500) return;
          if (playbackBlockedMessageRef.current) return;
          void togglePlay();
          show();
        }}
        onLoadStart={() => {
          clearStallTimer();
          isDataStarvedRef.current = false;
          setIsBuffering(true);
          if (!isRetryingRef.current) {
            setNetworkStatus("connecting");
          }
        }}
        onPlay={(event) => {
          if (playbackBlockedMessageRef.current) {
            event.currentTarget.pause();
            return;
          }
          playbackRegistrationRef.current?.claimPlayback();
          const position = event.currentTarget.currentTime;
          hasStarted.current = true;
          ended.current = false;
          setHasEnded(false);
          lastPeriodicTime.current = position;
          if (durationRef.current > 0) {
            submitProgress(position, true);
          }
          setPlaying(true);
          setCountdown(null);
          show();
        }}
        onPlaying={(event) => {
          stallCountRef.current = 0;
          isDataStarvedRef.current = false;
          setIsBuffering(false);
          setHasEnded(false);
          setNetworkStatus("playing");
          setPlaybackError("");
          setRetryAttempt(0);
          retryCountRef.current = 0;
          isRetryingRef.current = false;
          setIsRetrying(false);
          isRecoveringRef.current = false;
          clearStallTimer();
          if (hasStarted.current && !ended.current && !isQualitySwitchingRef.current &&
            lastReportedTime.current === null && durationRef.current > 0) {
            submitProgress(event.currentTarget.currentTime, true);
          }
        }}
        onPause={(event) => {
          clearStallTimer();
          setPlaying(false);
          setIsBuffering(false);
          if (!ended.current) {
            setNetworkStatus((current) => (
              current === "playing" || current === "connecting" || current === "buffering"
                ? "paused"
                : current
            ));
          }
          setShowControls(true);
          if (!ended.current && !isQualitySwitchingRef.current) submitProgress(event.currentTarget.currentTime);
        }}
        onLoadedMetadata={(event) => {
          const element = event.currentTarget;
          applySubtitleSelection();
          setPlaybackError("");
          element.volume = volume;
          element.muted = muted;
          element.playbackRate = speed;
          mediaMetadataLoadedRef.current = true;
          syncMediaDuration(element);
          setPipSupported(getPictureInPictureCapabilities(element).supported);
          const finiteDuration = durationRef.current > 0 ? durationRef.current : null;
          setResolution(getPlaybackResolutionLabel(element.videoWidth, element.videoHeight));

          if (isQualitySwitchingRef.current) {
            const restoreTime = qualitySwitchRestoreTimeRef.current;
            if (Number.isFinite(restoreTime) && restoreTime > 0) {
              qualityRestorePendingSeekRef.current = true;
              try {
                element.currentTime = Math.min(restoreTime, (finiteDuration || restoreTime));
                setTime(element.currentTime);
                lastPeriodicTime.current = element.currentTime;
                lastReportedTime.current = element.currentTime;
              } catch {
                qualityRestorePendingSeekRef.current = false;
              }
            } else {
              qualityRestorePendingSeekRef.current = false;
            }
            if (qualitySwitchWasPlayingRef.current && !playbackBlockedMessageRef.current && (typeof navigator === "undefined" || navigator.onLine)) {
              void element.play().catch(() => undefined);
            }
            if (qualityRestoreTimerRef.current !== null) {
              window.clearTimeout(qualityRestoreTimerRef.current);
            }
            if (qualityRestorePendingSeekRef.current) {
              qualityRestoreTimerRef.current = window.setTimeout(() => {
                qualityRestoreTimerRef.current = null;
                qualityRestorePendingSeekRef.current = false;
                isQualitySwitchingRef.current = false;
              }, 1200);
            } else {
              isQualitySwitchingRef.current = false;
            }
            return;
          }

          const targetSeekTime = isRecoveringRef.current ? savedPositionRef.current : startAtRef.current;

          if (finiteDuration !== null && shouldSeekToSavedPosition(targetSeekTime, finiteDuration, completed)) {
            try {
              element.currentTime = targetSeekTime;
              setTime(targetSeekTime);
              lastPeriodicTime.current = targetSeekTime;
              lastReportedTime.current = targetSeekTime;
            } catch {
              // Browser prevented seeking before user interaction or media ready
            }
          } else if (!targetSeekTime || targetSeekTime <= 0 || completed) {
            try {
              element.currentTime = 0;
              setTime(0);
              lastPeriodicTime.current = 0;
              lastReportedTime.current = 0;
            } catch {
              // ignore
            }
          }

          if (hasStarted.current && !ended.current && lastReportedTime.current === null && finiteDuration !== null) {
            submitProgress(element.currentTime, true);
          }

          if (isRecoveringRef.current) {
            isRecoveringRef.current = false;
            setIsRetrying(false);
            isRetryingRef.current = false;
            setPlaybackError("");
            if (wasPlayingRef.current && !playbackBlockedMessageRef.current && (typeof navigator === "undefined" || navigator.onLine)) {
              void element.play().catch(() => undefined);
            }
          }
        }}
        onLoadedData={(event) => {
          if (!isDataStarvedRef.current) {
            setIsBuffering(false);
            if (event.currentTarget.paused) setNetworkStatus("paused");
          }
        }}
        onCanPlay={(event) => {
          clearStallTimer();
          isDataStarvedRef.current = false;
          setIsBuffering(false);
          if (event.currentTarget.paused) setNetworkStatus("paused");
          applySubtitleSelection();
        }}
        onTimeUpdate={(event) => {
          if (isQualitySwitchingRef.current) return;
          const element = event.currentTarget;
          // Some streams revise their duration after metadata loads. Keep the
          // timeline current even if the browser's durationchange is delayed.
          syncMediaDuration(element);
          setTime(element.currentTime);
          if (!element.paused && !element.seeking && element.readyState >= 3) {
            clearStallTimer();
            setPlaying(true);
            setHasEnded(false);
            setIsBuffering(false);
            setNetworkStatus("playing");
          }
          if (element.currentTime - lastPeriodicTime.current >= 10) {
            lastPeriodicTime.current = element.currentTime;
            submitProgress(element.currentTime);
          }
        }}
        onSeeking={() => {
          if (seekSaveTimer.current !== null) window.clearTimeout(seekSaveTimer.current);
        }}
        onSeeked={(event) => {
          const position = event.currentTarget.currentTime;
          if (qualityRestorePendingSeekRef.current || isQualitySwitchingRef.current) {
            qualityRestorePendingSeekRef.current = false;
            isQualitySwitchingRef.current = false;
            if (qualityRestoreTimerRef.current !== null) {
              window.clearTimeout(qualityRestoreTimerRef.current);
              qualityRestoreTimerRef.current = null;
            }
            lastPeriodicTime.current = position;
            lastReportedTime.current = position;
            return;
          }
          if (durationRef.current > 0 && position < durationRef.current - 0.5) {
            ended.current = false;
            setHasEnded(false);
          }
          setTime(position);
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
        onWaiting={() => handleMediaStarvation("waiting", "Playback stalled due to network delay.")}
        onStalled={() => handleMediaStarvation("stalled", "Stream stalled waiting for video data.")}
        onEnded={(event) => {
          if (isQualitySwitchingRef.current) return;
          ended.current = true;
          setHasEnded(true);
          setPlaying(false);
          setIsBuffering(false);
          setNetworkStatus("paused");
          setShowControls(true);
          if (seekSaveTimer.current !== null) {
            window.clearTimeout(seekSaveTimer.current);
            seekSaveTimer.current = null;
          }
          const actualDuration = event.currentTarget.duration;
          const mediaDuration = resolveLessonMediaDuration(
            actualDuration,
            expectedDurationRef.current,
            true,
          ).durationSeconds || durationRef.current || duration;
          const finalPosition = mediaDuration || event.currentTarget.currentTime;
          lastReportedTime.current = finalPosition;
          lastPeriodicTime.current = finalPosition;
          onEndedRef.current(finalPosition, mediaDuration);
          setCountdown(onNextRef.current && !isNextDisabledRef.current ? 5 : null);
        }}
        onError={(event) => {
          if (isQualitySwitchingRef.current && previousWorkingQualityRef.current) {
            const fallbackId = previousWorkingQualityRef.current;
            const fallbackOption = availableQualities.find((q) => q.id === fallbackId) || availableQualities[0];
            if (fallbackOption && fallbackOption.id !== selectedQuality) {
              setQualityFallbackNotice(`Rendition ${selectedQuality} unavailable. Restoring ${fallbackOption.label}…`);
              isQualitySwitchingRef.current = true;
              setAutoResolvedQualityId(null);
              setSelectedQuality(fallbackOption.id);
              setActiveSrc(fallbackOption.src);
              return;
            }
          }
          const error = event.currentTarget.error;
          const msg = error?.message || "This hosted video stream encountered an error.";
          if (isRecoveringRef.current) {
            isRecoveringRef.current = false;
            isRetryingRef.current = false;
            setIsRetrying(false);
          }
          setIsBuffering(false);
          setPlaying(false);
          triggerInterruptionRecovery(msg);
          setShowControls(true);
        }}
        muted={muted}
        style={{ width: "100%", maxHeight: theater ? "90vh" : "70vh", display: "block" }}
      >
        {availableSubtitleTracks.map((track) => (
          <track
            key={track.id}
            kind="subtitles"
            src={track.url}
            srcLang={track.language}
            label={track.label}
            onLoad={applySubtitleSelection}
            onError={() => {
              const notice = `Subtitles could not be loaded for ${track.label}.`;
              setSubtitleErrorMessage(notice);
              if (selectedSubtitleLanguage?.toLowerCase() === track.language.toLowerCase()) {
                showPlayerNotice(notice);
              }
            }}
          />
        ))}
      </video>

      {/* Screen-reader accessible live status announcement */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {hasEnded
          ? "Ended."
          : getPlaybackStatusDisplay(
              networkStatus === "connecting" && playing && !isBuffering ? "playing" : networkStatus,
            )}
      </div>

      {/* Touch Seek Visual Feedback Indicator */}
      {seekFeedback && (
        <div
          key={seekFeedback.key}
          className={`vidora-player-seek-feedback ${seekFeedback.direction}`}
          aria-hidden="true"
        >
          {seekFeedback.text}
        </div>
      )}

      {isBuffering && !playbackError && (
        <div className="vidora-player-loading" role="status" aria-live="polite">
          <span className="vidora-player-spinner" aria-hidden="true" />
          <span>
            {(isLive || networkStatus === "connecting") && !playing
              ? isLive ? "Connecting to live video…" : "Connecting to video…"
              : "Buffering video…"}
          </span>
        </div>
      )}

      {/* Accessible Recovery Overlay with Retry Playback button */}
      {!playbackBlockedMessage && (Boolean(playbackError) || networkStatus === "connection-lost" || networkStatus === "playback-failed" || networkStatus === "playback-interrupted") && (
        <div
          className="vidora-player-recovery-overlay"
          role="alert"
          aria-live="assertive"
        >
          <p className="vidora-player-recovery-msg">
            {playbackError || (networkStatus === "connection-lost" ? "Internet connection lost." : "Playback interrupted.")}
          </p>
          <button
            type="button"
            className="vidora-player-retry-btn"
            aria-label="Retry playback"
            disabled={isRetrying}
            onClick={handleManualRetry}
          >
            {isRetrying ? "Retrying…" : "🔄 Retry Playback"}
          </button>
        </div>
      )}

      {playbackBlockedMessage && (
        <div className="vidora-player-recovery-overlay" role="alert" aria-live="assertive">
          <p className="vidora-player-recovery-msg">{playbackBlockedMessage}</p>
          <small>Your allowance refreshes at midnight IST.</small>
        </div>
      )}

      {countdown !== null && (
        <div className="vidora-player-countdown" role="status" style={{ position: "absolute", top: 16, right: 16, background: "#111d", padding: 12 }}>
          Next lesson in {countdown}s{" "}
          <button type="button" onClick={() => setCountdown(null)}>Cancel</button>{" "}
          <button type="button" onClick={() => { setCountdown(null); onNextRef.current?.(); }}>Play next</button>
        </div>
      )}

      {showControls && (
        <div
          className="vidora-player-controls"
          onPointerDown={() => { isInteractingWithControlsRef.current = true; show(); }}
          onPointerUp={() => { isInteractingWithControlsRef.current = false; show(); }}
          onTouchStart={() => { isInteractingWithControlsRef.current = true; show(); }}
          onTouchEnd={() => { isInteractingWithControlsRef.current = false; show(); }}
        >
          <div className="vidora-player-duration">
            {formatTime(time)} / {duration > 0 ? formatTime(duration) : (isLive ? "Live" : "Duration unavailable")} / {duration > 0 ? `−${formatTime(Math.max(0, duration - time))}` : "--:--"}
          </div>

          <div className="vidora-player-info">
            {title} · Quality: {getDisplayQualityLabel(selectedQuality, effectiveQualityOption)}{" "}
            {resolution !== "unavailable" ? `(${resolution})` : ""}{" "}
            {hasEnded
              ? "· Ended"
              : getPlaybackStateLabel({
                  playbackError: Boolean(playbackError),
                  isBuffering,
                  resolution,
                  duration,
                  playing,
                  isOnline,
                  networkStatus,
                  retryAttempt,
                })}
          </div>

          {(qualityFallbackNotice || playerNotice) && (
            <div className="vidora-player-quality-notice" role="status" aria-live="polite">
              {playerNotice || qualityFallbackNotice}
            </div>
          )}

          <div
            className="vidora-player-timeline"
            style={{ position: "relative", height: 18 }}
            onPointerMove={updatePreview}
            onPointerLeave={handlePointerLeaveTimeline}
          >
            {hoverPreview && (
              <div
                className="vidora-player-preview-card"
                role="tooltip"
                aria-label={`Preview at ${formatTime(hoverPreview.time)}`}
                style={{
                  position: "absolute",
                  left: `${hoverPreview.leftPercent}%`,
                  bottom: 24,
                  transform: "translateX(-50%)",
                  pointerEvents: "none",
                  zIndex: 6,
                }}
              >
                {hoverPreview.thumbnailUrl && (
                  <img
                    src={hoverPreview.thumbnailUrl}
                    alt={`Preview at ${formatTime(hoverPreview.time)}`}
                    className="vidora-player-preview-thumb"
                  />
                )}
                <span className="vidora-player-preview-time">
                  {formatTime(hoverPreview.time)}
                </span>
              </div>
            )}
            <div className="vidora-player-timeline-track" />
            <div className="vidora-player-timeline-buffered" style={{ width: `${getMediaProgressPercent(buffered, duration)}%` }} />
            <div className="vidora-player-timeline-played" style={{ width: `${getMediaProgressPercent(time, duration)}%` }} />
            <input
              role="slider"
              aria-label="Seek video"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(Math.max(0, Math.min(time, duration)))}
              aria-valuetext={`${formatTime(time)} of ${duration > 0 ? formatTime(duration) : "--:--"}`}
              type="range"
              min={0}
              max={duration}
              step={0.1}
              value={Math.max(0, Math.min(time, duration))}
              disabled={duration <= 0}
              onFocus={show}
              onPointerDown={() => { isInteractingWithControlsRef.current = true; show(); }}
              onPointerUp={() => { isInteractingWithControlsRef.current = false; show(); }}
              onChange={(event) => {
                if (video.current) video.current.currentTime = Number(event.target.value);
              }}
            />
          </div>

          <div className="vidora-player-actions" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              aria-label="Previous lesson"
              disabled={isPreviousDisabled}
              onClick={onPrevious}
              title={isPreviousDisabled ? "No previous lesson" : "Previous lesson"}
            >
              ⏮ Prev
            </button>
            <button
              type="button"
              aria-label={playing ? "Pause video" : "Play video"}
              aria-pressed={playing}
              disabled={Boolean(playbackBlockedMessage)}
              onClick={() => void togglePlay()}
            >
              {playing ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              aria-label="Next lesson"
              disabled={isNextDisabled}
              onClick={onNext}
              title={isNextDisabled ? "No next lesson" : "Next lesson"}
            >
              Next ⏭
            </button>
            <button type="button" aria-label={"Back " + SEEK_BACKWARD_SECONDS + " seconds"} onClick={() => seek(getSeekOffset("backward"))}>−{SEEK_BACKWARD_SECONDS}s</button>
            <button type="button" aria-label={"Forward " + SEEK_FORWARD_SECONDS + " seconds"} onClick={() => seek(getSeekOffset("forward"))}>+{SEEK_FORWARD_SECONDS}s</button>
            <button
              type="button"
              aria-label={muted ? "Unmute audio" : "Mute audio"}
              aria-pressed={muted}
              onClick={() => setMuted((current) => !current)}
            >
              {muted ? "Unmute" : "Mute"}
            </button>
            <div className="vidora-player-volume">
              <input
                role="slider"
                aria-label="Volume"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={muted ? 0 : Math.round(volume * 100)}
                aria-valuetext={`${muted ? 0 : Math.round(volume * 100)}% volume`}
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={muted ? 0 : volume}
                onFocus={show}
                onPointerDown={() => { isInteractingWithControlsRef.current = true; show(); }}
                onPointerUp={() => { isInteractingWithControlsRef.current = false; show(); }}
                onChange={(event) => {
                  setVolume(Number(event.target.value));
                  setMuted(false);
                }}
              />
            </div>
            <select
              aria-label="Playback speed"
              value={speed}
              onFocus={show}
              onChange={(event) => setPlaybackSpeed(Number(event.target.value))}
            >
              {speeds.map((item) => (
                <option key={item} value={item}>
                  {item}x
                </option>
              ))}
            </select>
            <select
              aria-label="Video quality"
              value={selectedQuality}
              onFocus={show}
              onChange={(event) => handleQualityChange(event.target.value)}
              title="Select video quality"
            >
              {availableQualities.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id === "auto" ? getDisplayQualityLabel("auto", effectiveQualityOption) : item.label}
                </option>
              ))}
            </select>
            <div className="vidora-player-subtitles">
              <button
                type="button"
                className="vidora-player-subtitles-button"
                aria-label="Subtitles"
                aria-haspopup="menu"
                aria-expanded={subtitleMenuOpen}
                aria-pressed={Boolean(activeSubtitleTrack)}
                title="Subtitles and closed captions"
                onFocus={show}
                onClick={() => setSubtitleMenuOpen((open) => !open)}
              >
                CC / Subtitles
              </button>
              {subtitleMenuOpen && (
                <div className="vidora-player-subtitles-menu" role="menu" aria-label="Subtitle languages">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!activeSubtitleTrack}
                    onClick={() => selectSubtitleLanguage(null)}
                  >
                    Off
                  </button>
                  {availableSubtitleTracks.map((track) => (
                    <button
                      key={track.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={activeSubtitleTrack?.language === track.language}
                      onClick={() => selectSubtitleLanguage(track.language)}
                    >
                      {track.label}
                    </button>
                  ))}
                  {availableSubtitleTracks.length === 0 && (
                    <p role="status">No subtitles available</p>
                  )}
                  {subtitleErrorMessage && (
                    <p role="status">{subtitleErrorMessage}</p>
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label={theater ? "Exit theater mode" : "Enter theater mode"}
              aria-pressed={theater}
              onClick={() => setTheater((current) => !current)}
            >
              {theater ? "Exit theater" : "Theater"}
            </button>
            <button
              type="button"
              aria-label={isPiP ? "Exit picture-in-picture" : "Enter picture-in-picture"}
              aria-pressed={isPiP}
              title={!pipSupported && !isPiP ? "Picture-in-picture is not supported in this browser" : "Picture-in-picture"}
              onClick={() => void pictureInPicture()}
            >
              {isPiP ? "Exit PiP" : "PiP"}
            </button>
            <button
              type="button"
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              aria-pressed={isFullscreen}
              onClick={() => void fullscreen()}
            >
              {isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            </button>
          </div>

          <details className="vidora-player-shortcuts">
            <summary>Keyboard shortcuts</summary>
            <p>
              Space play/pause · ← or Ctrl+← seek {SEEK_BACKWARD_SECONDS}s · → or Ctrl+→ seek {SEEK_FORWARD_SECONDS}s · ↑/↓ volume · M mute · [/] speed · F fullscreen · P picture-in-picture · T theater · C subtitles · N next lesson · Shift+N previous lesson · Mobile: double tap left to seek −{SEEK_BACKWARD_SECONDS}s and right to seek +{SEEK_FORWARD_SECONDS}s
            </p>
          </details>
        </div>
      )}
    </div>
  );
}
