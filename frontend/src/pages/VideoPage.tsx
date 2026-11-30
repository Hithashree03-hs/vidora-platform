import { isVerifiedMatchingYouTubeVideo } from "../components/video/youtube";
import { useEffect, useState } from "react";
import type { CourseLesson } from "../services/api";
import VideoPlayer from "../components/video/VideoPlayer";
import YouTubePlayer from "../components/video/YouTubePlayer";
import LessonComments from "../components/LessonComments";
import {
  canDownloadLesson,
  getDownloadUnavailableReason,
  getLessonContentAction,
} from "../components/video/lessonContent";
import {
  downloadLesson,
  fetchDownloadUsage,
  type DownloadUsage,
} from "../services/downloadService";

export interface VideoPageProps {
  lesson: CourseLesson & {
    progress?: {
      watchedSeconds?: number;
      completed?: boolean;
    } | null;
  };
  courseTitle: string;
  courseId: string;
  token?: string;
  userId?: string;
  userEmail?: string;
  userPlan?: string;
  userRole?: "USER" | "ADMIN" | null;
  onLessonComplete?: (lessonId: string) => void;
  onProgress?: (seconds: number) => void;
  onPreviousLesson?: () => void;
  hasPreviousLesson?: boolean;
  onNextLesson?: () => void;
  hasNextLesson?: boolean;
}

export default function VideoPage({
  lesson,
  courseTitle,
  courseId,
  token,
  userId,
  userEmail,
  userPlan = "FREE",
  userRole,
  onLessonComplete,
  onProgress,
  onPreviousLesson,
  hasPreviousLesson,
  onNextLesson,
  hasNextLesson,
}: VideoPageProps) {
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [downloadNotice, setDownloadNotice] = useState("");
  const [usage, setUsage] = useState<DownloadUsage | null>(null);

  useEffect(() => {
    if (token) {
      void fetchDownloadUsage(token)
        .then(setUsage)
        .catch(() => undefined);
    }
  }, [token]);

  const isMatchingYouTube = Boolean(
    lesson.youtubeVideoId &&
    isVerifiedMatchingYouTubeVideo(lesson.id, lesson.youtubeVideoId, lesson.youtubeVerified)
  );
  const canDownload = canDownloadLesson(lesson.downloadAvailable);
  const unavailableReason = getDownloadUnavailableReason(
    lesson.downloadAvailable,
    lesson.videoUrl,
    isMatchingYouTube ? lesson.youtubeVideoId : null,
    lesson.externalLearningUrl,
  );
  const actionType = getLessonContentAction(
    lesson.videoUrl,
    lesson.youtubeVideoId,
    lesson.externalLearningUrl,
    isMatchingYouTube,
  );

  const isLessonCompleted = Boolean(lesson.progress?.completed);
  const startAt = isLessonCompleted ? 0 : (lesson.progress?.watchedSeconds ?? 0);
  const canGoPrevious = hasPreviousLesson !== undefined ? hasPreviousLesson : Boolean(onPreviousLesson);
  const canGoNext = hasNextLesson !== undefined ? hasNextLesson : Boolean(onNextLesson);

  const handleDownload = async () => {
    if (!token) {
      setDownloadError("Please log in to download lessons.");
      return;
    }
    if (!canDownload) return;

    setIsDownloading(true);
    setDownloadError("");
    setDownloadNotice("");

    try {
      const result = await downloadLesson(lesson.id, token, {
        filename: lesson.title,
        courseId,
      });
      setUsage(result.usage);
      setDownloadNotice(
        result.duplicate
          ? `Download started for "${lesson.title}". (Already downloaded today; quota not consumed).`
          : `Download started for "${lesson.title}".`,
      );
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : "Unable to download this lesson.");
    } finally {
      setIsDownloading(false);
    }
  };

  const remainingQuotaText = usage
    ? usage.remaining === null
      ? "Unlimited remaining"
      : `${usage.remaining} remaining today`
    : null;

  return (
    <div className="video-page-container">
      <header className="video-page-header">
        <p className="muted course-crumb">{courseTitle}</p>
        <h2>{lesson.title}</h2>
      </header>

      <section className="video-player-wrapper">
        {actionType === "hosted-video" && lesson.videoUrl ? (
          <VideoPlayer
            key={lesson.id}
            src={lesson.videoUrl}
            title={lesson.title}
            expectedDurationSeconds={lesson.durationSec}
            qualities={lesson.qualities}
            previewThumbnailUrlTemplate={lesson.previewThumbnailUrlTemplate}
            hasStaticThumbnails={lesson.hasStaticThumbnails}
            startAt={startAt}
            completed={isLessonCompleted}
            onProgress={(sec) => onProgress?.(sec)}
            onDurationChange={() => undefined}
            onEnded={() => onLessonComplete?.(lesson.id)}
            onPrevious={onPreviousLesson}
            hasPrevious={canGoPrevious}
            onNext={onNextLesson}
            hasNext={canGoNext}
          />
        ) : actionType === "youtube-video" && lesson.youtubeVideoId && isMatchingYouTube ? (
          <YouTubePlayer
            key={lesson.id}
            videoId={lesson.youtubeVideoId}
            title={lesson.title}
            startAt={startAt}
            onProgress={(sec) => onProgress?.(sec)}
            onDurationChange={() => undefined}
            onEnded={() => onLessonComplete?.(lesson.id)}
            onNext={onNextLesson}
          />
        ) : (
          <div className="player-placeholder">
            <p>No video player configured for this lesson.</p>
          </div>
        )}
      </section>

      <section className="video-page-actions panel">
        <div className="download-quota-bar">
          <span className="plan-badge">Plan: {usage?.plan || userPlan}</span>
          {remainingQuotaText && (
            <span className="quota-badge">{remainingQuotaText}</span>
          )}
        </div>

        <div className="download-action-row">
          {canDownload ? (
            <button
              className="continue-button lesson-download-btn available"
              disabled={isDownloading || (usage?.remaining === 0)}
              onClick={() => void handleDownload()}
            >
              {isDownloading ? "⏳ Downloading..." : "⬇ Download Video"}
            </button>
          ) : actionType === "youtube-video" && isMatchingYouTube ? (
            <div className="youtube-download-notice">
              <span className="muted">
                ⚠️ YouTube Stream: Instructor has not provided an offline MP4 download file.
              </span>
            </div>
          ) : (
            <div className="download-notice">
              <span className="muted">{unavailableReason ?? "Download unavailable"}</span>
            </div>
          )}
        </div>

        {downloadNotice && <p className="success-banner" role="status">{downloadNotice}</p>}
        {downloadError && <p className="error-banner" role="alert">{downloadError}</p>}
      </section>

      {token && userId && userEmail && (
        <section className="video-page-comments">
          <LessonComments
            lessonId={lesson.id}
            courseId={courseId}
            token={token}
            userId={userId}
            email={userEmail}
            userRole={userRole}
          />
        </section>
      )}
    </div>
  );
}
