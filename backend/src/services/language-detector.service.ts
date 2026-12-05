/**
 * Offline Statistical and Script-Based Language Detector for Vidora Comments.
 * Supports:
 * - en: English (Latin script trigrams)
 * - kn: Kannada (Kannada script Unicode block \u0C80-\u0CFF)
 * - hi: Hindi (Devanagari script Unicode block \u0900-\u097F)
 * - es: Spanish (Latin script trigrams + Spanish diacritics)
 * - fr: French (Latin script trigrams + French diacritics)
 * - de: German (Latin script trigrams + German diacritics)
 * - ja: Japanese (Hiragana \u3040-\u309F, Katakana \u30A0-\u30FF, CJK)
 * - zh-Hans: Simplified Chinese (CJK Ideographs \u4E00-\u9FFF)
 * - und: Undetermined fallback (short, ambiguous, symbols, emojis, numbers)
 */

export const SUPPORTED_DETECTION_LANGUAGES = [
  "en",
  "kn",
  "hi",
  "es",
  "fr",
  "de",
  "ja",
  "zh-Hans",
] as const;

export type DetectedLanguage = (typeof SUPPORTED_DETECTION_LANGUAGES)[number] | "und";

// Top characteristic character trigrams for Latin-script languages (ordered by typical frequency)
const TRIGRAM_PROFILES: Record<"en" | "es" | "fr" | "de", string[]> = {
  en: [
    " th", "the", "he ", " in", "ing", "ng ", " ed", "ed ", " an", "and",
    "nd ", " to", "to ", " of", "of ", "is ", " is", "for", "or ", "at ",
    " at", "on ", " on", "it ", " it", "tha", "hat", "you", "ou ", "wit",
    "ith", "ver", "ery", "as ", "al ", "en ", "es ", "re ", "er ", "ti ",
    "tion", "all", "ll ", " wa", "was", "as ", "hi", "his", "is ", "but",
  ],
  es: [
    " de", "de ", " en", "en ", "el ", " el", " la", "la ", "que", "ue ",
    " ue", "es ", " es", "con", "on ", "los", "os ", "del", "por", "una",
    "na ", "las", "as ", "para", "ara", "ra ", "ado", "do ", "ion", "cion",
    "est", "sta", "te ", " te", "al ", " al", "se ", " se", "un ", " un",
    "nte", "com", "ien", "tod", "odo", "sus", "mas", "ero", "muy", "uy ",
  ],
  fr: [
    " de", "de ", "le ", " le", " la", "la ", "les", "es ", "et ", " et",
    "des", " en", "en ", "du ", " du", "que", "ue ", "qui", " ui", "est",
    "st ", "une", "ne ", " un", "un ", "dan", "ans", "ns ", "pas", "as ",
    "pou", "our", "ur ", "par", "ar ", " ce", "ce ", "qu ", "il ", " il",
    "sur", "ont", "nt ", "com", "om ", "av", "ave", "vec", "ec ", "ous",
  ],
  de: [
    "der", "er ", "die", "ie ", "das", "as ", "und", "nd ", "ein", "in ",
    "den", "en ", "von", "on ", "mit", "it ", "ist", "st ", "des", "es ",
    "nic", "ich", "cht", "ht ", "auf", "uf ", "für", "ür ", "dem", "em ",
    "aus", "us ", "nac", "ach", "ch ", "ber", "zu ", " zu", "an ", " an",
    "wer", "erd", "rde", "wie", "ie ", "sie", "abe", "ben", "hab", "wir",
  ],
};

// Distinctive diacritic character patterns
const SPANISH_DIACRITICS = /[áéíóúüñ¿¡]/iu;
const FRENCH_DIACRITICS = /[àèùâêîôûëïçœæ]/iu;
const GERMAN_DIACRITICS = /[äöüß]/iu;

