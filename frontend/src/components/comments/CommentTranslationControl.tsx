import type { CommentTranslationLanguage } from "../../services/commentLanguages";

export type CommentTranslationControlProps = {
  commentId: string;
  itemKind: "comment" | "reply";
  targetLanguage: string;
  languages: CommentTranslationLanguage[];
  languagesAvailable?: boolean;
  languagesLoading?: boolean;
  loading: boolean;
  canTranslate?: boolean;
  disabledMessage?: string;
  error?: string;
  translatedText?: string;
  sourceLabel?: string;
  showingTranslation?: boolean;
  onTargetLanguageChange: (language: string) => void;
  onTranslate: () => void;
  onToggleTranslation?: () => void;
};

export default function CommentTranslationControl({
  commentId,
  itemKind,
  targetLanguage,
  languages,
  languagesAvailable = true,
  languagesLoading = false,
  loading,
  canTranslate = true,
  disabledMessage = "Already in this language",
  error,
  translatedText,
  sourceLabel,
  showingTranslation = false,
  onTargetLanguageChange,
  onTranslate,
  onToggleTranslation,
}: CommentTranslationControlProps) {
  const selectId = `translation-target-${commentId}`;

  return (
    <section className="comment-translation" aria-label={`Translate ${itemKind}`}>
      <label htmlFor={selectId}>Translate this {itemKind} to
        <select
          id={selectId}
          aria-label={`Translate ${itemKind} to`}
          value={languagesAvailable ? targetLanguage : ""}
          disabled={loading || !languagesAvailable}
          onChange={(event) => onTargetLanguageChange(event.target.value)}
        >
          {!languagesAvailable ? <option value="">{languagesLoading ? "Checking provider languages…" : "Provider language list unavailable"}</option> : <>
            {languages.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
          </>}
        </select>
      </label>
      {!translatedText ? (
        <button type="button" disabled={loading || !canTranslate} onClick={onTranslate}>
          {loading ? "Translating…" : error ? "Retry translation" : canTranslate ? "Translate" : disabledMessage}
        </button>
      ) : (
        <div className="comment-translation-result">
          <div className="comment-translation-result-heading">
            <strong>Translated from {sourceLabel ?? "auto-detected language"}</strong>
            {onToggleTranslation && (
              <button type="button" onClick={onToggleTranslation}>
                {showingTranslation ? "Show Original" : "Show Translation"}
              </button>
            )}
          </div>
          {showingTranslation && <p lang={targetLanguage}>{translatedText}</p>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
