const INVISIBLE_CHARACTERS = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;
const LEET_REPLACEMENTS: Record<string, string> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g",
  "@": "a", "$": "s", "!": "i",
};

export type CommentSafetyViolation = "PROFANITY" | "SPAM" | "LINK" | "REPEATED_SYMBOLS";

function normalizeForModeration(value: string): string {
  return value
    .normalize("NFKC")
    .replace(INVISIBLE_CHARACTERS, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .replace(/[01345789@$!]/gu, (character) => LEET_REPLACEMENTS[character] ?? character);
}

function normalizeForDuplicateCheck(content: string) {
  return content.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/gu, " ");
}

export function inspectCommentContent(
  content: string,
  options: { blockedTerms?: string[]; spamTerms?: string[] } = {},
): { normalized: string; violations: CommentSafetyViolation[] } {
  const normalized = content.normalize("NFKC").trim().replace(/\s+/gu, " ");
  const characters = [...normalized];
  if (!normalized || characters.length > 2000) {
    return { normalized, violations: ["SPAM"] };
  }

  const cleaned = normalizeForModeration(normalized);
  const words = cleaned.match(/[\p{L}\p{N}]+/gu) ?? [];
  const spaced = words.join(" ");
  const containsTerm = (terms: string[]) => terms.some((term) => {
    const normalizedTerm = normalizeForModeration(term).replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/gu, " ");
    if (!normalizedTerm) return false;
    const escaped = normalizedTerm.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const wholePhrase = new RegExp(`(?:^| )${escaped}(?:$| )`, "u").test(spaced);
    const obfuscatedPhrase = normalizedTerm.split(" ").map((word) =>
      [...word].map((character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("[^\\p{L}\\p{N}]*"),
    ).join("\\s+");
    const obfuscated = new RegExp(`(?:^|[^\\p{L}\\p{N}])${obfuscatedPhrase}(?:$|[^\\p{L}\\p{N}])`, "u").test(cleaned);
    return wholePhrase || obfuscated;
  });

  const blockedTerms = [
    "fuck", "shit", "bitch", "asshole", "bastard", "cunt",
    "chutiya", "madarchod", "behenchod", "bhosdi", "gandu", "randi",
    "puta", "mierda", "joder", "pendejo", "putain", "merde", "connard", "scheiße", "arschloch",
    "चूतिया", "मादरचोद", "बहनचोद", "भोसड़ी", "रंडी",
    ...(options.blockedTerms ?? []),
  ];
  const spamTerms = ["click here", "free money", "crypto giveaway", "buy followers", ...(options.spamTerms ?? [])];
  const withoutInvisible = normalized.replace(INVISIBLE_CHARACTERS, "");
  const containsLink = /(?:\b(?:https?|ftp):\/\/|www\.\S+|\b(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b)/iu.test(withoutInvisible);
  const visibleChars = characters.filter((character) => !/\s/u.test(character));
  const unusualCount = visibleChars.filter((character) => /[^\p{L}\p{N}]/u.test(character)).length;
  const repeatedCharacters = /(.)\1{7,}/u.test(normalized.replace(/\s/gu, ""));
  const repeatedPunctuation = /([^\p{L}\p{N}\s])\1{5,}/u.test(normalized);
  const repeatedEmoji = /(\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)\1{3,}/u.test(normalized);
  const emojiCount = [...normalized.matchAll(/\p{Extended_Pictographic}/gu)].length;
  const excessiveEmoji = emojiCount >= 8 || (emojiCount >= 5 && emojiCount / Math.max(1, visibleChars.length) >= 0.5);

  const violations: CommentSafetyViolation[] = [];
  if (containsTerm(blockedTerms)) violations.push("PROFANITY");
  if (containsTerm(spamTerms)) violations.push("SPAM");
  if (containsLink) violations.push("LINK");
  if (repeatedCharacters || repeatedPunctuation || repeatedEmoji || excessiveEmoji ||
    (visibleChars.length > 8 && unusualCount / visibleChars.length > 0.7)) {
    violations.push("REPEATED_SYMBOLS");
  }
  return { normalized, violations };
}

export { normalizeForDuplicateCheck };
