import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { apiFetch } from "../services/api";
import { normalizeCommentLanguage } from "./comments/commentLanguage";

type LessonComment = {
  id: string;
  content: string;
  language: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  userId: string;
  parentId: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  likes: number;
  dislikes: number;
  myReaction: "LIKE" | "DISLIKE" | null;
  user: { id: string; name: string; username: string; avatarUrl: string | null; location: string | null };
  lesson?: { id: string; title: string; course: { title: string } };
};
type Report = {
  id: string;
  reason: string;
  details: string | null;
  createdAt: string;
  reporter: { name: string; username: string };
  comment: { id: string; content: string; lesson: { title: string } | null };
};
type CommentHistory = {
  revisions: Array<{ content: string; language: string; createdAt: string; editor: { name: string; username: string } }>;
  moderationActions: Array<{ action: string; reason: string | null; createdAt: string; actor: { name: string } }>;
  reports: Array<{ reason: string; details: string | null; status: string; createdAt: string; reviewedAt: string | null }>;
};
const translationLanguages = ["en", "hi", "es", "fr", "de", "ja", "zh-Hans"];

declare global {
  interface Window {
    turnstile?: {
      render: (element: HTMLElement, options: { sitekey: string; callback: (token: string) => void; "expired-callback"?: () => void }) => string;
      remove: (widgetId: string) => void;
      reset: (widgetId: string) => void;
    };
  }
}

