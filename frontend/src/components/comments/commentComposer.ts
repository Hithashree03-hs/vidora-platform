export const COMMENT_EMOJIS = [
  "😀", "😂", "🥰", "😍", "😊", "😉", "😎", "🤔", "😢", "😮",
  "👍", "👎", "👏", "🙌", "🙏", "💪", "❤️", "💯", "🔥", "🎉",
  "✨", "🌟", "💡", "✅", "❓", "🎓", "📚", "🚀",
] as const;

export function insertTextAtSelection(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  insertedText: string,
): { text: string; cursorPosition: number } {
  const start = Math.max(0, Math.min(text.length, selectionStart));
  const end = Math.max(start, Math.min(text.length, selectionEnd));
  const nextText = `${text.slice(0, start)}${insertedText}${text.slice(end)}`;
  return { text: nextText, cursorPosition: start + insertedText.length };
}
