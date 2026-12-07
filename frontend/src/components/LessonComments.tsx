import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "../services/api";
import {
  defaultCommentTranslationLanguages,
  getPreferredCommentLanguage,
  type CommentTranslationLanguage,
} from "../services/commentLanguages";
import { normalizeCommentLanguage, resolveSubmittedCommentLanguage } from "./comments/commentLanguage";
import { loadTurnstileWidget } from "./comments/commentCaptcha";
import CommentMentionSuggestions from "./comments/CommentMentionSuggestions";
import {
  createMentionSearchSequence,
  requestMentionSuggestions,
  type MentionSuggestion,
} from "./comments/commentMentionAutocomplete";
import CommentTranslationControl from "./comments/CommentTranslationControl";
import { getCommentTargetId } from "./comments/notificationNavigation";
import { dispatchNotificationRefresh } from "./MentionNotifications";
import {
  canInteractWithComment,
  extractMentionQueryAtCursor,
  replaceMentionQueryAtCursor,
  tokenizeVerifiedMentions,
  type CommentMentionEntry,
} from "./comments/commentMentions";
import {
  buildTranslationCacheKey,
  formatTranslationSourceLabel,
  hasTranslatableText,
  isSameTranslationLanguage,
  runDeduplicatedTranslationRequest,
} from "./comments/commentTranslation";
import { COMMENT_EMOJIS, insertTextAtSelection } from "./comments/commentComposer";
import {
  computeOptimisticReaction,
  formatReactionAriaLabel,
  getReportReasonLabel,
  isUserModerator,
  type ReportReason,
  shouldShowReportButton,
} from "./comments/commentReactions";

type LessonComment = {
  id: string;
  content: string;
  language: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  userId: string;
  parentId: string | null;
  revisionVersion: number;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  likes: number;
  dislikes: number;
  myReaction: "LIKE" | "DISLIKE" | null;
  hasReported?: boolean;
  mentions?: CommentMentionEntry[];
  user: { id: string; name: string; username: string; avatarUrl: string | null; location: string | null };
  lesson?: { id: string; title: string; course: { title: string } };
};

type Report = {
  id: string;
  reason: ReportReason;
  details: string | null;
  status: string;
  createdAt: string;
  reporter: { username: string };
  comment: { id: string; content: string; parentId: string | null; lesson: { id: string; title: string; course: { id: string; title: string } } | null };
};

type CommentHistory = {
  revisions: Array<{ content: string; language: string; createdAt: string; editor: { name: string; username: string } }>;
  moderationActions: Array<{ action: string; reason: string | null; createdAt: string; actor: { name: string } }>;
  reports: Array<{ reason: string; details: string | null; status: string; createdAt: string; reviewedAt: string | null }>;
  nextCursor?: string | null;
  hasMore?: boolean;
  limit?: number;
};

type CommentTranslation = {
  translatedText: string;
  sourceLanguage: string;
  targetLanguage: string;
  detectedLanguage?: string;
};

type MentionUser = MentionSuggestion;

// ─── Accessible Report Modal ────────────────────────────────────────────────