// Script Unicode regex matchers (global for counting occurrences via String.prototype.match)
const KANNADA_CHARACTERS = /[\u0C80-\u0CFF]/gu;
const DEVANAGARI_CHARACTERS = /[\u0900-\u097F]/gu;
const HIRAGANA_CHARACTERS = /[\u3040-\u309F]/gu;
const KATAKANA_CHARACTERS = /[\u30A0-\u30FF]/gu;
const CJK_CHARACTERS = /[\u4E00-\u9FFF]/gu;

// Stateless non-global matchers for .test() checks
const HAS_KANNADA_CHARACTERS = new RegExp(KANNADA_CHARACTERS.source, "u");
const HAS_DEVANAGARI_CHARACTERS = new RegExp(DEVANAGARI_CHARACTERS.source, "u");
const HAS_HIRAGANA_CHARACTERS = new RegExp(HIRAGANA_CHARACTERS.source, "u");
const HAS_KATAKANA_CHARACTERS = new RegExp(KATAKANA_CHARACTERS.source, "u");
const HAS_CJK_CHARACTERS = new RegExp(CJK_CHARACTERS.source, "u");

// Common Simplified Chinese distinctive characters (not used in Japanese or traditional)
const SIMPLIFIED_CHINESE_MARKERS = /[这是一们个为和大课程很好谢谢说时会经过对学习]/u;

/**
 * Normalizes text for language detection: strips URLs, mentions, emojis, control codes,
 * and collapses multiple whitespace.
 */
export function normalizeTextForDetection(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/(?:https?:\/\/|www\.)\S+/giu, " ")
    .replace(/@[\p{L}\p{N}_]+/gu, " ")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Extracts character trigrams from text with word padding.
 */
function extractTrigrams(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const words = text.toLowerCase().split(/\s+/u).filter((w) => w.length > 0);

  for (const word of words) {
    const padded = `  ${word}  `;
    for (let i = 0; i <= padded.length - 3; i++) {
      const tri = padded.slice(i, i + 3);
      counts.set(tri, (counts.get(tri) ?? 0) + 1);
    }
  }

  return counts;
}

/**
 * Calculates a match score for a candidate Latin language profile.
 * Higher score indicates greater similarity.
 */
function scoreLatinLanguage(trigrams: Map<string, number>, targetLang: "en" | "es" | "fr" | "de"): number {
  const profile = TRIGRAM_PROFILES[targetLang];
  let score = 0;

  profile.forEach((tri, index) => {
    const count = trigrams.get(tri);
    if (count) {
      // Weight by inverse rank in profile
      score += count * (profile.length - index);
    }
  });

  return score;
}

/**
 * Detects the language of a comment string.
 * Returns BCP 47 tag: 'en', 'kn', 'hi', 'es', 'fr', 'de', 'ja', 'zh-Hans', or 'und'.
 */
