import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../services/api";
import { formatISTDateTime } from "../services/dateTimeFormat";

export type DownloadStatus = "AUTHORIZED" | "STREAMING" | "COMPLETED" | "FAILED" | "EXPIRED";

const DOWNLOAD_AUTH_WINDOW_MS = 5 * 60_000;
const IN_PROGRESS_POLL_MS = 1_000;
const MAX_IN_PROGRESS_POLLS = 25;

export function formatDownloadStatus(status: unknown, createdAt?: string): string {
  switch (status) {
    case "AUTHORIZED":
      return createdAt && Date.now() - new Date(createdAt).getTime() > DOWNLOAD_AUTH_WINDOW_MS ? "Link expired" : "Ready to download";
    case "STREAMING": return "Downloading";
    case "COMPLETED": return "Completed";
    case "FAILED": return "Failed";
    case "EXPIRED": return "Link expired";
    default: return "Status unavailable";
  }
}

export function hasPendingDownloadStatus(records: ReadonlyArray<{ status: unknown; createdAt?: string }>, now = Date.now()): boolean {
  return records.some((record) => {
    if (record.status === "STREAMING") return true;
    if (record.status !== "AUTHORIZED") return false;
    if (!record.createdAt) return true;
    return now - new Date(record.createdAt).getTime() <= DOWNLOAD_AUTH_WINDOW_MS;
  });
}

type DownloadRecord = {
  id: string;
  createdAt: string;
  status: DownloadStatus | string;
  plan: string;
  fileSizeBytes: number | null;
  lesson: { id: string; title: string; course: { title: string; thumbnail: string | null } };
};

export default function DownloadHistory({ token, refreshKey = 0 }: { token: string; refreshKey?: number }) {
  const [records, setRecords] = useState<DownloadRecord[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadMoreError, setLoadMoreError] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadedTokenRef = useRef<string>("");

  useEffect(() => {
    let active = true;
    let pollTimer: number | undefined;
    let polls = 0;
    const isAccountSwitch = loadedTokenRef.current !== token;
    loadedTokenRef.current = token;
    if (isAccountSwitch) {
      setRecords([]);
      setNextCursor(null);
    }
    setError("");
    setLoading(true);

    const fetchPage = async () => {
      try {
        const response = await apiFetch("/downloads/history?limit=50", token);
        if (!active) return;
        const page = (response as { data: { items: DownloadRecord[]; nextCursor: string | null } }).data;
        setRecords(page.items);
        setNextCursor(page.nextCursor);
        setError("");
        if (hasPendingDownloadStatus(page.items) && polls < MAX_IN_PROGRESS_POLLS) {
          polls += 1;
          pollTimer = window.setTimeout(() => {
            if (active) void fetchPage();
          }, IN_PROGRESS_POLL_MS);
        }
      } catch (cause: unknown) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load download history.");
      } finally {
        if (active) setLoading(false);
      }
    };

    void fetchPage();
    return () => {
      active = false;
      if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    };
  }, [token, refreshKey]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError("");
    try {
      const response = await apiFetch(`/downloads/history?limit=50&cursor=${encodeURIComponent(nextCursor)}`, token) as {
        data: { items: DownloadRecord[]; nextCursor: string | null };
      };
      setRecords((current) => {
        const existing = new Set(current.map(({ id }) => id));
        return [...current, ...response.data.items.filter(({ id }) => !existing.has(id))];
      });
      setNextCursor(response.data.nextCursor);
    } catch (cause) {
      setLoadMoreError(cause instanceof Error ? cause.message : "Unable to load more download history.");
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section className="panel download-history-panel">
      <div className="section-heading download-history-heading">
        <div><span className="downloads-kicker">YOUR OFFLINE LIBRARY</span><h2>Download history</h2></div>
        <p>See what you saved and when it was downloaded.</p>
      </div>
      {error && <p role="alert">{error}</p>}
      {loading && records.length === 0 && <p role="status" className="muted">Loading download history…</p>}
      {!loading && !error && records.length === 0 && <div className="download-history-empty"><span aria-hidden="true">↓</span><p>No downloads yet. Downloadable lessons will appear here.</p></div>}
      <div className="download-history-list">
        {records.map((record) => <article className="download-history-item" key={record.id}>
          {record.lesson.course.thumbnail
            ? <img className="download-history-thumbnail" src={record.lesson.course.thumbnail} alt="" loading="lazy" />
            : <span className="download-history-thumbnail download-history-placeholder" aria-hidden="true">▶</span>}
          <div className="download-history-content">
            <strong>{record.lesson.title}</strong>
            <p>{record.lesson.course.title}</p>
            <div className="download-history-meta">
              <span className={`download-status-pill download-status-${String(record.status).toLowerCase()}`}>{formatDownloadStatus(record.status, record.createdAt)}</span>
              <time dateTime={record.createdAt}>{formatISTDateTime(record.createdAt)}</time>
              <span>{record.plan} plan</span>
              <span>{record.fileSizeBytes === null ? "File size unavailable" : `${(record.fileSizeBytes / 1024 / 1024).toFixed(1)} MB`}</span>
            </div>
          </div>
        </article>)}
      </div>
      {loadMoreError && <p role="alert">{loadMoreError}</p>}
      {nextCursor && <button type="button" className="continue-button download-history-load-more" onClick={() => void loadMore()} disabled={loadingMore}>
        {loadingMore ? "Loading more downloads…" : "Load more downloads"}
      </button>}
    </section>
  );
}