interface ReportModalProps {
  commentId: string;
  targetType: "comment" | "reply";
  onClose: () => void;
  onSuccess: (commentId: string) => void;
  token: string;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

export function ReportModal({
  commentId,
  targetType,
  onClose,
  onSuccess,
  token,
  triggerRef,
}: ReportModalProps) {
  const [reason, setReason] = useState("SPAM");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFocusRef = useRef<HTMLSelectElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const submitBtnRef = useRef<HTMLButtonElement>(null);
  const submitInFlightRef = useRef(false);

  // Focus initial element on open
  useEffect(() => {
    firstFocusRef.current?.focus();
  }, []);

  // Escape key handler
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, triggerRef]);

  // Focus trap inside modal
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Tab") return;

      const focusableElements = dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusableElements.length === 0) return;

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      if (event.shiftKey) {
        if (document.activeElement === firstElement) {
          event.preventDefault();
          lastElement.focus();
        }
      } else {
        if (document.activeElement === lastElement) {
          event.preventDefault();
          firstElement.focus();
        }
      }
    };

    dialog.addEventListener("keydown", handleKeyDown);
    return () => dialog.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/comments/${encodeURIComponent(commentId)}/report`, token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, details: details.trim() || undefined }),
      });
      onSuccess(commentId);
      triggerRef.current?.focus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to report comment.");
    } finally {
      submitInFlightRef.current = false;
      setBusy(false);
    }
  };

  const handleCancel = () => {
    onClose();
    triggerRef.current?.focus();
  };

  const labelId = `report-modal-label-${commentId}`;

  const modalContent = (
    <div
      className="report-modal-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(0, 0, 0, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) handleCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        style={{
          background: "var(--panel, #ffffff)",
          color: "var(--text, #0f172a)",
          borderRadius: 12,
          padding: "24px 28px",
          maxWidth: 440,
          width: "100%",
          boxShadow: "0 10px 30px rgba(0, 0, 0, 0.25)",
          display: "flex",
          flexDirection: "column",
          gap: 16,
          boxSizing: "border-box",
        }}
      >
        <h2 id={labelId} style={{ margin: 0, fontSize: "1.2rem", fontWeight: 600 }}>
          Report {targetType}
        </h2>
        {error && (
          <p role="alert" style={{ color: "var(--error, #ef4444)", margin: 0, fontSize: 14 }}>
            {error}
          </p>
        )}
        <form onSubmit={(event) => void handleSubmit(event)} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <label htmlFor={`report-reason-select-${commentId}`} style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 500 }}>
            Why are you reporting this {targetType}?
            <select
              id={`report-reason-select-${commentId}`}
              ref={firstFocusRef}
              value={reason}
              required
              onChange={(event) => setReason(event.target.value)}
              disabled={busy}
              style={{
                padding: "10px 12px",
                borderRadius: 8,
                border: "1px solid var(--border, #cbd5e1)",
                background: "var(--panel2, #f8fafc)",
                color: "var(--text, #0f172a)",
                fontSize: 14,
                minHeight: 44,
              }}
            >
              <option value="SPAM">Spam</option>
              <option value="HARASSMENT">Harassment or bullying</option>
              <option value="HATE_SPEECH">Hate speech</option>
              <option value="OFFENSIVE">Inappropriate or abusive content</option>
              <option value="IMPERSONATION">Impersonation</option>
              <option value="MISINFORMATION">Misinformation</option>
              <option value="OTHER">Other</option>
            </select>
          </label>

          <label htmlFor={`report-details-textarea-${commentId}`} style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 500 }}>
            {reason === "OTHER" ? "Explain why you are reporting this content (optional)" : "Additional details (optional)"}
            <textarea
              id={`report-details-textarea-${commentId}`}
              value={details}
              maxLength={500}
              rows={3}
              onChange={(event) => setDetails(event.target.value)}
              disabled={busy}
              placeholder="Provide additional context…"
              style={{
                padding: "10px 12px",
                borderRadius: 8,
                border: "1px solid var(--border, #cbd5e1)",
                background: "var(--panel2, #f8fafc)",
                color: "var(--text, #0f172a)",
                fontSize: 14,
                resize: "vertical",
              }}
            />
          </label>

          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 4 }}>
            <button
              ref={cancelBtnRef}
              type="button"
              disabled={busy}
              onClick={handleCancel}
              style={{
                minHeight: 44,
                padding: "0 18px",
                borderRadius: 8,
                border: "1px solid var(--border, #cbd5e1)",
                background: "transparent",
                color: "var(--text, #0f172a)",
                cursor: "pointer",
                fontSize: 14,
              }}
            >
              Cancel
            </button>
            <button
              ref={submitBtnRef}
              type="submit"
              disabled={busy}
              style={{
                minHeight: 44,
                padding: "0 18px",
                borderRadius: 8,
                border: "none",
                background: "var(--accent, #6366f1)",
                color: "#ffffff",
                fontWeight: 600,
                cursor: busy ? "not-allowed" : "pointer",
                fontSize: 14,
              }}
            >
              {busy ? "Sending…" : "Send report"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : modalContent;
}

// ─── Accessible Confirm Dialog ──────────────────────────────────────────────

interface ConfirmDialogProps {
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  message,
  confirmLabel = "Confirm",
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    confirmBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onCancel]);

  const dialogContent = (
    <div
      className="confirm-dialog-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1100,
        background: "rgba(0, 0, 0, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label="Confirmation required"
        style={{
          background: "var(--panel, #ffffff)",
          color: "var(--text, #0f172a)",
          borderRadius: 12,
          padding: "24px 28px",
          maxWidth: 400,
          width: "100%",
          boxShadow: "0 10px 30px rgba(0, 0, 0, 0.25)",
          display: "flex",
          flexDirection: "column",
          gap: 16,
          boxSizing: "border-box",
        }}
      >
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>{message}</p>
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={onCancel}
            style={{
              minHeight: 44,
              padding: "0 18px",
              borderRadius: 8,
              border: "1px solid var(--border, #cbd5e1)",
              background: "transparent",
              color: "var(--text, #0f172a)",
              cursor: "pointer",
              fontSize: 14,
            }}
          >
            Cancel
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            onClick={onConfirm}
            style={{
              minHeight: 44,
              padding: "0 18px",
              borderRadius: 8,
              border: "none",
              background: danger ? "var(--error, #ef4444)" : "var(--accent, #6366f1)",
              color: "#ffffff",
              fontWeight: 600,
              cursor: "pointer",
              fontSize: 14,
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(dialogContent, document.body) : dialogContent;
}

// ─── Main LessonComments Component ──────────────────────────────────────────

export default function LessonComments({
  lessonId, courseId, token, userId, email, userRole,
}: { lessonId: string; courseId: string; token: string; userId: string; email: string; userRole?: "USER" | "ADMIN" | null }) {
  const [comments, setComments] = useState<LessonComment[]>([]);
  const [draft, setDraft] = useState("");
  const [language, setLanguage] = useState("en");
  const [sort, setSort] = useState("newest");
  const [commentPagination, setCommentPagination] = useState<{ nextCursor: string | null; hasMore: boolean } | null>(null);
  const [loadingMoreComments, setLoadingMoreComments] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [translationLanguage, setTranslationLanguage] = useState("en");
  const [translationTargets, setTranslationTargets] = useState<Record<string, string>>({});
  const [translationLanguages, setTranslationLanguages] = useState<CommentTranslationLanguage[]>([]);
  const [translationLanguagesLoading, setTranslationLanguagesLoading] = useState(true);
  const [translationLanguagesUnavailable, setTranslationLanguagesUnavailable] = useState(false);
  const [translationPreferenceLoaded, setTranslationPreferenceLoaded] = useState(false);
  const [languageSaving, setLanguageSaving] = useState(false);
  const [languagePreferenceError, setLanguagePreferenceError] = useState("");
  const [translations, setTranslations] = useState<Record<string, CommentTranslation>>({});
  const [showingTranslation, setShowingTranslation] = useState<Record<string, boolean>>({});
  const [translationLoading, setTranslationLoading] = useState<Record<string, boolean>>({});
  const [translationErrors, setTranslationErrors] = useState<Record<string, string>>({});
  const [profileLocation, setProfileLocation] = useState("");
  const [locationDraft, setLocationDraft] = useState("");
  const [locationEditorOpen, setLocationEditorOpen] = useState(false);
  const [locationSaving, setLocationSaving] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const commentListRequestVersion = useRef(0);
  const [mentionSuggestions, setMentionSuggestions] = useState<MentionUser[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionError, setMentionError] = useState("");
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");
  const draftTextareaRef = useRef<HTMLTextAreaElement>(null);
  const commentsFormRef = useRef<HTMLFormElement>(null);
  const postInFlightRef = useRef(false);
  const editInFlightRef = useRef(false);
  const deleteInFlightRef = useRef(false);
  const mentionSearchSequenceRef = useRef(createMentionSearchSequence());
  const translationRequestsRef = useRef(new Map<string, Promise<CommentTranslation>>());
  const commentFocusRequestRef = useRef("");
  const [commentFocusMessage, setCommentFocusMessage] = useState("");
  const [commentTargetHash, setCommentTargetHash] = useState(() =>
    typeof window === "undefined" ? "" : window.location.hash,
  );
  const [queue, setQueue] = useState<LessonComment[] | null>(null);
  const [queueLoading, setQueueLoading] = useState(false);
  const [moderatingCommentId, setModeratingCommentId] = useState<string | null>(null);
  const [moderationScope, setModerationScope] = useState<"lesson" | "course">("lesson");
  const [reports, setReports] = useState<Report[] | null>(null);
  const [reportsLoading, setReportsLoading] = useState(false);
  const moderationScopeVersion = useRef(0);
  const [reportActionBusyId, setReportActionBusyId] = useState<string | null>(null);
  const [history, setHistory] = useState<CommentHistory | null>(null);
  const [historyCommentId, setHistoryCommentId] = useState<string | null>(null);
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editLanguage, setEditLanguage] = useState("en");
  const [commentActionBusyId, setCommentActionBusyId] = useState<string | null>(null);
  const [commentActionErrors, setCommentActionErrors] = useState<Record<string, string>>({});
  const [commentActionStatuses, setCommentActionStatuses] = useState<Record<string, string>>({});

  // Reaction optimistic update busy state
  const [reactionBusyId, setReactionBusyId] = useState<string | null>(null);

  // Report modal state and refs for focus return
  const [reportingCommentId, setReportingCommentId] = useState<string | null>(null);
  const reportTriggerRefs = useRef<{ [commentId: string]: React.RefObject<HTMLButtonElement | null> }>({});

  // Confirmation dialog state
  const [confirmDialog, setConfirmDialog] = useState<{
    message: string;
    confirmLabel: string;
    danger: boolean;
    onConfirm: () => void;
  } | null>(null);

  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaMode, setCaptchaMode] = useState<"turnstile" | "local">("turnstile");
  const [captchaChallenge, setCaptchaChallenge] = useState<{ question: string; token: string } | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaLoadError, setCaptchaLoadError] = useState("");
  const [captchaReload, setCaptchaReload] = useState(0);
  const captchaElement = useRef<HTMLDivElement>(null);
  const captchaWidget = useRef<string | null>(null);
  const captchaSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
  const isModerator = isUserModerator(userRole);

  // Helper to obtain a stable ref for report trigger button
  const getReportTriggerRef = (commentId: string): React.RefObject<HTMLButtonElement | null> => {
    if (!reportTriggerRefs.current[commentId]) {
      reportTriggerRefs.current[commentId] = { current: null };
    }
    return reportTriggerRefs.current[commentId];
  };

  const loadComments = useCallback(async () => {
    const requestVersion = ++commentListRequestVersion.current;
    setLoading(true);
    setLoadingMoreComments(false);
    try {
      const response = await apiFetch(`/comments/lessons/${encodeURIComponent(lessonId)}?sort=${sort}`, token) as {
        data: LessonComment[];
        pagination?: { nextCursor?: string | null; hasMore?: boolean };
        nextCursor?: string | null;
      };
      if (requestVersion !== commentListRequestVersion.current) return response.data;
      setComments(response.data);
      setCommentPagination({
        nextCursor: response.pagination?.nextCursor ?? response.nextCursor ?? null,
        hasMore: response.pagination?.hasMore ?? Boolean(response.nextCursor),
      });
      setError("");
      return response.data;
    } finally {
      if (requestVersion === commentListRequestVersion.current) setLoading(false);
    }
  }, [lessonId, sort, token]);

  const loadMoreComments = useCallback(async () => {
    const cursor = commentPagination?.nextCursor;
    if (!cursor || loadingMoreComments) return;
    const requestVersion = commentListRequestVersion.current;
    setLoadingMoreComments(true);
    try {
      const response = await apiFetch(
        `/comments/lessons/${encodeURIComponent(lessonId)}?sort=${encodeURIComponent(sort)}&cursor=${encodeURIComponent(cursor)}`,
        token,
      ) as {
        data: LessonComment[];
        pagination?: { nextCursor?: string | null; hasMore?: boolean };
        nextCursor?: string | null;
      };
      if (requestVersion !== commentListRequestVersion.current) return;
      setComments((current) => {
        const existingIds = new Set(current.map(({ id }) => id));
        return [...current, ...response.data.filter(({ id }) => !existingIds.has(id))];
      });
      setCommentPagination({
        nextCursor: response.pagination?.nextCursor ?? response.nextCursor ?? null,
        hasMore: response.pagination?.hasMore ?? Boolean(response.nextCursor),
      });
      setError("");
    } catch (cause) {
      if (requestVersion === commentListRequestVersion.current) {
        setError(cause instanceof Error ? cause.message : "Unable to load more comments.");
      }
    } finally {
      if (requestVersion === commentListRequestVersion.current) setLoadingMoreComments(false);
    }
  }, [commentPagination?.nextCursor, lessonId, loadingMoreComments, sort, token]);

  useEffect(() => {
    const syncCommentTarget = () => setCommentTargetHash(window.location.hash);
    window.addEventListener("hashchange", syncCommentTarget);
    window.addEventListener("popstate", syncCommentTarget);
    return () => {
      window.removeEventListener("hashchange", syncCommentTarget);
      window.removeEventListener("popstate", syncCommentTarget);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || loading) return;
    const targetId = getCommentTargetId(commentTargetHash);
    if (!targetId) {
      commentFocusRequestRef.current = "";
      setCommentFocusMessage("");
      return;
    }
    const focusKey = `${lessonId}:${targetId}`;
    const targetComment = comments.find(({ id }) => id === targetId);
    if (targetComment) {
      setCommentFocusMessage("");
      window.requestAnimationFrame(() => {
        const target = document.getElementById(`comment-${targetId}`);
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
        target?.focus({ preventScroll: true });
      });
      commentFocusRequestRef.current = "";
      return;
    }

    if (loadingMoreComments || commentFocusRequestRef.current === focusKey) return;
    if (commentPagination?.hasMore) {
      commentFocusRequestRef.current = focusKey;
      void loadMoreComments().finally(() => {
        if (commentFocusRequestRef.current === focusKey) commentFocusRequestRef.current = "";
      });
    } else {
      setCommentFocusMessage("The linked comment is not available in this lesson.");
      commentFocusRequestRef.current = "";
    }
  }, [commentPagination?.hasMore, commentTargetHash, comments, lessonId, loadMoreComments, loading, loadingMoreComments]);

  useEffect(() => {
    setComments([]);
    setCommentPagination(null);
    void loadComments().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load comments."));
  }, [loadComments]);

  useEffect(() => {
    moderationScopeVersion.current += 1;
    setQueue(null);
    setQueueLoading(false);
    setReports(null);
    setReportsLoading(false);
  }, [lessonId, courseId, moderationScope]);

  useEffect(() => {
    let active = true;
    setTranslationPreferenceLoaded(false);
    setTranslationLanguage("en");
    setTranslationTargets({});
    setTranslationLanguages([]);
    setTranslationLanguagesLoading(true);
    setTranslationLanguagesUnavailable(false);
    setProfileLocation("");
    setLocationDraft("");

    const loadPreferences = async () => {
      const available = await apiFetch("/comments/languages", token)
        .then((response) => {
          const languages = (response as { data?: CommentTranslationLanguage[] }).data;
          return Array.isArray(languages) ? languages : [];
        })
        .catch(() => [] as CommentTranslationLanguage[]);
      if (!active) return;
      setTranslationLanguages(available);
      setTranslationLanguagesLoading(false);
      setTranslationLanguagesUnavailable(available.length === 0);
      if (available.length) {
        setTranslationLanguage((current) => getPreferredCommentLanguage(current, available));
        setTranslationTargets((current) => Object.fromEntries(
          Object.entries(current).map(([id, language]) => [id, getPreferredCommentLanguage(language, available)]),
        ));
      }

      try {
        const response = await apiFetch("/security/account", token);
        if (!active) return;
        const preferences = (response as { data: { preferences?: { preferredLanguage?: string; location?: string | null } } }).data.preferences;
        if (preferences?.preferredLanguage) {
          setTranslationLanguage(getPreferredCommentLanguage(preferences.preferredLanguage, available));
        }
        const savedLocation = preferences?.location?.trim() ?? "";
        setProfileLocation(savedLocation);
        setLocationDraft(savedLocation);
      } catch {
        if (!active) return;
        setError("Unable to load your saved comment preferences. Using English and no shared location for now.");
      } finally {
        if (active) setTranslationPreferenceLoaded(true);
      }
    };

    void loadPreferences();
    return () => { active = false; };
  }, [token]);

  // Mention suggestions search effect
  useEffect(() => {
    if (mentionQuery === null) {
      setMentionSuggestions([]);
      setMentionLoading(false);
      setMentionError("");
      return;
    }
    const requestVersion = mentionSearchSequenceRef.current.begin();
    setMentionLoading(true);
    setMentionError("");
    const timer = setTimeout(() => {
      void requestMentionSuggestions(lessonId, mentionQuery, token)
        .then((users) => {
          if (!mentionSearchSequenceRef.current.isCurrent(requestVersion)) return;
          setMentionSuggestions(users);
          setMentionActiveIndex(0);
        })
        .catch((cause: unknown) => {
          if (!mentionSearchSequenceRef.current.isCurrent(requestVersion)) return;
          setMentionSuggestions([]);
          setMentionError(cause instanceof Error
            ? "Unable to load mention suggestions. Check your connection and try again."
            : "Unable to load mention suggestions. Try again.");
        })
        .finally(() => {
          if (mentionSearchSequenceRef.current.isCurrent(requestVersion)) setMentionLoading(false);
        });
    }, 150);
    return () => {
      if (mentionSearchSequenceRef.current.isCurrent(requestVersion)) mentionSearchSequenceRef.current.invalidate();
      clearTimeout(timer);
    };
  }, [lessonId, mentionQuery, token]);

  useEffect(() => {
    if (!captchaRequired || !captchaSiteKey || captchaMode === "local" || !captchaElement.current) return;
    return loadTurnstileWidget({
      browserWindow: window,
      browserDocument: document,
      container: captchaElement.current,
      siteKey: captchaSiteKey,
      onToken: setCaptchaToken,
      onExpired: () => setCaptchaToken(""),
      onWidget: (widgetId) => { captchaWidget.current = widgetId; },
      onUnavailable: () => {
        setCaptchaToken("");
        setCaptchaMode("local");
      },
    });
  }, [captchaRequired, captchaMode, captchaSiteKey]);

  useEffect(() => {
    if (!captchaRequired || (captchaSiteKey && captchaMode === "turnstile")) return;
    let active = true;
    setCaptchaLoading(true);
    setCaptchaLoadError("");
    void apiFetch("/comments/captcha/challenge", token)
      .then((response) => {
        const data = (response as { data?: { question?: string; token?: string } }).data;
        if (!data?.question || !data.token) throw new Error("The security check response was incomplete.");
        if (active) {
          setCaptchaChallenge({ question: data.question, token: data.token });
          setCaptchaAnswer("");
        }
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const message = cause instanceof Error ? cause.message : "Unable to load the security check.";
        setCaptchaLoadError(message === "CAPTCHA_STORAGE_UNAVAILABLE"
          ? "The security check is temporarily unavailable. Please try again later."
          : message);
      })
      .finally(() => {
        if (active) setCaptchaLoading(false);
      });
    return () => { active = false; };
  }, [captchaRequired, captchaMode, captchaReload, captchaSiteKey, token]);

  const handleDraftChange = (text: string, cursorPos: number) => {
    setDraft(text);
    const query = extractMentionQueryAtCursor(text, cursorPos);
    if (query !== mentionQuery) {
      mentionSearchSequenceRef.current.invalidate();
      setMentionSuggestions([]);
      setMentionError("");
      setMentionActiveIndex(0);
    }
    if (query !== null) {
      setMentionQuery(query);
      setMentionLoading(true);
    } else {
      setMentionQuery(null);
      setMentionSuggestions([]);
      setMentionLoading(false);
      setMentionError("");
    }
  };

  const insertMention = (suggestion: MentionUser) => {
    if (!suggestion.id || !suggestion.username) return;
    const textarea = draftTextareaRef.current;
    const cursorPos = textarea ? textarea.selectionStart : draft.length;
    const replaced = replaceMentionQueryAtCursor(draft, cursorPos, suggestion.username);
    if (replaced) {
      setDraft(replaced.text);
      setMentionQuery(null);
      setMentionSuggestions([]);
      setMentionLoading(false);
      setMentionError("");
      setTimeout(() => {
        if (textarea) {
          textarea.focus();
          textarea.setSelectionRange(replaced.cursorPosition, replaced.cursorPosition);
        }
      }, 0);
    }
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionQuery !== null && event.key === "Escape") {
      event.preventDefault();
      setMentionQuery(null);
      setMentionSuggestions([]);
      setMentionLoading(false);
      return;
    }
    if (mentionSuggestions.length > 0 && mentionQuery !== null) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionActiveIndex((prev) => (prev + 1) % mentionSuggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionActiveIndex((prev) => (prev - 1 + mentionSuggestions.length) % mentionSuggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        insertMention(mentionSuggestions[mentionActiveIndex]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionQuery(null);
        setMentionSuggestions([]);
        return;
      }
    }
  };

  const post = async (event: FormEvent) => {
    event.preventDefault();
    if (postInFlightRef.current) return;
    const submittedLanguage = resolveSubmittedCommentLanguage(language);
    if (!submittedLanguage) {
      setFormError("Use a valid BCP 47 language tag (for example: en, kn, hi, or zh-Hans).");
      return;
    }

    const submittedLocalChallenge = Boolean(
      captchaRequired && (captchaMode === "local" || !captchaSiteKey) && captchaChallenge?.token,
    );
    postInFlightRef.current = true;
    setBusy(true);
    setError("");
    setSuccess("");
    setFormError("");
    setFormSuccess("");
    try {
      const response = await apiFetch(`/comments/lessons/${encodeURIComponent(lessonId)}`, token, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: draft,
          language: submittedLanguage,
          parentId: replyTo ?? undefined,
          captchaToken: captchaToken || undefined,
          captchaChallengeToken: captchaMode === "local" || !captchaSiteKey ? captchaChallenge?.token : undefined,
          captchaAnswer: captchaMode === "local" || !captchaSiteKey ? captchaAnswer || undefined : undefined,
        }),
      }) as { message?: string };
      setDraft("");
      setReplyTo(null);
      setMentionQuery(null);
      setMentionSuggestions([]);
      setMentionLoading(false);
      setCaptchaRequired(false);
      setCaptchaToken("");
      setCaptchaAnswer("");
      setCaptchaChallenge(null);
      if (captchaMode === "local" || !captchaSiteKey) {
        setCaptchaReload((current) => current + 1);
      }
      if (captchaWidget.current && window.turnstile) window.turnstile.reset(captchaWidget.current);
      setLanguage((current) => {
        const trimmed = current.trim();
        return trimmed.toLowerCase() === "auto" || trimmed.toLowerCase() === "und" ? current : normalizeCommentLanguage(current);
      });
      setFormSuccess(response.message ?? "Comment submitted for moderator review.");
      dispatchNotificationRefresh();
      if (isModerator) void loadModerationQueue();
      void loadComments().catch((cause: unknown) => setFormError(cause instanceof Error ? `Comment submitted, but the list could not refresh: ${cause.message}` : "Comment submitted, but the list could not refresh."));
    } catch (cause) {
      let message = cause instanceof Error ? cause.message : "Unable to submit comment.";
      if (message === "CAPTCHA_REQUIRED") {
        setCaptchaRequired(true);
        if (!captchaSiteKey) setCaptchaMode("local");
        setFormError("");
        return;
      }
      if (message === "CAPTCHA_STORAGE_UNAVAILABLE") {
        message = "The security check is temporarily unavailable. Please try again later.";
      } else if (message === "CAPTCHA_UNAVAILABLE") {
        setCaptchaMode("local");
        setCaptchaToken("");
        setCaptchaChallenge(null);
        setCaptchaReload((current) => current + 1);
        message = "Use the built-in check to continue posting.";
      } else if (message === "CAPTCHA_INVALID") {
        setCaptchaToken("");
        setCaptchaAnswer("");
        setCaptchaChallenge(null);
        if (captchaMode === "local" || !captchaSiteKey) setCaptchaReload((current) => current + 1);
        if (captchaWidget.current && window.turnstile) window.turnstile.reset(captchaWidget.current);
        message = "The security check expired or could not be verified. Please try it again.";
      } else if (submittedLocalChallenge) {
        // Server consumes a valid challenge nonce atomically before duplicate/parent checks, so reload a fresh one.
        setCaptchaAnswer("");
        setCaptchaChallenge(null);
        setCaptchaReload((current) => current + 1);
      }
      setFormError(message);
    } finally {
      postInFlightRef.current = false;
      setBusy(false);
    }
  };

  // ─── Optimistic Reaction Handler ──────────────────────────────────────────

  const handleReaction = async (comment: LessonComment, type: "LIKE" | "DISLIKE") => {
    if (reactionBusyId === comment.id) return; // Prevent duplicate concurrent requests
    setReactionBusyId(comment.id);
    setError("");

    const previousState = {
      likes: comment.likes,
      dislikes: comment.dislikes,
      myReaction: comment.myReaction,
    };

    const { nextState, action } = computeOptimisticReaction(previousState, type);

    // Apply optimistic update immediately
    setComments((prev) =>
      prev.map((c) =>
        c.id === comment.id
          ? { ...c, ...nextState }
          : c,
      ),
    );

    try {
      if (action === "DELETE") {
        await apiFetch(`/comments/${encodeURIComponent(comment.id)}/reaction`, token, { method: "DELETE" });
      } else {
        await apiFetch(`/comments/${encodeURIComponent(comment.id)}/reaction`, token, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type }),
        });
      }
    } catch (cause) {
      // Roll back to previous values on error
      setComments((prev) =>
        prev.map((c) =>
          c.id === comment.id
            ? { ...c, likes: previousState.likes, dislikes: previousState.dislikes, myReaction: previousState.myReaction }
            : c,
        ),
      );
      setError(cause instanceof Error ? cause.message : "Unable to update reaction.");
    } finally {
      setReactionBusyId(null);
    }
  };

  const saveCommentEdit = async (event: FormEvent, comment: LessonComment) => {
    event.preventDefault();
    if (editInFlightRef.current) return;
    const submittedLanguage = resolveSubmittedCommentLanguage(editLanguage);
    if (!submittedLanguage) {
      setCommentActionErrors((current) => ({
        ...current,
        [comment.id]: "Use a valid BCP 47 language tag (for example: en, kn, hi, or zh-Hans).",
      }));
      return;
    }
    editInFlightRef.current = true;
    setCommentActionBusyId(comment.id);
    setCommentActionErrors((current) => ({ ...current, [comment.id]: "" }));
    setCommentActionStatuses((current) => ({ ...current, [comment.id]: "" }));
    try {
      const response = await apiFetch(`/comments/${encodeURIComponent(comment.id)}`, token, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: editDraft, language: submittedLanguage }),
      }) as { message?: string };
      setEditingCommentId(null);
      setTranslations((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith(`${comment.id}:`)),
      ));
      setShowingTranslation((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith(`${comment.id}:`)),
      ));
      setTranslationErrors((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith(`${comment.id}:`)),
      ));
      setCommentActionStatuses((current) => ({ ...current, [comment.id]: response.message ?? "Comment updated and sent for review." }));
      dispatchNotificationRefresh();
      if (isModerator) void loadModerationQueue();
      try {
        await loadComments();
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "Unable to refresh comments.";
        setCommentActionErrors((current) => ({ ...current, [comment.id]: `Comment saved, but the list could not refresh: ${message}` }));
      }
    } catch (cause) {
      let message = cause instanceof Error ? cause.message : "Unable to edit comment.";
      if (message.includes("Comment changed while you were editing")) {
        try {
          const latestComments = await loadComments();
          const latest = latestComments.find(({ id }) => id === comment.id);
          if (latest) {
            setEditDraft(latest.content);
            setEditLanguage(latest.language);
            message = `${message} The latest comment was loaded; review it before trying again.`;
          }
        } catch {
          message = `${message} The latest comment could not be loaded.`;
        }
      }
      setCommentActionErrors((current) => ({ ...current, [comment.id]: message }));
    } finally {
      editInFlightRef.current = false;
      setCommentActionBusyId(null);
    }
  };

  const deleteOwnComment = async (comment: LessonComment) => {
    if (deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    setCommentActionBusyId(comment.id);
    setSuccess("");
    setCommentActionErrors((current) => ({ ...current, [comment.id]: "" }));
    setCommentActionStatuses((current) => ({ ...current, [comment.id]: "" }));
    const isSelfDelete = comment.userId === userId;
    const statusText = isSelfDelete ? "Comment deleted." : "Comment removed by moderator.";
    try {
      await apiFetch(`/comments/${encodeURIComponent(comment.id)}`, token, { method: "DELETE" });
      dispatchNotificationRefresh();
      setSuccess(statusText);
      setCommentActionStatuses((current) => ({ ...current, [comment.id]: statusText }));
      setQueue((current) => current?.filter((item) => item.id !== comment.id) ?? null);
      setReports((current) => current?.filter((item) => item.comment.id !== comment.id) ?? null);
      try {
        await loadComments();
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "Unable to refresh comments.";
        setCommentActionErrors((current) => ({ ...current, [comment.id]: `${statusText}, but the list could not refresh: ${message}` }));
      }
    } catch (cause) {
      setCommentActionErrors((current) => ({ ...current, [comment.id]: cause instanceof Error ? cause.message : "Unable to delete comment." }));
    } finally {
      deleteInFlightRef.current = false;
      setCommentActionBusyId(null);
    }
  };

  const toggleCommentHistory = async (commentId: string) => {
    if (historyCommentId === commentId) {
      setHistoryCommentId(null);
      return;
    }
    setHistoryCommentId(commentId);
    setHistory(null);
    setHistoryLoadingId(commentId);
    setCommentActionErrors((current) => ({ ...current, [commentId]: "" }));
    try {
      const response = await apiFetch(`/comments/${encodeURIComponent(commentId)}/history`, token) as { data: CommentHistory };
      setHistory(response.data);
    } catch (cause) {
      setCommentActionErrors((current) => ({ ...current, [commentId]: cause instanceof Error ? cause.message : "Unable to load comment history." }));
    } finally {
      setHistoryLoadingId(null);
    }
  };

  const loadMoreHistory = async (commentId: string) => {
    if (!history?.nextCursor || loadingMoreHistory) return;
    setLoadingMoreHistory(true);
    try {
      const response = await apiFetch(
        `/comments/${encodeURIComponent(commentId)}/history?cursor=${encodeURIComponent(history.nextCursor)}&limit=20`,
        token,
      ) as { data: CommentHistory };
      setHistory((prev) =>
        prev
          ? {
              ...prev,
              revisions: [...prev.revisions, ...response.data.revisions],
              nextCursor: response.data.nextCursor,
              hasMore: response.data.hasMore,
            }
          : response.data,
      );
    } catch (cause) {
      setCommentActionErrors((current) => ({
        ...current,
        [commentId]: cause instanceof Error ? cause.message : "Unable to load more revisions.",
      }));
    } finally {
      setLoadingMoreHistory(false);
    }
  };

  const translate = async (comment: LessonComment, requestedTarget: string) => {
    const effectiveTarget = getPreferredCommentLanguage(requestedTarget, translationLanguages);
    const cacheKey = buildTranslationCacheKey(
      comment.id,
      comment.language,
      effectiveTarget,
      comment.revisionVersion,
    );
    setTranslationLoading((current) => ({ ...current, [cacheKey]: true }));
    setTranslationErrors((current) => ({ ...current, [cacheKey]: "" }));
    try {
      const translated = await runDeduplicatedTranslationRequest(
        translationRequestsRef.current,
        cacheKey,
        async () => {
          const response = await apiFetch(`/comments/lessons/${encodeURIComponent(lessonId)}/${encodeURIComponent(comment.id)}/translate`, token, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetLanguage: effectiveTarget }),
          }) as { data: CommentTranslation };
          return response.data;
        },
      );
      setTranslations((current) => ({ ...current, [cacheKey]: translated }));
      setShowingTranslation((current) => ({ ...current, [cacheKey]: true }));
      setTranslationErrors((current) => ({ ...current, [cacheKey]: "" }));
    } catch (cause) {
      setTranslationErrors((current) => ({
        ...current,
        [cacheKey]: cause instanceof Error ? cause.message : "Translation failed. Please retry.",
      }));
    } finally {
      setTranslationLoading((current) => {
        const next = { ...current };
        delete next[cacheKey];
        return next;
      });
    }
  };

  const retryTranslationLanguages = async () => {
    setTranslationLanguagesLoading(true);
    setTranslationLanguagesUnavailable(false);
    try {
      const response = await apiFetch("/comments/languages?refresh=true", token) as { data?: CommentTranslationLanguage[] };
      const available = Array.isArray(response.data) ? response.data : [];
      setTranslationLanguages(available);
      setTranslationLanguagesUnavailable(available.length === 0);
      if (available.length) {
        setTranslationLanguage((current) => getPreferredCommentLanguage(current, available));
        setTranslationTargets((current) => Object.fromEntries(
          Object.entries(current).map(([id, language]) => [id, getPreferredCommentLanguage(language, available)]),
        ));
      }
    } catch {
      setTranslationLanguagesUnavailable(true);
    } finally {
      setTranslationLanguagesLoading(false);
    }
  };

  const saveLocationSharing = async (value: string) => {
    const location = value.trim();
    setLocationSaving(true);
    setError("");
    try {
      await apiFetch("/security/profile/location", token, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ location }),
      });
      setProfileLocation(location);
      setLocationDraft(location);
      setLocationEditorOpen(false);
      setSuccess(location ? "Your approximate location will appear beside your comments." : "Location sharing is off for your comments.");
      await loadComments();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update comment location sharing.");
    } finally {
      setLocationSaving(false);
    }
  };

  const insertCommentEmoji = (emoji: string) => {
    const textarea = draftTextareaRef.current;
    const selection = insertTextAtSelection(
      draft,
      textarea?.selectionStart ?? draft.length,
      textarea?.selectionEnd ?? draft.length,
      emoji,
    );
    setDraft(selection.text);
    setMentionQuery(null);
    setMentionSuggestions([]);
    setEmojiPickerOpen(false);
    setTimeout(() => {
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(selection.cursorPosition, selection.cursorPosition);
    }, 0);
  };

  const moderate = async (id: string, status: "APPROVED" | "REJECTED") => {
    if (moderatingCommentId) return;
    setModeratingCommentId(id);
    setError("");
    setSuccess("");
    try {
      await apiFetch(`/comments/${encodeURIComponent(id)}/moderation`, token, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }),
      });
      setQueue((current) => current?.filter((comment) => comment.id !== id) ?? null);
      if (status === "REJECTED") {
        setReports((current) => current?.filter((item) => item.comment.id !== id) ?? null);
      }
      setSuccess(status === "APPROVED" ? "Comment approved." : "Comment rejected.");
      dispatchNotificationRefresh();
      await loadComments();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to moderate comment.");
    } finally {
      setModeratingCommentId(null);
    }
  };

  const loadModerationQueue = useCallback(async () => {
    if (!isModerator) return;
    const requestVersion = moderationScopeVersion.current;
    setQueueLoading(true);
    setError("");
    try {
      const scopeQuery = moderationScope === "course" ? `courseId=${encodeURIComponent(courseId)}` : `lessonId=${encodeURIComponent(lessonId)}`;
      const response = await apiFetch(`/comments/moderation/pending?${scopeQuery}`, token) as { data: LessonComment[] };
      if (requestVersion === moderationScopeVersion.current) setQueue(response.data);
    } catch (cause) {
      if (requestVersion === moderationScopeVersion.current) setError(cause instanceof Error ? cause.message : "Unable to load moderation queue.");
    } finally {
      if (requestVersion === moderationScopeVersion.current) setQueueLoading(false);
    }
  }, [courseId, isModerator, lessonId, moderationScope, token]);

  const loadReports = useCallback(async () => {
    if (!isModerator) return;
    const requestVersion = moderationScopeVersion.current;
    setReportsLoading(true);
    setError("");
    try {
      const scopeQuery = moderationScope === "course" ? `courseId=${encodeURIComponent(courseId)}` : `lessonId=${encodeURIComponent(lessonId)}`;
      const response = await apiFetch(`/comments/moderation/reports?${scopeQuery}`, token) as { data: Report[] };
      if (requestVersion === moderationScopeVersion.current) setReports(response.data);
    } catch (cause) {
      if (requestVersion === moderationScopeVersion.current) setError(cause instanceof Error ? cause.message : "Unable to load report queue.");
    } finally {
      if (requestVersion === moderationScopeVersion.current) setReportsLoading(false);
    }
  }, [courseId, isModerator, lessonId, moderationScope, token]);

  useEffect(() => {
    if (!isModerator) return;
    void loadModerationQueue();
    void loadReports();
  }, [isModerator, loadModerationQueue, loadReports]);

  const reviewReport = async (reportId: string, status: "RESOLVED" | "DISMISSED", removeComment = false) => {
    setReportActionBusyId(reportId);
    setError("");
    setSuccess("");
    try {
      const targetReport = reports?.find((item) => item.id === reportId);
      await apiFetch(`/comments/moderation/reports/${encodeURIComponent(reportId)}`, token, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, removeComment: removeComment || undefined }),
      });
      setReports((current) => {
        if (!current) return null;
        if (removeComment && targetReport) {
          return current.filter((item) => item.id !== reportId && item.comment.id !== targetReport.comment.id);
        }
        return current.filter((item) => item.id !== reportId);
      });
      setSuccess(
        removeComment
          ? "Comment removed and related reports resolved."
          : status === "DISMISSED"
            ? "Report dismissed. Comment preserved."
            : "Report marked as resolved.",
      );
      if (removeComment) await loadComments();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to review report.");
    } finally {
      setReportActionBusyId(null);
    }
  };

  // Group comments into root comments and child replies (2-level hierarchy)
  const rootComments = comments.filter((c) => !c.parentId);
  const repliesByParentId = new Map<string, LessonComment[]>();
  for (const comment of comments) {
    if (comment.parentId) {
      const list = repliesByParentId.get(comment.parentId) ?? [];
      list.push(comment);
      repliesByParentId.set(comment.parentId, list);
    }
  }

  for (const list of repliesByParentId.values()) {
    list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }

  // Handle any orphan replies whose parent is not present in rootComments
  const rootIds = new Set(rootComments.map((c) => c.id));
  const orphanReplies = comments.filter((c) => c.parentId && !rootIds.has(c.parentId));

  const renderCommentText = (text: string, mentions?: CommentMentionEntry[]) => (
    <>
      {tokenizeVerifiedMentions(text, mentions).map((segment, index) =>
        segment.verifiedUsername ? (
          <span key={`${index}:${segment.verifiedUsername}`} className="comment-mention" data-verified-mention="true">
            {segment.text}
          </span>
        ) : (
          segment.text
        ),
      )}
    </>
  );

  const renderCommentCard = (comment: LessonComment, isReply = false, isOrphan = false) => {
    const targetLanguage = translationTargets[comment.id] ?? translationLanguage;
    const effectiveTarget = getPreferredCommentLanguage(targetLanguage, translationLanguages);
    const translationKey = buildTranslationCacheKey(
      comment.id,
      comment.language,
      effectiveTarget,
      comment.revisionVersion,
    );
    const translated = translations[translationKey];
    const isShowingTranslated = showingTranslation[translationKey] ?? false;
    const childReplies = repliesByParentId.get(comment.id) ?? [];
    const isReactionBusy = reactionBusyId === comment.id;
    const reportTriggerRef = getReportTriggerRef(comment.id);
    const canInteract = canInteractWithComment(comment);
    const mayViewComment = comment.status === "APPROVED" || (comment.status === "PENDING" && comment.userId === userId);
    const translationEligible = Boolean(!comment.deletedAt && mayViewComment);
    const hasTextToTranslate = hasTranslatableText(comment.content);
    const sameTranslationLanguage = isSameTranslationLanguage(comment.language, effectiveTarget);
    const canTranslateComment = translationEligible && hasTextToTranslate && !sameTranslationLanguage && translationLanguages.length > 0;

    return (
      <article id={`comment-${comment.id}`} tabIndex={-1} className={`lesson-comment${isReply || comment.parentId ? " lesson-comment-reply" : ""}${isOrphan ? " lesson-comment-orphan" : ""}`} key={comment.id}>
        {isOrphan && <div className="reply-parent-context">Reply to an earlier comment</div>}
        <header className="lesson-comment-header">
          <span className="comment-avatar" aria-hidden="true">
            {comment.user.name.trim().charAt(0).toUpperCase() || "U"}
            {comment.user.avatarUrl && <img src={comment.user.avatarUrl} alt="" width={32} height={32} onError={(event) => { event.currentTarget.hidden = true; }} />}
          </span>
          <strong>{comment.user.name}</strong>
          <small>@{comment.user.username}</small>
          <small>{comment.user.location || "Location not shared"}</small>
          <small lang={comment.language === "und" ? "en" : comment.language}>{comment.language === "und" ? "Language not specified" : comment.language}</small>
          <time dateTime={comment.createdAt}>{new Date(comment.createdAt).toLocaleString()}</time>
          {comment.editedAt && <small>Edited</small>}
        </header>
        <p lang={comment.language === "und" ? undefined : comment.language}>
          {comment.deletedAt
            ? (comment.content === "[hidden by moderation]" ? "[hidden by moderation]" : "[comment deleted]")
            : renderCommentText(comment.content, comment.mentions)}
        </p>
        {!comment.deletedAt && (translationEligible || translated) && <CommentTranslationControl
          commentId={comment.id}
          itemKind={isReply || Boolean(comment.parentId) ? "reply" : "comment"}
          targetLanguage={targetLanguage}
          languages={translationLanguages}
          languagesAvailable={translationLanguages.length > 0}
          languagesLoading={translationLanguagesLoading}
          loading={Boolean(translationLoading[translationKey])}
          canTranslate={canTranslateComment}
          disabledMessage={translationLanguagesLoading
            ? "Checking provider languages"
            : translationLanguagesUnavailable
              ? "Translation languages unavailable"
              : !hasTextToTranslate
              ? "No translatable text"
              : "Already in this language"}
          error={translationErrors[translationKey]}
          translatedText={translated?.translatedText}
          sourceLabel={translated ? formatTranslationSourceLabel(comment.language, translated.detectedLanguage, translationLanguages) : undefined}
          showingTranslation={isShowingTranslated}
          onTargetLanguageChange={(nextLanguage) => setTranslationTargets((current) => ({ ...current, [comment.id]: getPreferredCommentLanguage(nextLanguage, translationLanguages) }))}
          onTranslate={() => void translate(comment, targetLanguage)}
          onToggleTranslation={() => setShowingTranslation((current) => ({ ...current, [translationKey]: !isShowingTranslated }))}
        />}
        {comment.status === "PENDING" && <small>Awaiting moderator review</small>}
        {comment.status === "REJECTED" && <small>Not approved by a moderator</small>}
        {commentActionErrors[comment.id] && <p role="alert">{commentActionErrors[comment.id]}</p>}
        {commentActionStatuses[comment.id] && <p role="status">{commentActionStatuses[comment.id]}</p>}
        {editingCommentId === comment.id && !comment.deletedAt && <form className="comments-form" onSubmit={(event) => void saveCommentEdit(event, comment)}>
          <label htmlFor={`edit-comment-${comment.id}`}>Edit comment</label>
          <textarea id={`edit-comment-${comment.id}`} value={editDraft} maxLength={2000} rows={3} required onChange={(event) => setEditDraft(event.target.value)} />
          <label htmlFor={`edit-comment-language-${comment.id}`}>Comment language (BCP 47 code)</label>
          <input id={`edit-comment-language-${comment.id}`} list="comment-language-options" value={editLanguage} maxLength={35} onChange={(event) => setEditLanguage(event.target.value)} />
          <div className="comment-actions">
            <button type="submit" disabled={commentActionBusyId !== null || !editDraft.trim()}>{commentActionBusyId === comment.id ? "Saving..." : "Save edit"}</button>
            <button type="button" disabled={commentActionBusyId !== null} onClick={() => setEditingCommentId(null)}>Cancel</button>
          </div>
        </form>}
        {!comment.deletedAt && (canInteract || (comment.userId === userId && canTranslateComment)) && <div className="comment-actions">
          {canInteract && <>
            {/* Like button — optimistic */}
            <button
              type="button"
              aria-pressed={comment.myReaction === "LIKE"}
              aria-label={formatReactionAriaLabel("LIKE", comment.likes, comment.myReaction === "LIKE")}
              disabled={isReactionBusy}
              onClick={() => void handleReaction(comment, "LIKE")}
              style={{ minWidth: 44, minHeight: 44 }}
            >
              {isReactionBusy && comment.myReaction !== "DISLIKE" ? "…" : `Like ${comment.likes}`}
            </button>
            {/* Dislike button — optimistic */}
            <button
              type="button"
              aria-pressed={comment.myReaction === "DISLIKE"}
              aria-label={formatReactionAriaLabel("DISLIKE", comment.dislikes, comment.myReaction === "DISLIKE")}
              disabled={isReactionBusy}
              onClick={() => void handleReaction(comment, "DISLIKE")}
              style={{ minWidth: 44, minHeight: 44 }}
            >
              {isReactionBusy && comment.myReaction !== "LIKE" ? "…" : `Dislike ${comment.dislikes}`}
            </button>
            <button
              type="button"
              style={{ minHeight: 44 }}
              onClick={() => {
                setReplyTo(comment.id);
                setFormError("");
                setFormSuccess("");
                commentsFormRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                draftTextareaRef.current?.focus();
              }}
            >
              Reply
            </button>
          </>}
          {canInteract && comment.userId !== userId && (
            !shouldShowReportButton(comment.userId, userId, comment.hasReported) ? (
              <span className="comment-reported-tag" style={{ fontSize: 13, color: "var(--muted)", fontStyle: "italic", alignSelf: "center", minHeight: 44, display: "inline-flex", alignItems: "center" }}>
                You have already reported this comment.
              </span>
            ) : (
              <button
                ref={reportTriggerRef}
                type="button"
                className="comment-report-button"
                aria-label={`Report ${comment.parentId ? "reply" : "comment"} by ${comment.user.name}`}
                style={{ minHeight: 44 }}
                onClick={() => setReportingCommentId(comment.id)}
              >
                Report
              </button>
            )
          )}
        </div>}
        {(comment.userId === userId || isModerator) && <div className="comment-actions">
          {comment.userId === userId && !comment.deletedAt && !editingCommentId && <button type="button" style={{ minHeight: 44 }} disabled={commentActionBusyId !== null} onClick={() => {
            setEditDraft(comment.content);
            setEditLanguage(comment.language);
            setEditingCommentId(comment.id);
          }}>Edit</button>}
          {(comment.userId === userId || isModerator) && !comment.deletedAt && <button
            type="button"
            style={{ minHeight: 44 }}
            disabled={commentActionBusyId !== null}
            onClick={() => {
              const isSelfDelete = comment.userId === userId;
              setConfirmDialog({
                message: isSelfDelete
                  ? "Delete this comment? It will be hidden from the lesson."
                  : "Remove this comment as moderator? It will be hidden from the lesson.",
                confirmLabel: isSelfDelete ? "Delete" : "Remove",
                danger: true,
                onConfirm: () => void deleteOwnComment(comment),
              });
            }}
          >
            {commentActionBusyId === comment.id
              ? (comment.userId === userId ? "Deleting..." : "Removing...")
              : (comment.userId === userId ? "Delete" : "Remove")}
          </button>}
          <button type="button" style={{ minHeight: 44 }} disabled={historyLoadingId !== null} onClick={() => void toggleCommentHistory(comment.id)}>
            {historyCommentId === comment.id ? "Hide history" : historyLoadingId === comment.id ? "Loading history..." : "History"}
          </button>
        </div>}
        {historyCommentId === comment.id && <section className="comment-history" aria-label="Comment history">
          <h4>Comment history</h4>
          {historyLoadingId === comment.id && <p role="status">Loading comment history...</p>}
          {!historyLoadingId && history && history.revisions.length === 0 && history.moderationActions.length === 0 && history.reports.length === 0 && <p>No edit or moderation history is available.</p>}
          {!historyLoadingId && history?.reports.map((reportItem, index) => <p key={`${reportItem.createdAt}-${index}`}>Report {reportItem.reason} ({reportItem.status}) on <time dateTime={reportItem.createdAt}>{new Date(reportItem.createdAt).toLocaleString()}</time>{reportItem.details ? `: ${reportItem.details}` : ""}</p>)}
          {!historyLoadingId && history?.revisions.map((revision, index) => <p key={`${revision.createdAt}-${index}`}><time dateTime={revision.createdAt}>{new Date(revision.createdAt).toLocaleString()}</time> ({revision.language}) by @{revision.editor.username}: {revision.content}</p>)}
          {!historyLoadingId && history?.moderationActions.map((action, index) => <p key={`${action.createdAt}-${index}`}>{action.action} — {action.actor.name}{action.reason ? `: ${action.reason}` : ""}</p>)}
          {history?.hasMore && history.nextCursor && (
            <button
              type="button"
              disabled={loadingMoreHistory}
              onClick={() => void loadMoreHistory(comment.id)}
              style={{ marginTop: 8, minHeight: 44 }}
            >
              {loadingMoreHistory ? "Loading more revisions..." : "Load more revisions"}
            </button>
          )}
        </section>}

        {/* 2-Level Discussion Threading: Render child replies directly under their root parent */}
        {!isReply && childReplies.length > 0 && (
          <div className="comment-replies">
            <div className="reply-count-badge" style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8, fontWeight: 500 }}>
              💬 {childReplies.length} {childReplies.length === 1 ? "reply" : "replies"}
            </div>
            {childReplies.map((reply) => renderCommentCard(reply, true))}
          </div>
        )}
      </article>
    );
  };

  return (
    <section className="panel" aria-labelledby="lesson-comments-heading">
      <h3 id="lesson-comments-heading">Comments</h3>
      {error && <p role="alert">{error}</p>}
      {success && <p role="status">{success}</p>}
      <div className="comments-toolbar">
        <label htmlFor="comment-sort">Sort comments
          <select id="comment-sort" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="newest">Newest</option><option value="oldest">Oldest</option>
            <option value="mostLiked">Most liked</option><option value="relevant">Most relevant</option>
          </select>
        </label>
        <label htmlFor="translation-language">Translate to
          <select id="translation-language" value={translationLanguages.length ? translationLanguage : ""} disabled={!translationPreferenceLoaded || languageSaving || translationLanguages.length === 0} onChange={(event) => {
            const value = getPreferredCommentLanguage(event.target.value, translationLanguages);
            setTranslationLanguage(value);
            setLanguageSaving(true);
            setLanguagePreferenceError("");
            setError("");
            void apiFetch("/security/language", token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preferredLanguage: value }) })
              .catch((cause: unknown) => setLanguagePreferenceError(cause instanceof Error
                ? `Translation is active for this page, but the preference could not be saved: ${cause.message}`
                : "Translation is active for this page, but the preference could not be saved."))
              .finally(() => setLanguageSaving(false));
          }}>
            {!translationLanguages.length && <option value="">Provider language list unavailable</option>}
            {translationLanguages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
          </select>
        </label>
      </div>
      {languageSaving && <p role="status">Saving translation language…</p>}
      {languagePreferenceError && <p role="alert">{languagePreferenceError}</p>}
      {translationLanguagesLoading && <p role="status">Checking translation provider languages…</p>}
      {translationLanguagesUnavailable && <p role="alert">Translation languages are unavailable from the configured provider. <button type="button" disabled={translationLanguagesLoading} onClick={() => void retryTranslationLanguages()}>Retry language check</button></p>}
      {commentFocusMessage && <p role="status">{commentFocusMessage}</p>}
      {loading && <p role="status">Loading comments…</p>}
      {error && comments.length === 0 && !loading && <button type="button" onClick={() => void loadComments().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load comments."))}>Retry loading comments</button>}
      {!loading && !error && comments.length === 0 && <p>No approved comments yet. Comments you submit will appear here while they await review.</p>}

      {/* Render root comments with nested replies */}
      {rootComments.map((comment) => renderCommentCard(comment, false))}

      {/* Render any orphan replies gracefully */}
      {orphanReplies.map((comment) => renderCommentCard(comment, true, true))}
      {commentPagination?.hasMore && (
        <button
          type="button"
          className="comment-load-more"
          disabled={loadingMoreComments || loading}
          onClick={() => void loadMoreComments()}
        >
          {loadingMoreComments ? "Loading more comments…" : "Load more comments"}
        </button>
      )}

      <form ref={commentsFormRef} className="comments-form" onSubmit={(event) => void post(event)}>
        <label htmlFor="lesson-comment">{replyTo ? "Reply to comment" : "Add a comment"} (use @username to mention)</label>
        {formError && <p role="alert">{formError}</p>}
        {formSuccess && <p role="status">{formSuccess}</p>}
        {replyTo && (
          <div className="replying-banner">
            <span>Replying to <strong>@{comments.find(({ id }) => id === replyTo)?.user.username ?? "comment"}</strong></span>
            <button type="button" onClick={() => setReplyTo(null)}>Cancel reply</button>
          </div>
        )}
        <div style={{ position: "relative" }}>
          <textarea
            ref={draftTextareaRef}
            id="lesson-comment"
            value={draft}
            maxLength={2000}
            rows={3}
            required
            onChange={(event) => handleDraftChange(event.target.value, event.target.selectionStart)}
            onKeyDown={handleTextareaKeyDown}
            onBlur={() => setTimeout(() => { setMentionQuery(null); setMentionSuggestions([]); setMentionLoading(false); }, 150)}
          />
          {mentionQuery !== null && (
            <CommentMentionSuggestions
              query={mentionQuery}
              suggestions={mentionSuggestions}
              activeIndex={mentionActiveIndex}
              loading={mentionLoading}
              error={mentionError}
              onActiveIndexChange={setMentionActiveIndex}
              onSelect={insertMention}
            />
          )}
        </div>
        <div className="comment-composer-emoji">
          <button
            type="button"
            aria-expanded={emojiPickerOpen}
            aria-controls="comment-emoji-picker"
            onClick={() => setEmojiPickerOpen((open) => !open)}
          >
            😊 {emojiPickerOpen ? "Hide emojis" : "Add emoji"}
          </button>
          {emojiPickerOpen && (
            <div id="comment-emoji-picker" className="comment-emoji-picker" role="group" aria-label="Comment emojis">
              {COMMENT_EMOJIS.map((emoji) => (
                <button key={emoji} type="button" aria-label={`Insert ${emoji}`} title={`Insert ${emoji}`} onClick={() => insertCommentEmoji(emoji)}>
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>
        <section className="comment-location-sharing" aria-label="Location sharing for comments">
          <p className="comment-location-summary">
            {profileLocation
              ? `Sharing ${profileLocation} publicly beside your comments.`
              : "Your location is not shared beside comments."}
          </p>
          <div className="comment-location-actions">
            <button type="button" disabled={locationSaving} onClick={() => {
              setLocationDraft(profileLocation);
              setLocationEditorOpen((open) => !open);
            }}>
              {locationEditorOpen ? "Close location editor" : profileLocation ? "Change shared location" : "Share my location"}
            </button>
            {profileLocation && (
              <button type="button" disabled={locationSaving} onClick={() => void saveLocationSharing("")}>Stop sharing</button>
            )}
          </div>
          {locationEditorOpen && (
            <div className="comment-location-editor">
              <label htmlFor="comment-profile-location">Approximate location</label>
              <input
                id="comment-profile-location"
                value={locationDraft}
                maxLength={120}
                placeholder="City, Country"
                aria-describedby="comment-profile-location-help"
                onChange={(event) => setLocationDraft(event.target.value)}
              />
              <small id="comment-profile-location-help">Enter a broad place only. It will be public beside your comments; Vidora does not request device GPS.</small>
              <div className="comment-location-actions">
                <button type="button" disabled={locationSaving || locationDraft.trim().length < 2} onClick={() => void saveLocationSharing(locationDraft)}>
                  {locationSaving ? "Saving…" : "Save and share"}
                </button>
                <button type="button" disabled={locationSaving} onClick={() => { setLocationDraft(profileLocation); setLocationEditorOpen(false); }}>Cancel</button>
              </div>
            </div>
          )}
        </section>
        <label htmlFor="comment-language">Comment language (BCP 47 code)</label>
        <input id="comment-language" list="comment-language-options" value={language} maxLength={35} placeholder="en, kn, hi, zh-Hans" onChange={(event) => setLanguage(event.target.value)} />
        <datalist id="comment-language-options">
          <option value="auto">Auto-detect language</option>
          {(translationLanguages.length ? translationLanguages : defaultCommentTranslationLanguages).map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
        </datalist>
        {captchaRequired && <>
          <p role="status">Complete the security check to continue posting.</p>
          {captchaSiteKey && captchaMode === "turnstile" ? <>
            <div ref={captchaElement} />
            <button type="button" onClick={() => { setCaptchaMode("local"); setCaptchaToken(""); }}>Use the built-in check</button>
          </> : <div className="comment-captcha-fallback">
            {captchaLoading ? <p role="status">Loading security check…</p> : <>
              <label htmlFor="comment-captcha-answer">{captchaChallenge?.question ?? "Solve the security check"}</label>
              <input
                id="comment-captcha-answer"
                value={captchaAnswer}
                onChange={(event) => setCaptchaAnswer(event.target.value.replace(/[^0-9]/gu, "").slice(0, 4))}
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                disabled={!captchaChallenge}
              />
            </>}
            {captchaLoadError && <p role="alert">{captchaLoadError}</p>}
            <button type="button" onClick={() => { setCaptchaChallenge(null); setCaptchaAnswer(""); setCaptchaReload((current) => current + 1); }} disabled={captchaLoading}>Get a new check</button>
          </div>}
        </>}
        <button type="submit" disabled={busy || !draft.trim() || (captchaRequired && (captchaMode === "local" || !captchaSiteKey ? (!captchaChallenge || !captchaAnswer) : !captchaToken))}>{busy ? "Submitting..." : "Submit for review"}</button>
      </form>

      {/* ─── Moderator Section ───────────────────────────────────────────── */}
      {isModerator && (
        <section aria-labelledby="mod-panel-heading" style={{ marginTop: 32, borderTop: "2px solid var(--border)", paddingTop: 24 }}>
          <div className="moderation-panel-heading">
            <div>
              <h3 id="mod-panel-heading">Moderation Panel</h3>
              <p>Review comments for the selected lesson or its full course.</p>
            </div>
            <label htmlFor="moderation-scope">Show queue for
              <select
                id="moderation-scope"
                value={moderationScope}
                onChange={(event) => setModerationScope(event.target.value as "lesson" | "course")}
              >
                <option value="lesson">This lesson</option>
                <option value="course">This course</option>
              </select>
            </label>
          </div>

          {/* Pending Comments Queue */}
          <div style={{ marginBottom: 28 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
              <h4 style={{ margin: 0 }}>Pending Comments</h4>
              <button className="comment-moderation-load-button" type="button" disabled={queueLoading} onClick={() => void loadModerationQueue()} style={{ minHeight: 38 }}>
                {queueLoading ? "Loading…" : queue ? "Refresh queue" : "Load pending queue"}
              </button>
            </div>
            {queue !== null && queue.length === 0 && <p style={{ color: "var(--muted)" }}>No pending comments. ✓</p>}
            {queue?.map((comment) => (
              <article
                key={comment.id}
                style={{
                  background: "var(--panel2)",
                  borderRadius: 10,
                  padding: "14px 16px",
                  marginBottom: 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  border: "1px solid var(--border)",
                }}
              >
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <strong>{comment.user.name}</strong>
                  <small style={{ color: "var(--muted)" }}>@{comment.user.username}</small>
                  <small style={{ color: "var(--muted)" }}>
                    {comment.lesson ? `${comment.lesson.course.title} / ${comment.lesson.title}` : "Unknown lesson"}
                  </small>
                  <time dateTime={comment.createdAt} style={{ fontSize: 12, color: "var(--muted)", marginLeft: "auto" }}>
                    {new Date(comment.createdAt).toLocaleString()}
                  </time>
                </div>
                <p style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{comment.content}</p>
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" style={{ minHeight: 40 }} disabled={moderatingCommentId === comment.id} onClick={() => void moderate(comment.id, "APPROVED")}>
                    {moderatingCommentId === comment.id ? "Working…" : "✓ Approve"}
                  </button>
                  <button
                    type="button"
                    style={{ minHeight: 40 }}
                    disabled={moderatingCommentId === comment.id}
                    onClick={() => {
                      setConfirmDialog({
                        message: "Reject this comment?",
                        confirmLabel: "Reject",
                        danger: true,
                        onConfirm: () => void moderate(comment.id, "REJECTED"),
                      });
                    }}
                  >
                    ✗ Reject
                  </button>
                </div>
              </article>
            ))}
          </div>

          {/* Reported Comments Queue */}
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
              <h4 style={{ margin: 0 }}>Reported Comments</h4>
              <button className="comment-moderation-load-button" type="button" disabled={reportsLoading} onClick={() => void loadReports()} style={{ minHeight: 38 }}>
                {reportsLoading ? "Loading…" : reports ? "Refresh reports" : "Load reports"}
              </button>
            </div>
            {reports !== null && reports.length === 0 && <p style={{ color: "var(--muted)" }}>No open reports. ✓</p>}
            {reports?.map((reportItem) => (
              <article
                key={reportItem.id}
                style={{
                  background: "var(--panel2)",
                  borderRadius: 10,
                  padding: "14px 16px",
                  marginBottom: 12,
                  border: "1px solid var(--border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span
                    style={{
                      background: "rgba(239, 68, 68, 0.12)",
                      color: "var(--error, #ef4444)",
                      borderRadius: 6,
                      padding: "2px 8px",
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    {getReportReasonLabel(reportItem.reason)}
                  </span>
                  <span className="comment-report-target-type">{reportItem.comment.parentId ? "Reply" : "Comment"}</span>
                  <small style={{ color: "var(--muted)" }}>Reported by @{reportItem.reporter.username}</small>
                  <small style={{ color: "var(--muted)" }}>
                    {reportItem.comment.lesson ? `in: ${reportItem.comment.lesson.course.title} / ${reportItem.comment.lesson.title}` : ""}
                  </small>
                  <time dateTime={reportItem.createdAt} style={{ fontSize: 12, color: "var(--muted)", marginLeft: "auto" }}>
                    {new Date(reportItem.createdAt).toLocaleString()}
                  </time>
                </div>
                {reportItem.details && (
                  <p style={{ margin: 0, fontSize: 13, color: "var(--muted)", fontStyle: "italic" }}>
                    "{reportItem.details}"
                  </p>
                )}
                <blockquote
                  style={{
                    margin: 0,
                    padding: "8px 12px",
                    background: "var(--panel)",
                    borderRadius: 6,
                    borderLeft: "3px solid var(--border)",
                    fontSize: 14,
                    wordBreak: "break-word",
                  }}
                >
                  {reportItem.comment.content}
                </blockquote>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <button
                    type="button"
                    style={{ minHeight: 40 }}
                    disabled={reportActionBusyId === reportItem.id}
                    onClick={() => {
                      setConfirmDialog({
                        message: "Remove this comment and resolve the report? This action cannot be undone.",
                        confirmLabel: "Remove comment",
                        danger: true,
                        onConfirm: () => void reviewReport(reportItem.id, "RESOLVED", true),
                      });
                    }}
                  >
                    {reportActionBusyId === reportItem.id ? "Processing…" : "Remove comment & resolve"}
                  </button>
                  <button
                    type="button"
                    style={{ minHeight: 40 }}
                    disabled={reportActionBusyId === reportItem.id}
                    onClick={() => void reviewReport(reportItem.id, "DISMISSED")}
                  >
                    Dismiss report
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* ─── Accessible Report Modal ─────────────────────────────────────── */}
      {reportingCommentId && (
        <ReportModal
          commentId={reportingCommentId}
          targetType={comments.find(({ id }) => id === reportingCommentId)?.parentId ? "reply" : "comment"}
          token={token}
          triggerRef={getReportTriggerRef(reportingCommentId)}
          onClose={() => setReportingCommentId(null)}
          onSuccess={(commentId) => {
            setReportingCommentId(null);
            setSuccess("Report sent for administrator review.");
            setComments((prev) =>
              prev.map((c) => (c.id === commentId ? { ...c, hasReported: true } : c)),
            );
            if (isModerator) void loadReports();
          }}
        />
      )}

      {/* ─── Accessible Confirm Dialog ───────────────────────────────────── */}
      {confirmDialog && (
        <ConfirmDialog
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel}
          danger={confirmDialog.danger}
          onConfirm={() => {
            confirmDialog.onConfirm();
            setConfirmDialog(null);
          }}
          onCancel={() => setConfirmDialog(null)}
        />
      )}
    </section>
  );
}
