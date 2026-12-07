import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../services/api";

export const NOTIFICATION_REFRESH_EVENT = "vidora:notifications-refresh";

export function dispatchNotificationRefresh(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(NOTIFICATION_REFRESH_EVENT));
  }
}

export function isCurrentNotificationRequest(requestVersion: number, latestVersion: number): boolean {
  return requestVersion === latestVersion;
}

export type NotificationItem = {
  id: string;
  type?: "MENTION" | "REPLY";
  isRead?: boolean;
  readAt?: string | null;
  createdAt: string;
  commentId: string | null;
  comment: string;
  commentCreatedAt?: string;
  lesson: {
    id: string;
    title: string;
    course?: { id: string; title: string } | null;
  } | null;
  author: { id: string; name: string; username: string; avatarUrl?: string | null };
  parentCommentId?: string | null;
  /** Marks relation-backed compatibility rows; never returned by the persisted feed. */
  isLegacy?: boolean;
};

export type NotificationNavigationTarget = {
  notificationId: string;
  courseId?: string | null;
  lessonId: string;
  commentId: string | null;
  parentCommentId?: string | null;
};

type NotificationsResponse = {
  data: NotificationItem[];
  nextCursor?: string | null;
  hasMore?: boolean;
  totalUnread?: number;
};

export function normalizeLegacyNotifications(
  filter: "ALL" | "MENTION" | "REPLY",
  repliesData: NotificationItem[] = [],
  mentionsData: NotificationItem[] = [],
): NotificationItem[] {
  const taggedReplies = repliesData.map((item) => ({
    ...item,
    type: "REPLY" as const,
    isLegacy: true,
    // Legacy relation rows have no read state; show them as historical/read so
    // they cannot inflate the persisted unread count.
    isRead: item.isRead ?? true,
    readAt: item.readAt ?? item.createdAt,
  }));
  const taggedMentions = mentionsData.map((item) => ({
    ...item,
    type: "MENTION" as const,
    isLegacy: true,
    isRead: item.isRead ?? true,
    readAt: item.readAt ?? item.createdAt,
  }));
  if (filter === "REPLY") return taggedReplies;
  if (filter === "MENTION") return taggedMentions;

  const deduped = new Map<string, NotificationItem>();
  for (const item of [...taggedReplies, ...taggedMentions]) {
    deduped.set(`${item.type}:${item.commentId ?? item.id}`, item);
  }
  return [...deduped.values()].sort(
    (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
  );
}

export function mergeNotificationItems(
  persistedItems: NotificationItem[],
  legacyItems: NotificationItem[],
): NotificationItem[] {
  const byEvent = new Map<string, NotificationItem>();
  const eventKey = (item: NotificationItem) => `${item.type ?? ""}:${item.commentId ?? item.id}`;

  for (const item of legacyItems) byEvent.set(eventKey(item), { ...item, isLegacy: true });
  // Persisted rows carry the authoritative read state and idempotent ID.
  for (const item of persistedItems) byEvent.set(eventKey(item), { ...item, isLegacy: false });

  return [...byEvent.values()].sort(
    (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
  );
}

export function formatNotificationContextText(item: Pick<NotificationItem, "type" | "parentCommentId">): string {
  if (item.type === "REPLY") {
    return item.parentCommentId ? "replied in a comment thread:" : "replied to your comment:";
  }
  return item.parentCommentId ? "mentioned you in a reply:" : "mentioned you in a comment:";
}

export function formatNotificationLocationLabel(lesson: NotificationItem["lesson"]): string {
  if (!lesson) return "";
  return lesson.course?.title ? `${lesson.course.title} · ${lesson.title}` : lesson.title;
}

export default function MentionNotifications({
  token,
  onNavigate,
}: {
  token?: string;
  onNavigate?: (target: NotificationNavigationTarget) => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [filter, setFilter] = useState<"ALL" | "MENTION" | "REPLY">("ALL");
  const requestVersionRef = useRef(0);
  const unreadCountRequestVersionRef = useRef(0);

  // Fetch initial unread count
  const refreshUnreadCount = useCallback(async () => {
    if (!token) return;
    const requestVersion = ++unreadCountRequestVersionRef.current;
    try {
      const response = (await apiFetch("/notifications/unread-count", token)) as { count?: number; data?: { unreadCount: number } };
      const count = typeof response.count === "number" ? response.count : response.data?.unreadCount ?? 0;
      if (isCurrentNotificationRequest(requestVersion, unreadCountRequestVersionRef.current)) {
        setUnreadCount(count);
      }
    } catch {
      // Non-critical, ignore
    }
  }, [token]);

  const loadNotifications = useCallback(
    async (reset = true, cursorToUse?: string, silent = false) => {
      if (!token) return;
      const requestVersion = ++requestVersionRef.current;
      if (reset) {
        if (!silent) setLoading(true);
      } else {
        setLoadingMore(true);
      }
      if (!silent) setError("");
      try {
        const queryParams = new URLSearchParams({
          type: filter,
          limit: "15",
          ...(cursorToUse ? { cursor: cursorToUse } : {}),
        });

        let response: NotificationsResponse;
        let primaryError: unknown;
        try {
          response = (await apiFetch(`/notifications?${queryParams.toString()}`, token)) as NotificationsResponse;
        } catch (cause) {
          if (cursorToUse) throw cause;
          primaryError = cause;
          response = { data: [], hasMore: false, nextCursor: null };
        }

        // The comment relation feeds cover approved events created before the
        // persisted notification outbox existed. Merge them even when the new
        // endpoint succeeds with an empty or partial feed.
        if (!cursorToUse) {
          const [repliesRes, mentionsRes] = await Promise.allSettled([
            filter === "MENTION"
              ? Promise.resolve({ data: [] as NotificationItem[] })
              : apiFetch("/notifications/replies", token) as Promise<{ data?: NotificationItem[] }>,
            filter === "REPLY"
              ? Promise.resolve({ data: [] as NotificationItem[] })
              : apiFetch("/notifications/mentions", token) as Promise<{ data?: NotificationItem[] }>,
          ]);
          const replies = repliesRes.status === "fulfilled" ? repliesRes.value.data ?? [] : [];
          const mentions = mentionsRes.status === "fulfilled" ? mentionsRes.value.data ?? [] : [];
          const legacyItems = normalizeLegacyNotifications(filter, replies, mentions);
          if (primaryError && legacyItems.length === 0) throw primaryError;
          response = {
            ...response,
            data: mergeNotificationItems(response.data ?? [], legacyItems),
          };
        }

        if (requestVersion !== requestVersionRef.current) return;

        const newItems = response.data ?? [];
        if (reset) {
          setItems(newItems);
        } else {
          setItems((prev) => mergeNotificationItems(
            [...prev.filter((entry) => !entry.isLegacy), ...newItems.filter((entry) => !entry.isLegacy)],
            [...prev.filter((entry) => entry.isLegacy), ...newItems.filter((entry) => entry.isLegacy)],
          ));
        }
        setNextCursor(response.nextCursor ?? null);
        setHasMore(Boolean(response.hasMore));
      } catch (cause) {
        if (requestVersion === requestVersionRef.current && !silent) {
          setError(cause instanceof Error ? cause.message : "Unable to load notifications.");
        }
      } finally {
        if (requestVersion === requestVersionRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [filter, token],
  );

  useEffect(() => {
    if (!token) {
      requestVersionRef.current += 1;
      unreadCountRequestVersionRef.current += 1;
      setItems([]);
      setUnreadCount(0);
      setNextCursor(null);
      setHasMore(false);
      return;
    }

    const syncNotifications = () => {
      void refreshUnreadCount();
      if (open) void loadNotifications(true, undefined, true);
    };

    const handleVisibilityChange = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        syncNotifications();
      }
    };

    void refreshUnreadCount();
    const timer = window.setInterval(syncNotifications, 30_000);
    window.addEventListener("focus", syncNotifications);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener(NOTIFICATION_REFRESH_EVENT, syncNotifications);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", syncNotifications);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener(NOTIFICATION_REFRESH_EVENT, syncNotifications);
    };
  }, [loadNotifications, open, refreshUnreadCount, token]);

  const toggle = () => {
    setOpen((current) => !current);
    setError("");
  };

  useEffect(() => {
    if (open && token) {
      setItems([]);
      setNextCursor(null);
      setHasMore(false);
      void loadNotifications(true);
    }
  }, [filter, loadNotifications, open, token]);

  useEffect(() => {
    if (!open || !token) return;
    let active = true;
    let timer: number;
    const refreshPanel = async () => {
      await Promise.all([
        loadNotifications(true, undefined, true),
        refreshUnreadCount(),
      ]);
      if (active) timer = window.setTimeout(() => void refreshPanel(), 15_000);
    };
    timer = window.setTimeout(() => void refreshPanel(), 15_000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [loadNotifications, open, refreshUnreadCount, token]);

  const markOneAsRead = async (id: string) => {
    if (!token) return;
    const wasUnread = items.some((item) => item.id === id && item.isRead === false);
    try {
      await apiFetch(`/notifications/${encodeURIComponent(id)}/read`, token, { method: "PATCH" });
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, isRead: true, readAt: new Date().toISOString() } : item)),
      );
      if (wasUnread) {
        setUnreadCount((c) => Math.max(0, c - 1));
      }
      void refreshUnreadCount();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to mark notification as read.");
    }
  };

  const markAllAsRead = async () => {
    if (!token) return;
    try {
      await apiFetch("/notifications/read-all", token, { method: "PATCH" });
      setItems((prev) =>
        prev.map((item) => ({ ...item, isRead: true, readAt: new Date().toISOString() })),
      );
      setUnreadCount(0);
      void refreshUnreadCount();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to mark all notifications as read.");
    }
  };

  const handleOpenNotificationTarget = async (item: NotificationItem) => {
    if (!item.lesson) return;
    setOpen(false);
    if (item.isRead === false) {
      void markOneAsRead(item.id);
    }
    if (onNavigate) {
      await onNavigate({
        notificationId: item.id,
        courseId: item.lesson.course?.id ?? null,
        lessonId: item.lesson.id,
        commentId: item.commentId,
        parentCommentId: item.parentCommentId ?? null,
      });
    }
  };

  return (
    <div className="mention-notifications" style={{ position: "relative" }}>
      <button
        type="button"
        className="notification"
        aria-label="Notifications"
        aria-expanded={open}
        onClick={() => void toggle()}
        style={{ position: "relative" }}
      >
        🔔
        {unreadCount > 0 && (
          <span
            className="notification-badge"
            aria-label={`${unreadCount} unread notifications`}
            style={{
              position: "absolute",
              top: -2,
              right: -4,
              background: "var(--accent, #6366f1)",
              color: "#fff",
              fontSize: 10,
              padding: "1px 6px",
              borderRadius: "10px",
              fontWeight: "bold",
              boxShadow: "0 2px 5px rgba(0,0,0,0.2)",
            }}
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <section
          className="panel notification-popover"
          aria-label="Notifications Panel"
          style={{
            position: "absolute",
            zIndex: 30,
            right: 0,
            top: "calc(100% + 8px)",
            width: "min(390px, 94vw)",
            maxHeight: 460,
            overflowY: "auto",
            borderRadius: 16,
            padding: 16,
          }}
        >
          {/* Header */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Notifications</h3>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                aria-label="Refresh notifications"
                onClick={() => {
                  void Promise.all([loadNotifications(true), refreshUnreadCount()]);
                }}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--muted)",
                  fontSize: 12,
                  cursor: "pointer",
                  padding: "4px 8px",
                  borderRadius: 6,
                  fontWeight: 500,
                }}
              >
                ↻ Refresh
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllAsRead()}
                  style={{
                    background: "transparent",
                    border: "none",
                    color: "var(--accent, #6366f1)",
                    fontSize: 12,
                    cursor: "pointer",
                    padding: "4px 8px",
                    borderRadius: 6,
                    fontWeight: 500,
                  }}
                >
                  Mark all read
                </button>
              )}
            </div>
          </div>

          {/* Filter Bar */}
          <div role="tablist" aria-label="Notification filters" style={{ display: "flex", gap: 6, marginBottom: 12, borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
            {(["ALL", "REPLY", "MENTION"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={filter === t}
                style={{
                  padding: "4px 10px",
                  fontSize: 12,
                  borderRadius: 6,
                  border: "1px solid",
                  borderColor: filter === t ? "var(--accent, #6366f1)" : "var(--border)",
                  background: filter === t ? "var(--accent, #6366f1)" : "var(--panel2)",
                  color: filter === t ? "#fff" : "inherit",
                  cursor: "pointer",
                  fontWeight: filter === t ? 600 : 400,
                }}
                onClick={() => setFilter(t)}
              >
                {t === "ALL" ? "All" : t === "REPLY" ? "Replies" : "Mentions"}
              </button>
            ))}
          </div>

          {loading && <p role="status" style={{ textAlign: "center", color: "var(--muted)", margin: "16px 0" }}>Loading notifications…</p>}
          {error && <p role="alert" style={{ color: "#ef4444", fontSize: 13 }}>{error}</p>}
          {!token && <p style={{ fontSize: 13 }}>Log in to view your notifications.</p>}
          {token && !loading && !error && items.length === 0 && (
            <div className="notifications-empty" role="status">
              <span className="notifications-empty-icon" aria-hidden="true">✦</span>
              <strong>{filter === "REPLY" ? "No reply notifications yet" : filter === "MENTION" ? "No mentions yet" : "You’re all caught up"}</strong>
              <p>{filter === "REPLY"
                ? "Replies from other learners appear here after approval. Your own replies don’t create notifications."
                : filter === "MENTION"
                  ? "When another learner mentions you in an approved comment, it will appear here."
                  : "When another learner replies to your comment or mentions you, you’ll see it here."}</p>
            </div>
          )}

          {/* Notification List */}
          <div style={{ display: "grid", gap: 8 }}>
            {items.map((item) => {
              const isUnread = item.isRead === false;
              const locationLabel = formatNotificationLocationLabel(item.lesson);
              return (
                <article
                  key={item.id}
                  className={`notification-card${isUnread ? " is-unread" : ""}`}
                  style={{
                    position: "relative",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 10,
                          textTransform: "uppercase",
                          padding: "1px 6px",
                          borderRadius: 4,
                          fontWeight: 700,
                          background: item.type === "REPLY" ? "rgba(59, 130, 246, 0.2)" : "rgba(168, 85, 247, 0.2)",
                          color: item.type === "REPLY" ? "#2563eb" : "#9333ea",
                        }}
                      >
                        {item.type === "REPLY" ? "Reply" : "Mention"}
                      </span>
                      {isUnread && (
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: "50%",
                            background: "var(--accent, #6366f1)",
                            display: "inline-block",
                          }}
                          title="Unread"
                        />
                      )}
                    </div>
                    {isUnread && (
                      <button
                        type="button"
                        onClick={() => void markOneAsRead(item.id)}
                        style={{
                          background: "none",
                          border: "none",
                          color: "var(--muted)",
                          fontSize: 11,
                          cursor: "pointer",
                          padding: 2,
                        }}
                        title="Mark as read"
                      >
                        ✓ Mark read
                      </button>
                    )}
                  </div>

                  <div style={{ marginTop: 4, fontSize: 13 }}>
                    <strong>{item.author.name}</strong> <small style={{ color: "var(--muted)" }}>@{item.author.username}</small>{" "}
                    {formatNotificationContextText(item)}
                  </div>

                  <p style={{ margin: "4px 0", fontSize: 13, color: "var(--text)" }}>
                    {item.comment.length > 180 ? `${item.comment.slice(0, 180)}…` : item.comment}
                  </p>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6, fontSize: 11, color: "var(--muted)", gap: 8 }}>
                    {item.lesson ? (
                      <a
                        href={item.lesson.course?.id
                          ? `/?course=${encodeURIComponent(item.lesson.course.id)}&lesson=${encodeURIComponent(item.lesson.id)}#comment-${encodeURIComponent(item.commentId ?? "")}`
                          : `#lesson-${item.lesson.id}`}
                        className="notification-nav-link"
                        style={{ color: "var(--accent, #6366f1)", textDecoration: "none", fontWeight: 500 }}
                        onClick={(event) => {
                          if (onNavigate && item.lesson?.course?.id) {
                            event.preventDefault();
                          }
                          void handleOpenNotificationTarget(item);
                        }}
                      >
                        {locationLabel} →
                      </a>
                    ) : (
                      <span />
                    )}
                    <time dateTime={item.createdAt}>
                      {new Date(item.createdAt).toLocaleDateString()} {new Date(item.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </time>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Load More Pagination Button */}
          {hasMore && nextCursor && (
            <div style={{ textAlign: "center", marginTop: 12 }}>
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadNotifications(false, nextCursor)}
                style={{
                  width: "100%",
                  padding: "8px 12px",
                  fontSize: 12,
                  background: "var(--panel2)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  color: "var(--text)",
                  cursor: "pointer",
                }}
              >
                {loadingMore ? "Loading more…" : "Load more notifications"}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
