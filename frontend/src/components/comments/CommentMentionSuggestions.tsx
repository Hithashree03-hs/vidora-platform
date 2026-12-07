import type { MentionSuggestion } from "./commentMentionAutocomplete";

type Props = {
  query: string;
  suggestions: MentionSuggestion[];
  activeIndex: number;
  loading: boolean;
  error: string;
  onActiveIndexChange: (index: number) => void;
  onSelect: (suggestion: MentionSuggestion) => void;
};

export default function CommentMentionSuggestions({
  query,
  suggestions,
  activeIndex,
  loading,
  error,
  onActiveIndexChange,
  onSelect,
}: Props) {
  return (
    <div
      className="mention-suggestions"
      role="listbox"
      aria-label="User suggestions"
      style={{
        position: "absolute",
        bottom: "100%",
        left: 0,
        right: 0,
        marginBottom: 6,
        background: "var(--panel)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 6px 16px rgba(0,0,0,0.18)",
        maxHeight: 180,
        overflowY: "auto",
        zIndex: 30,
      }}
    >
      {loading && suggestions.length === 0 ? (
        <div className="mention-suggestions-empty" role="status" style={{ padding: "8px 12px", color: "var(--muted)", fontSize: 13 }}>
          Searching eligible users…
        </div>
      ) : error ? (
        <div className="mention-suggestions-empty" role="alert" style={{ padding: "8px 12px", color: "var(--muted)", fontSize: 13 }}>
          {error}
        </div>
      ) : suggestions.length === 0 ? (
        <div className="mention-suggestions-empty" role="status" style={{ padding: "8px 12px", color: "var(--muted)", fontSize: 13 }}>
          {query.trim()
            ? "No eligible users match this name or username. Try another part of their name."
            : "No eligible users are available to mention in this lesson."}
        </div>
      ) : (
        suggestions.map((user, index) => (
          <div
            key={user.id}
            role="option"
            aria-selected={index === activeIndex}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "8px 12px",
              cursor: "pointer",
              background: index === activeIndex ? "var(--panel2)" : "transparent",
            }}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onActiveIndexChange(index)}
            onClick={() => onSelect(user)}
          >
            <span className="comment-avatar" style={{ width: 24, height: 24, fontSize: 11 }}>
              {user.name.charAt(0).toUpperCase()}
              {user.avatarUrl && <img src={user.avatarUrl} alt="" width={24} height={24} />}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>{user.name}</strong> <small style={{ color: "var(--muted)" }}>@{user.username}</small>
              {user.isModerator && <small className="mention-mod-badge" style={{ marginLeft: 6, color: "var(--accent, #6366f1)", fontWeight: 600 }}> Mod</small>}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
