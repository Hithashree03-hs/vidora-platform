const GRANDFATHERED_TAGS = new Set([
  "art-lojban", "cel-gaulish", "en-gb-oed", "i-ami", "i-bnn", "i-default", "i-enochian", "i-hak",
  "i-klingon", "i-lux", "i-mingo", "i-navajo", "i-pwn", "i-tao", "i-tay", "i-tsu", "no-bok",
  "no-nyn", "sgn-be-fr", "sgn-be-nl", "sgn-ch-de", "zh-guoyu", "zh-hakka", "zh-min", "zh-min-nan",
  "zh-xiang",
]);

const isAlpha = (value: string) => /^[A-Za-z]+$/u.test(value);
const isAlphanumeric = (value: string) => /^[A-Za-z0-9]+$/u.test(value);

export function isWellFormedBcp47Tag(value: string): boolean {
  const tag = value.trim();
  const lowerTag = tag.toLowerCase();
  if (GRANDFATHERED_TAGS.has(lowerTag)) return true;

  const subtags = tag.split("-");
  if (subtags.some((subtag) => subtag.length < 1 || subtag.length > 8 || !isAlphanumeric(subtag))) return false;
  if (subtags[0].toLowerCase() === "x") return subtags.length > 1;

  const language = subtags[0];
  if (language.length < 2 || language.length > 8 || !isAlpha(language)) return false;
  let index = 1;

  if (language.length <= 3) {
    let extlangCount = 0;
    while (index < subtags.length && extlangCount < 3 && /^[A-Za-z]{3}$/u.test(subtags[index])) {
      index += 1;
      extlangCount += 1;
    }
  }

  if (index < subtags.length && /^[A-Za-z]{4}$/u.test(subtags[index])) index += 1;
  if (index < subtags.length && /^(?:[A-Za-z]{2}|[0-9]{3})$/u.test(subtags[index])) index += 1;

  const variants = new Set<string>();
  while (index < subtags.length && /^(?:[A-Za-z0-9]{5,8}|[0-9][A-Za-z0-9]{3})$/u.test(subtags[index])) {
    const variant = subtags[index].toLowerCase();
    if (variants.has(variant)) return false;
    variants.add(variant);
    index += 1;
  }

  const extensions = new Set<string>();
  while (index < subtags.length && /^[A-Za-z0-9]$/u.test(subtags[index]) && subtags[index].toLowerCase() !== "x") {
    const singleton = subtags[index].toLowerCase();
    if (extensions.has(singleton)) return false;
    extensions.add(singleton);
    index += 1;
    const start = index;
    while (index < subtags.length && /^[A-Za-z0-9]{2,8}$/u.test(subtags[index])) index += 1;
    if (index === start) return false;
  }

  if (index < subtags.length && subtags[index].toLowerCase() === "x") {
    index += 1;
    if (index === subtags.length) return false;
    while (index < subtags.length && /^[A-Za-z0-9]{1,8}$/u.test(subtags[index])) index += 1;
  }

  return index === subtags.length;
}

export function normalizeCommentLanguage(value: string): string {
  const language = value.trim();
  return language && language !== "und" && isWellFormedBcp47Tag(language) ? language : "en";
}

export function resolveSubmittedCommentLanguage(value: string): string | null {
  const language = value.trim();
  if (!language) return "en";
  if (language.toLowerCase() === "auto" || language.toLowerCase() === "und") return "und";
  return isWellFormedBcp47Tag(language) ? language : null;
}