export default function LessonComments({
  lessonId, token, userId, email,
}: { lessonId: string; token: string; userId: string; email: string }) {
  const [comments, setComments] = useState<LessonComment[]>([]);
  const [draft, setDraft] = useState("");
  const [language, setLanguage] = useState("en");
  const [sort, setSort] = useState("newest");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [translationLanguage, setTranslationLanguage] = useState("en");
  const [languageSaving, setLanguageSaving] = useState(false);
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [queue, setQueue] = useState<LessonComment[] | null>(null);
  const [reports, setReports] = useState<Report[] | null>(null);
  const [history, setHistory] = useState<CommentHistory | null>(null);
  const [historyCommentId, setHistoryCommentId] = useState<string | null>(null);
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editLanguage, setEditLanguage] = useState("en");
  const [commentActionBusyId, setCommentActionBusyId] = useState<string | null>(null);
  const [commentActionErrors, setCommentActionErrors] = useState<Record<string, string>>({});
  const [commentActionStatuses, setCommentActionStatuses] = useState<Record<string, string>>({});
  const [reportingCommentId, setReportingCommentId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState("SPAM");
  const [reportDetails, setReportDetails] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const captchaElement = useRef<HTMLDivElement>(null);
  const captchaWidget = useRef<string | null>(null);
  const captchaSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
  const moderatorEmails = (import.meta.env.VITE_COMMENT_MODERATOR_EMAILS ?? "")
    .split(",").map((value: string) => value.trim().toLowerCase()).filter(Boolean);
  const isModerator = moderatorEmails.includes(email.toLowerCase());

  const loadComments = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiFetch(`/comments/lessons/${encodeURIComponent(lessonId)}?sort=${sort}`, token) as { data: LessonComment[] };
      setComments(response.data);
      setError("");
      return response.data;
    } finally {
      setLoading(false);
    }
  }, [lessonId, sort, token]);

  useEffect(() => {
    setComments([]);
    void loadComments().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load comments."));
  }, [loadComments]);

  useEffect(() => {
    void apiFetch("/security/account", token)
      .then((response) => {
        const preference = (response as { data: { preferences?: { preferredLanguage?: string } } }).data.preferences?.preferredLanguage;
        if (preference) setTranslationLanguage(normalizeCommentLanguage(preference));
      })
      .catch(() => setError("Unable to load your saved translation language. Using English for now."));
  }, [token]);

  useEffect(() => {
    if (!captchaRequired || !captchaSiteKey || !captchaElement.current) return;
    const mount = () => {
      if (!window.turnstile || !captchaElement.current || captchaWidget.current) return;
      captchaWidget.current = window.turnstile.render(captchaElement.current, {
        sitekey: captchaSiteKey,
        callback: setCaptchaToken,
        "expired-callback": () => setCaptchaToken(""),
      });
    };
    let script = document.querySelector<HTMLScriptElement>('script[data-turnstile="true"]');
    if (!script) {
      script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.dataset.turnstile = "true";
      script.addEventListener("load", mount, { once: true });
      document.head.appendChild(script);
    } else mount();
    return () => {
      if (captchaWidget.current && window.turnstile) window.turnstile.remove(captchaWidget.current);
      captchaWidget.current = null;
    };
  }, [captchaRequired, captchaSiteKey]);

  const post = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const response = await apiFetch(`/comments/lessons/${encodeURIComponent(lessonId)}`, token, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: draft, language: normalizeCommentLanguage(language), parentId: replyTo ?? undefined, captchaToken: captchaToken || undefined }),
      }) as { message?: string };
      setDraft("");
      setReplyTo(null);
      setCaptchaToken("");
      if (captchaWidget.current && window.turnstile) window.turnstile.reset(captchaWidget.current);
      setLanguage((current) => normalizeCommentLanguage(current));
      setSuccess(response.message ?? "Comment submitted for moderator review.");
      void loadComments().catch((cause: unknown) => setError(cause instanceof Error ? `Comment submitted, but the list could not refresh: ${cause.message}` : "Comment submitted, but the list could not refresh."));
    } catch (cause) {
      let message = cause instanceof Error ? cause.message : "Unable to submit comment.";
      if (message === "CAPTCHA_REQUIRED") {
        setCaptchaRequired(true);
        message = "Complete the security check to continue posting.";
      } else if (message === "CAPTCHA_UNAVAILABLE") {
        message = "Posting is temporarily limited because CAPTCHA verification is not configured on the server.";
      } else if (message === "CAPTCHA_INVALID") {
        setCaptchaToken("");
        if (captchaWidget.current && window.turnstile) window.turnstile.reset(captchaWidget.current);
        message = "The security check expired or could not be verified. Please try it again.";
      }
      setError(message);
    } finally { setBusy(false); }
  };

  const act = async (path: string, options?: RequestInit) => {
    try { await apiFetch(path, token, options); await loadComments(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Request failed."); }
  };

  const saveCommentEdit = async (event: FormEvent, comment: LessonComment) => {
    event.preventDefault();
    setCommentActionBusyId(comment.id);
    setCommentActionErrors((current) => ({ ...current, [comment.id]: "" }));
    setCommentActionStatuses((current) => ({ ...current, [comment.id]: "" }));
    try {
      const response = await apiFetch(`/comments/${encodeURIComponent(comment.id)}`, token, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: editDraft, language: normalizeCommentLanguage(editLanguage) }),
      }) as { message?: string };
      setEditingCommentId(null);
      setCommentActionStatuses((current) => ({ ...current, [comment.id]: response.message ?? "Comment updated and sent for review." }));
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
      setCommentActionBusyId(null);
    }
  };

  const deleteOwnComment = async (comment: LessonComment) => {
    if (!window.confirm("Delete this comment? It will be hidden from the lesson.")) return;
    setCommentActionBusyId(comment.id);
    setSuccess("");
    setCommentActionErrors((current) => ({ ...current, [comment.id]: "" }));
    setCommentActionStatuses((current) => ({ ...current, [comment.id]: "" }));
    try {
      await apiFetch(`/comments/${encodeURIComponent(comment.id)}`, token, { method: "DELETE" });
      setSuccess("Comment deleted.");
      setCommentActionStatuses((current) => ({ ...current, [comment.id]: "Comment deleted." }));
      try {
        await loadComments();
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "Unable to refresh comments.";
        setCommentActionErrors((current) => ({ ...current, [comment.id]: `Comment deleted, but the list could not refresh: ${message}` }));
      }
    } catch (cause) {
      setCommentActionErrors((current) => ({ ...current, [comment.id]: cause instanceof Error ? cause.message : "Unable to delete comment." }));
    } finally {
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

  const translate = async (comment: LessonComment) => {
    setTranslatingId(comment.id);
    setError("");
    try {
      const response = await apiFetch(`/comments/lessons/${encodeURIComponent(lessonId)}/${encodeURIComponent(comment.id)}/translate`, token, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetLanguage: translationLanguage }),
      }) as { data: { translatedText: string } };
      setTranslations((current) => ({ ...current, [`${comment.id}:${translationLanguage}`]: response.data.translatedText }));
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Translation failed."); }
    finally { setTranslatingId(null); }
  };

  const submitReport = async (event: FormEvent, commentId: string) => {
    event.preventDefault();
    setReportBusy(true);
    setError("");
    setSuccess("");
    try {
      await apiFetch(`/comments/${encodeURIComponent(commentId)}/report`, token, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reportReason, details: reportDetails.trim() || undefined }),
      });
      setReportingCommentId(null);
      setReportDetails("");
      setSuccess("Report sent for administrator review.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to report comment.");
    } finally {
      setReportBusy(false);
    }
  };

  const moderate = async (id: string, status: "APPROVED" | "REJECTED") => {
    try {
      await apiFetch(`/comments/${encodeURIComponent(id)}/moderation`, token, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }),
      });
      setQueue((current) => current?.filter((comment) => comment.id !== id) ?? null);
      await loadComments();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to moderate comment.");
    }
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
          <select id="translation-language" value={translationLanguage} disabled={languageSaving} onChange={(event) => {
        const value = event.target.value;
        setLanguageSaving(true);
        setError("");
        void apiFetch("/security/language", token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preferredLanguage: value }) })
          .then(() => setTranslationLanguage(value))
          .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to save your translation language."))
          .finally(() => setLanguageSaving(false));
          }}>
            {!translationLanguages.includes(translationLanguage) && <option value={translationLanguage}>{translationLanguage}</option>}
            <option value="en">English</option><option value="hi">Hindi</option><option value="es">Spanish</option><option value="fr">French</option><option value="de">German</option><option value="ja">Japanese</option><option value="zh-Hans">Chinese (Simplified)</option>
          </select>
        </label>
      </div>
      {languageSaving && <p role="status">Saving translation language…</p>}
      {loading && <p role="status">Loading comments…</p>}
      {error && comments.length === 0 && !loading && <button type="button" onClick={() => void loadComments().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load comments."))}>Retry loading comments</button>}
      {!loading && !error && comments.length === 0 && <p>No approved comments yet. Comments you submit will appear here while they await review.</p>}
      {comments.map((comment) => (
        <article className={`lesson-comment${comment.parentId ? " lesson-comment-reply" : ""}`} key={comment.id}>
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
          <p lang={translations[`${comment.id}:${translationLanguage}`] ? translationLanguage : comment.language === "und" ? undefined : comment.language}>{comment.deletedAt ? "[comment deleted]" : (translations[`${comment.id}:${translationLanguage}`] ?? comment.content)}</p>
          {comment.status === "PENDING" && <small>Awaiting moderator review</small>}
          {comment.status === "REJECTED" && <small>Not approved by a moderator</small>}
          {commentActionErrors[comment.id] && <p role="alert">{commentActionErrors[comment.id]}</p>}
          {commentActionStatuses[comment.id] && <p role="status">{commentActionStatuses[comment.id]}</p>}
          {editingCommentId === comment.id && !comment.deletedAt && <form className="comments-form" onSubmit={(event) => void saveCommentEdit(event, comment)}>
            <label htmlFor={`edit-comment-${comment.id}`}>Edit comment</label>
            <textarea id={`edit-comment-${comment.id}`} value={editDraft} maxLength={2000} rows={3} required onChange={(event) => setEditDraft(event.target.value)} />
            <label htmlFor={`edit-comment-language-${comment.id}`}>Comment language (BCP 47 code)</label>
            <input id={`edit-comment-language-${comment.id}`} value={editLanguage} maxLength={35} onChange={(event) => setEditLanguage(event.target.value)} />
            <div className="comment-actions">
              <button type="submit" disabled={commentActionBusyId !== null || !editDraft.trim()}>{commentActionBusyId === comment.id ? "Saving..." : "Save edit"}</button>
              <button type="button" disabled={commentActionBusyId !== null} onClick={() => setEditingCommentId(null)}>Cancel</button>
            </div>
          </form>}
          {!comment.deletedAt && comment.status === "APPROVED" && <div className="comment-actions">
            <button type="button" aria-pressed={comment.myReaction === "LIKE"} onClick={() => void act(`/comments/${comment.id}/reaction`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "LIKE" }) })}>Like {comment.likes}</button>
            <button type="button" aria-pressed={comment.myReaction === "DISLIKE"} onClick={() => void act(`/comments/${comment.id}/reaction`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "DISLIKE" }) })}>Dislike {comment.dislikes}</button>
            <button type="button" onClick={() => setReplyTo(comment.id)}>Reply</button>
            <button type="button" disabled={translatingId === comment.id} onClick={() => void translate(comment)}>{translatingId === comment.id ? "Translating…" : "Translate"}</button>
            {comment.userId !== userId && <button type="button" onClick={() => {
              setReportingCommentId((current) => current === comment.id ? null : comment.id);
              setReportReason("SPAM");
              setReportDetails("");
            }}>Report</button>}
          </div>}
          {reportingCommentId === comment.id && <form className="comments-form comment-report-form" onSubmit={(event) => void submitReport(event, comment.id)}>
            <label htmlFor={`report-reason-${comment.id}`}>Why are you reporting this comment?</label>
            <select id={`report-reason-${comment.id}`} value={reportReason} onChange={(event) => setReportReason(event.target.value)}>
              <option value="SPAM">Spam</option><option value="HARASSMENT">Harassment</option>
              <option value="OFFENSIVE">Offensive content</option><option value="OTHER">Other</option>
            </select>
            <label htmlFor={`report-details-${comment.id}`}>Details (optional)</label>
            <textarea id={`report-details-${comment.id}`} value={reportDetails} maxLength={500} rows={2} onChange={(event) => setReportDetails(event.target.value)} />
            <div className="comment-actions">
              <button type="submit" disabled={reportBusy}>{reportBusy ? "Sending..." : "Send report"}</button>
              <button type="button" disabled={reportBusy} onClick={() => setReportingCommentId(null)}>Cancel</button>
            </div>
          </form>}
          {comment.userId === userId && <div className="comment-actions">
            {!comment.deletedAt && !editingCommentId && <button type="button" disabled={commentActionBusyId !== null} onClick={() => {
              setEditDraft(comment.content);
              setEditLanguage(comment.language);
              setEditingCommentId(comment.id);
            }}>Edit</button>}
            {!comment.deletedAt && <button type="button" disabled={commentActionBusyId !== null} onClick={() => void deleteOwnComment(comment)}>{commentActionBusyId === comment.id ? "Deleting..." : "Delete"}</button>}
            <button type="button" disabled={historyLoadingId !== null} onClick={() => void toggleCommentHistory(comment.id)}>{historyCommentId === comment.id ? "Hide history" : historyLoadingId === comment.id ? "Loading history..." : "History"}</button>
          </div>}
          {historyCommentId === comment.id && <section className="comment-history" aria-label="Comment history">
            <h4>Comment history</h4>
            {!historyLoadingId && history?.reports.map((reportItem, index) => <p key={`${reportItem.createdAt}-${index}`}>Report {reportItem.reason} ({reportItem.status}) on <time dateTime={reportItem.createdAt}>{new Date(reportItem.createdAt).toLocaleString()}</time>{reportItem.details ? `: ${reportItem.details}` : ""}</p>)}
            {historyLoadingId === comment.id && <p role="status">Loading comment history...</p>}
            {!historyLoadingId && history && history.revisions.length === 0 && history.moderationActions.length === 0 && history.reports.length === 0 && <p>No edit or moderation history is available.</p>}
            {!historyLoadingId && history?.revisions.map((revision, index) => <p key={`${revision.createdAt}-${index}`}><time dateTime={revision.createdAt}>{new Date(revision.createdAt).toLocaleString()}</time> ({revision.language}) by @{revision.editor.username}: {revision.content}</p>)}
            {!historyLoadingId && history?.moderationActions.map((action, index) => <p key={`${action.createdAt}-${index}`}>{action.action} — {action.actor.name}{action.reason ? `: ${action.reason}` : ""}</p>)}
          </section>}
        </article>
      ))}
      <form className="comments-form" onSubmit={(event) => void post(event)}>
        <label htmlFor="lesson-comment">{replyTo ? "Reply to comment" : "Add a comment"} (use @username to mention)</label>
        {replyTo && <p>Replying to @{comments.find(({ id }) => id === replyTo)?.user.username ?? "comment"} <button type="button" onClick={() => setReplyTo(null)}>Cancel reply</button></p>}
        <textarea id="lesson-comment" value={draft} maxLength={2000} rows={3} required onChange={(event) => setDraft(event.target.value)} />
        <label htmlFor="comment-language">Comment language (BCP 47 code)</label>
        <input id="comment-language" value={language} maxLength={35} placeholder="en, hi, zh-Hans" onChange={(event) => setLanguage(event.target.value)} />
        {captchaRequired && <>
          <p role="status">Complete the security check to continue posting.</p>
          {captchaSiteKey ? <div ref={captchaElement} /> : <p>Posting is temporarily limited because the CAPTCHA site key is not configured.</p>}
        </>}
        <button type="submit" disabled={busy || !draft.trim() || (captchaRequired && (!captchaSiteKey || !captchaToken))}>{busy ? "Submitting..." : "Submit for review"}</button>
      </form>
      {isModerator && <div>
        <button type="button" onClick={() => void apiFetch("/comments/moderation/pending", token).then((response) => setQueue((response as { data: LessonComment[] }).data)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load moderation queue."))}>Load moderation queue</button>
        {queue?.map((comment) => <article key={comment.id}><p>{comment.lesson?.course.title} / {comment.lesson?.title}: {comment.content}</p><button type="button" onClick={() => void moderate(comment.id, "APPROVED")}>Approve</button><button type="button" onClick={() => void moderate(comment.id, "REJECTED")}>Reject</button></article>)}
        <button type="button" onClick={() => void apiFetch("/comments/moderation/reports", token).then((response) => setReports((response as { data: Report[] }).data)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load report queue."))}>Load reports</button>
        {reports?.map((reportItem) => <p key={`report-details-${reportItem.id}`}><time dateTime={reportItem.createdAt}>{new Date(reportItem.createdAt).toLocaleString()}</time> | @{reportItem.reporter.username}{reportItem.details ? ` | ${reportItem.details}` : ""}</p>)}
        {reports?.map((reportItem) => <article key={reportItem.id}><p>{reportItem.reason}: {reportItem.comment.content} — by {reportItem.reporter.name}</p><button type="button" onClick={() => void apiFetch(`/comments/moderation/reports/${reportItem.id}`, token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "RESOLVED", removeComment: true }) }).then(() => setReports((current) => current?.filter((item) => item.id !== reportItem.id) ?? null)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to moderate report."))}>Remove comment and resolve</button><button type="button" onClick={() => void apiFetch(`/comments/moderation/reports/${reportItem.id}`, token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "DISMISSED" }) }).then(() => setReports((current) => current?.filter((item) => item.id !== reportItem.id) ?? null))}>Dismiss report</button></article>)}
      </div>}
    </section>
  );
}