export function detectLanguage(text: string): DetectedLanguage {
  if (!text || typeof text !== "string") {
    return "und";
  }

  const rawClean = text.normalize("NFKC").trim();
  if (!rawClean) {
    return "und";
  }

  // 1. Check Non-Latin Scripts First (Unambiguous Unicode Blocks)
  const kannadaMatches = rawClean.match(KANNADA_CHARACTERS);
  if (kannadaMatches && kannadaMatches.length >= 2) {
    return "kn";
  }

  const devanagariMatches = rawClean.match(DEVANAGARI_CHARACTERS);
  if (devanagariMatches && devanagariMatches.length >= 2) {
    return "hi";
  }

  const hiraganaMatches = rawClean.match(HIRAGANA_CHARACTERS);
  const katakanaMatches = rawClean.match(KATAKANA_CHARACTERS);
  const cjkMatches = rawClean.match(CJK_CHARACTERS);

  // If text contains Hiragana or Katakana, it is definitively Japanese
  if ((hiraganaMatches && hiraganaMatches.length >= 1) || (katakanaMatches && katakanaMatches.length >= 2)) {
    return "ja";
  }

  // If text has CJK characters without Kana
  if (cjkMatches && cjkMatches.length >= 2) {
    if (SIMPLIFIED_CHINESE_MARKERS.test(rawClean) || cjkMatches.length >= 3) {
      return "zh-Hans";
    }
  }

  // 2. Process Latin Script Text
  const cleaned = normalizeTextForDetection(rawClean);
  // Must contain at least 4 letters to perform statistical analysis safely
  const lettersOnly = cleaned.replace(/\s+/gu, "");
  if (lettersOnly.length < 4) {
    return "und";
  }

  // Strong diacritic indicators for European languages
  const hasGermanDiacritics = GERMAN_DIACRITICS.test(cleaned);
  const hasSpanishDiacritics = SPANISH_DIACRITICS.test(cleaned);
  const hasFrenchDiacritics = FRENCH_DIACRITICS.test(cleaned);

  const trigrams = extractTrigrams(cleaned);
  const scores: Record<"en" | "es" | "fr" | "de", number> = {
    en: scoreLatinLanguage(trigrams, "en"),
    es: scoreLatinLanguage(trigrams, "es") + (hasSpanishDiacritics ? 40 : 0),
    fr: scoreLatinLanguage(trigrams, "fr") + (hasFrenchDiacritics ? 40 : 0),
    de: scoreLatinLanguage(trigrams, "de") + (hasGermanDiacritics ? 40 : 0),
  };

  const sortedCandidates = (Object.keys(scores) as Array<"en" | "es" | "fr" | "de">)
    .sort((a, b) => scores[b] - scores[a]);

  const topLang = sortedCandidates[0];
  const topScore = scores[topLang];
  const runnerUpScore = scores[sortedCandidates[1]];

  // If even the top score is essentially zero, text is ambiguous or unclassifiable
  if (topScore < 15) {
    return "und";
  }

  // Ambiguity check: if top two are non-zero and too close together on a short text without diacritics
  if (lettersOnly.length < 12 && topScore > 0 && runnerUpScore > 0 && (topScore - runnerUpScore) / topScore < 0.15) {
    return "und";
  }

  return topLang;
}

/**
 * Checks whether an explicit language tag fundamentally contradicts the text's script.
 * For example, claiming "en" for Devanagari or Kannada script.
 */
export function isScriptMismatch(text: string, declaredLanguage: string): boolean {
  const norm = text.normalize("NFKC");
  const lang = declaredLanguage.toLowerCase().split("-")[0];

  const hasKannada = HAS_KANNADA_CHARACTERS.test(norm);
  const hasDevanagari = HAS_DEVANAGARI_CHARACTERS.test(norm);
  const hasJapanese = HAS_HIRAGANA_CHARACTERS.test(norm) || HAS_KATAKANA_CHARACTERS.test(norm);
  const hasCjk = HAS_CJK_CHARACTERS.test(norm);

  if (hasKannada && lang !== "kn") return true;
  if (hasDevanagari && lang !== "hi" && lang !== "mr" && lang !== "ne") return true;
  if (hasJapanese && lang !== "ja") return true;
  if (hasCjk && !hasJapanese && lang !== "zh") return true;

  if (/[\u0600-\u06FF]/u.test(norm) && !["ar", "ur"].includes(lang)) return true;
  if (/[\u0980-\u09FF]/u.test(norm) && lang !== "bn") return true;
  if (/[\u0A80-\u0AFF]/u.test(norm) && lang !== "gu") return true;
  if (/[\u0B00-\u0B7F]/u.test(norm) && lang !== "or") return true;
  if (/[\u0B80-\u0BFF]/u.test(norm) && lang !== "ta") return true;
  if (/[\u0C00-\u0C7F]/u.test(norm) && lang !== "te") return true;
  if (/[\u0D00-\u0D7F]/u.test(norm) && lang !== "ml") return true;
  if (/[\u0D80-\u0DFF]/u.test(norm) && lang !== "si") return true;
  if (/[\uAC00-\uD7AF]/u.test(norm) && lang !== "ko") return true;
  if (/[\u0400-\u04FF]/u.test(norm) && !["bg", "ru", "uk"].includes(lang)) return true;
  if (/[\u0E00-\u0E7F]/u.test(norm) && lang !== "th") return true;

  return false;
}
