import { useState } from "react";
import { apiFetch } from "../services/api";

type MentionNotification = {
  id: string;
  createdAt: string;
  commentId: string;
  comment: string;
  lesson: { id: string; title: string } | null;
  author: { id: string; name: string; username: string };
};

export default function MentionNotifications({ token }: { token?: string }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [items, setItems] = useState<MentionNotification[]>([]);

  const toggle = async () => {
    const nextOpen = !open;
    setOpen(nextOpen);
    setError("");
    if (!nextOpen || !token) return;
    setLoading(true);
    try {
      const response = await apiFetch("/notifications/mentions", token) as { data: MentionNotification[] };
      setItems(response.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load notifications.");
    } finally {
      setLoading(false);
    }
  };

  return <div className="mention-notifications" style={{ position: "relative" }}>
    <button type="button" className="notification" aria-label="Notifications" aria-expanded={open} onClick={() => void toggle()}>
      ♧
    </button>
    {open && <section className="panel" aria-label="Mention notifications" style={{ position: "absolute", zIndex: 20, right: 0, top: "100%", width: "min(360px, 90vw)", maxHeight: 360, overflowY: "auto" }}>
      <h3>Mentions ({items.length})</h3>
      {loading && <p role="status">Loading notifications…</p>}
      {error && <p role="alert">{error}</p>}
      {!token && <p>Log in to view your notifications.</p>}
      {token && !loading && !error && items.length === 0 && <p>No approved mentions yet.</p>}
      {items.map((item) => <article className="lesson-row" key={item.id}>
        <strong>{item.author.name} (@{item.author.username}) mentioned you</strong>
        {item.lesson && <p>{item.lesson.title}</p>}
        <p>{item.comment.length > 180 ? `${item.comment.slice(0, 180)}…` : item.comment}</p>
        <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
      </article>)}
    </section>}
  </div>;
}
