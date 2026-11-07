const DEFAULT_COMPLETION_THRESHOLD_PERCENT = 90;
const MAX_CHECKPOINT_GAP_MS = 20_000;
const MAX_PLAYBACK_RATE = 2.5;
const SEEK_TOLERANCE_SECONDS = 2;
const CHECKPOINT_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_CHECKPOINTS = 50_000;

type WatchedInterval = [start: number, end: number];
type PlaybackCheckpoint = {
  lastPosition: number;
  lastUpdatedAt: number;
  intervals: WatchedInterval[];
};

function mergeInterval(intervals: WatchedInterval[], start: number, end: number): WatchedInterval[] {
  const sorted = [...intervals, [start, end] as WatchedInterval].sort((left, right) => left[0] - right[0]);
  const merged: WatchedInterval[] = [];
  for (const interval of sorted) {
    const previous = merged[merged.length - 1];
    if (!previous || interval[0] > previous[1]) merged.push([...interval]);
    else previous[1] = Math.max(previous[1], interval[1]);
  }
  return merged;
}

function coveredSeconds(intervals: WatchedInterval[]): number {
  return intervals.reduce((total, [start, end]) => total + Math.max(0, end - start), 0);
}

export function getLessonCompletionThresholdPercent(
  configuredValue = process.env.LESSON_COMPLETION_THRESHOLD_PERCENT,
): number {
  const parsed = Number(configuredValue);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 100
    ? parsed
    : DEFAULT_COMPLETION_THRESHOLD_PERCENT;
}

export function hasReachedLessonCompletionThreshold(
  watchedSeconds: number,
  durationSeconds: number,
  thresholdPercent = getLessonCompletionThresholdPercent(),
): boolean {
  return Number.isFinite(durationSeconds) && durationSeconds > 0 &&
    Number.isFinite(watchedSeconds) && watchedSeconds >= durationSeconds * thresholdPercent / 100;
}

/**
 * Tracks plausibly watched media intervals without changing the persisted progress schema.
 * Large seeks, backwards seeks, and long gaps reset the playback checkpoint and earn no coverage.
 */
export class LessonProgressCoverageTracker {
  private readonly checkpoints = new Map<string, PlaybackCheckpoint>();

  record(
    userId: string,
    lessonId: string,
    positionSeconds: number,
    durationSeconds: number,
    now = Date.now(),
  ): number {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !Number.isFinite(positionSeconds)) return 0;

    this.removeExpired(now);
    const key = `${userId}\u0000${lessonId}`;
    const position = Math.max(0, Math.min(positionSeconds, durationSeconds));
    const current = this.checkpoints.get(key);
    let intervals = current?.intervals ?? [];

    if (current) {
      const elapsedMs = now - current.lastUpdatedAt;
      const positionDelta = position - current.lastPosition;
      const plausibleAdvance = elapsedMs > 0 &&
        elapsedMs <= MAX_CHECKPOINT_GAP_MS &&
        positionDelta > 0 &&
        positionDelta <= elapsedMs / 1_000 * MAX_PLAYBACK_RATE + SEEK_TOLERANCE_SECONDS;
      if (plausibleAdvance) intervals = mergeInterval(intervals, current.lastPosition, position);
    }

    this.checkpoints.delete(key);
    this.checkpoints.set(key, { lastPosition: position, lastUpdatedAt: now, intervals });
    while (this.checkpoints.size > MAX_CHECKPOINTS) {
      const oldestKey = this.checkpoints.keys().next().value;
      if (oldestKey === undefined) break;
      this.checkpoints.delete(oldestKey);
    }

    return Math.min(durationSeconds, coveredSeconds(intervals));
  }

  private removeExpired(now: number): void {
    for (const [key, checkpoint] of this.checkpoints) {
      if (now - checkpoint.lastUpdatedAt > CHECKPOINT_TTL_MS) this.checkpoints.delete(key);
    }
  }
}

export const lessonProgressCoverage = new LessonProgressCoverageTracker();
