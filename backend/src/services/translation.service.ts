/**
 * Reusable Translation Service and Provider Abstraction for Vidora Comments.
 *
 * Requirements:
 * - Separates translation logic from the comment service and controller.
 * - Reusable TranslationProvider interface.
 * - Validates source and target language codes.
 * - Rejects unsupported target languages.
 * - Prevents redundant translations where source and target are identical.
 * - Rejects empty text or input exceeding 2000 characters.
 * - Safe error handling: never exposes API keys or internal stack traces to frontend clients.
 * - 10-second request timeout to avoid hanging requests.
 */

import { CommentAccessError } from "./comment.service.js";

export const SUPPORTED_TRANSLATION_LANGUAGES = [
  "ar", // Arabic
  "bn", // Bengali
  "bg", // Bulgarian
  "ca", // Catalan
  "cs", // Czech
  "da", // Danish
  "nl", // Dutch
  "en", // English
  "et", // Estonian
  "fi", // Finnish
  "fr", // French
  "de", // German
  "el", // Greek
  "he", // Hebrew
  "hi", // Hindi
  "hu", // Hungarian
  "id", // Indonesian
  "it", // Italian
  "ja", // Japanese
  "kn", // Kannada
  "ko", // Korean
  "lt", // Lithuanian
  "lv", // Latvian
  "ms", // Malay
  "mr", // Marathi
  "ne", // Nepali
  "no", // Norwegian
  "pl", // Polish
  "pt", // Portuguese
  "ro", // Romanian
  "ru", // Russian
  "sk", // Slovak
  "sl", // Slovenian
  "es", // Spanish
  "sv", // Swedish
  "sw", // Swahili
  "th", // Thai
  "tr", // Turkish
  "uk", // Ukrainian
  "ur", // Urdu
  "vi", // Vietnamese
  "zh-Hans", // Simplified Chinese
  "zh-Hant", // Traditional Chinese
] as const;

type TranslationLanguageCache = {
  endpointSignature: string;
  expiresAt: number;
  languages: Array<{ code: SupportedTranslationLanguage; label: string }>;
};

let translationLanguageCache: TranslationLanguageCache | null = null;

function getTranslationLanguageEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  if (/\/translate\/?$/iu.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/translate\/?$/iu, "/languages");
  } else {
    url.pathname = `${url.pathname.replace(/\/$/u, "")}/languages`;
  }
  url.hash = "";
  return url.toString();
}

function normalizeAdvertisedLanguageCode(value: unknown): SupportedTranslationLanguage | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/_/gu, "-").toLowerCase();
  if (["zh", "zh-cn", "zh-hans", "zh-sg"].includes(normalized)) return "zh-Hans";
  if (["zh-tw", "zh-hant", "zh-hk", "zh-mo"].includes(normalized)) return "zh-Hant";
  const base = normalized.split("-")[0];
  return SUPPORTED_TRANSLATION_LANGUAGES.find((code) => code.toLowerCase() === normalized || code.toLowerCase() === base) ?? null;
}

async function fetchAdvertisedTargetLanguages(endpoint: string): Promise<Set<SupportedTranslationLanguage> | null> {
  try {
    const apiKey = process.env.TRANSLATION_API_KEY?.trim();
    const response = await fetch(getTranslationLanguageEndpoint(endpoint), {
      headers: apiKey ? { "X-API-Key": apiKey } : undefined,
      signal: AbortSignal.timeout(2_500),
    });
    if (!response.ok) return null;
    const body = await response.json() as unknown;
    if (!Array.isArray(body)) return null;

    const targetLanguages = new Set<SupportedTranslationLanguage>();
    for (const entry of body) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as { code?: unknown; targets?: unknown };
      if (Array.isArray(item.targets)) {
        for (const target of item.targets) {
          const supportedCode = normalizeAdvertisedLanguageCode(target);
          if (supportedCode) targetLanguages.add(supportedCode);
        }
      } else {
        const supportedCode = normalizeAdvertisedLanguageCode(item.code);
        if (supportedCode) targetLanguages.add(supportedCode);
      }
    }
    return targetLanguages;
  } catch {
    return null;
  }
}

export async function listSupportedTranslationLanguages(forceRefresh = false): Promise<Array<{ code: SupportedTranslationLanguage; label: string }>> {
  // The built-in provider chain can translate every allow-listed target even
  // when the optional LibreTranslate capability endpoint is unreachable.
  if (!process.env.TRANSLATION_API_URL?.trim()) {
    const displayNames = new Intl.DisplayNames(["en"], { type: "language" });
    return SUPPORTED_TRANSLATION_LANGUAGES.map((code) => ({
      code,
      label: displayNames.of(code) ?? code,
    }));
  }

  const endpoints = getTranslationEndpoints();
  const endpointSignature = endpoints.join("\n");
  if (!forceRefresh && translationLanguageCache?.endpointSignature === endpointSignature && translationLanguageCache.expiresAt > Date.now()) {
    return translationLanguageCache.languages;
  }

  const results = await Promise.allSettled(endpoints.map(fetchAdvertisedTargetLanguages));
  const supportedTargets = new Set<SupportedTranslationLanguage>();
  for (const result of results) {
    if (result.status !== "fulfilled" || !result.value) continue;
    for (const language of result.value) supportedTargets.add(language);
  }

  const displayNames = new Intl.DisplayNames(["en"], { type: "language" });
  const languages = SUPPORTED_TRANSLATION_LANGUAGES
    .filter((code) => supportedTargets.has(code))
    .map((code) => ({ code, label: displayNames.of(code) ?? code }));
  translationLanguageCache = {
    endpointSignature,
    expiresAt: Date.now() + (languages.length ? 10 * 60_000 : 15_000),
    languages,
  };
  return languages;
}

export type SupportedTranslationLanguage = (typeof SUPPORTED_TRANSLATION_LANGUAGES)[number];

export const DEFAULT_TRANSLATION_REQUEST_TIMEOUT_MS = 10_000;

function getTranslationAttemptSignal(parentSignal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const attemptSignal = AbortSignal.timeout(Math.max(1, timeoutMs));
  return parentSignal ? AbortSignal.any([parentSignal, attemptSignal]) : attemptSignal;
}

export interface TranslationRequest {
  text: string;
  sourceLanguage: string;
  targetLanguage: SupportedTranslationLanguage;
  signal?: AbortSignal;
}

export interface TranslationResult {
  translatedText: string;
  sourceLanguage: string;
  detectedLanguage?: string;
  targetLanguage: string;
  provider: string;
}

export interface TranslationProvider {
  readonly name: string;
  isConfigured(): boolean;
  translate(request: TranslationRequest): Promise<TranslationResult>;
}

function translationRateLimitError(): CommentAccessError {
  return new CommentAccessError("Translation rate limit exceeded. Please try again later.", 429);
}

// Both instances are listed by LibreTranslate as public mirrors that do not
// require an API key. Deployments can provide their own endpoint and key.
const DEFAULT_TRANSLATION_ENDPOINTS = [
  "https://translate.fedilab.app/translate",
  "https://translate.cutie.dating/translate",
] as const;
const BHASINI_TRANSLATION_ENDPOINT = "https://mcp.bhasini.com/v1/translate";

function getTranslationEndpoints(): string[] {
  const configured = process.env.TRANSLATION_API_URL?.trim();
  return configured ? [configured] : [...DEFAULT_TRANSLATION_ENDPOINTS];
}

function normalizeMyMemoryLanguage(language: string): string {
  const normalized = language.trim().replace(/_/gu, "-").toLowerCase();
  if (!normalized || normalized === "und") return "en";
  if (normalized === "zh-hant" || normalized === "zh-tw") return "zh-TW";
  if (normalized.startsWith("zh")) return "zh-CN";
  return normalized.split("-")[0] || "en";
}

function detectIndicOrCjkSourceLanguage(text: string): string | null {
  if (/[\u0C80-\u0CFF]/u.test(text)) return "kn";
  if (/[\u0900-\u097F]/u.test(text)) return "hi";
  if (/[\u0980-\u09FF]/u.test(text)) return "bn";
  if (/[\u0A80-\u0AFF]/u.test(text)) return "gu";
  if (/[\u0B80-\u0BFF]/u.test(text)) return "ta";
  if (/[\u0C00-\u0C7F]/u.test(text)) return "te";
  if (/[\u0D00-\u0D7F]/u.test(text)) return "ml";
  if (/[\uAC00-\uD7AF]/u.test(text)) return "ko";
  if (/[\u0E00-\u0E7F]/u.test(text)) return "th";
  if (/[\u3040-\u30FF]/u.test(text)) return "ja";
  if (/[\u3400-\u9FFF]/u.test(text)) return "zh-CN";
  return null;
}

function normalizeComparableLanguage(language: string): string {
  const normalized = language.trim().replace(/_/gu, "-").toLowerCase();
  if (!normalized || normalized === "und") return "und";
  if (normalized === "zh-hans" || normalized === "zh-cn" || normalized === "zh-sg" || normalized === "zh") {
    return "zh-hans";
  }
  if (normalized === "zh-hant" || normalized === "zh-tw" || normalized === "zh-hk" || normalized === "zh-mo") {
    return "zh-hant";
  }
  return normalized.split("-")[0];
}

export function isSameTranslationLanguage(sourceLanguage: string, targetLanguage: string): boolean {
  const source = sourceLanguage.trim().toLowerCase();
  const target = targetLanguage.trim().toLowerCase();
  if (!source || source === "und" || !target || target === "und") return false;
  return normalizeComparableLanguage(source) === normalizeComparableLanguage(target);
}

function splitMyMemoryText(text: string, maxBytes = 450): string[] {
  const encoder = new TextEncoder();
  const words = text.trim().split(/\s+/u).filter(Boolean);
  const safeWords: string[] = [];

  for (const word of words) {
    if (encoder.encode(word).length <= maxBytes) {
      safeWords.push(word);
      continue;
    }
    let part = "";
    for (const character of word) {
      if (part && encoder.encode(part + character).length > maxBytes) {
        safeWords.push(part);
        part = "";
      }
      part += character;
    }
    if (part) safeWords.push(part);
  }

  const chunks: string[] = [];
  let current = "";
  for (const word of safeWords) {
    const next = current ? `${current} ${word}` : word;
    if (current && encoder.encode(next).length > maxBytes) {
      chunks.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export class HttpTranslationProvider implements TranslationProvider {
  readonly name = "http-api";

  isConfigured(): boolean {
    return getTranslationEndpoints().length > 0;
  }

  private normalizeGoogleGtxLanguage(language: string, isSource = false): string {
    const trimmed = language.trim();
    const normalized = trimmed.toLowerCase();
    if (isSource && (normalized === "und" || normalized === "auto" || !normalized)) {
      return "auto";
    }
    if (normalized === "zh-hans" || normalized === "zh-cn" || normalized === "zh") {
      return "zh-CN";
    }
    if (normalized === "zh-hant" || normalized === "zh-tw") {
      return "zh-TW";
    }
    return trimmed;
  }

  private async translateWithGoogleGtx(
    request: TranslationRequest,
  ): Promise<{ translatedText: string; detectedLanguage?: string } | null> {
    const source = this.normalizeGoogleGtxLanguage(request.sourceLanguage, true);
    const target = this.normalizeGoogleGtxLanguage(request.targetLanguage);
    if (source !== "auto" && isSameTranslationLanguage(source, request.targetLanguage)) {
      return null;
    }

    const trimmed = request.text.trim();
    if (!trimmed) return null;

    const chunks = new TextEncoder().encode(trimmed).length <= 1200
      ? [trimmed]
      : splitMyMemoryText(trimmed, 1200);
    if (chunks.length === 0) return null;

    const translatedChunks: string[] = [];
    let detectedLanguage: string | undefined;
    for (const chunk of chunks) {
      try {
        const url = new URL("https://translate.googleapis.com/translate_a/single");
        url.searchParams.set("client", "gtx");
        url.searchParams.set("sl", source);
        url.searchParams.set("tl", target);
        url.searchParams.set("dt", "t");
        url.searchParams.set("q", chunk);

        const response = await fetch(url.toString(), {
          signal: getTranslationAttemptSignal(request.signal, 5_000),
        });
        if (response.status === 429) throw translationRateLimitError();
        if (!response.ok) return null;

        const data = (await response.json()) as unknown;
        if (!Array.isArray(data) || !Array.isArray(data[0])) return null;

        if (!detectedLanguage && typeof data[2] === "string" && data[2].trim()) {
          detectedLanguage = data[2].trim();
        }

        const translatedChunk = (data[0] as unknown[])
          .map((segment) => (Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""))
          .join("")
          .trim();

        if (!translatedChunk) return null;
        translatedChunks.push(translatedChunk);
      }
      catch (error) {
        if (error instanceof CommentAccessError) throw error;
        return null;
      }
    }

    const joined = translatedChunks.join(" ").trim();
    if (!joined) return null;
    return {
      translatedText: joined,
      ...(detectedLanguage ? { detectedLanguage } : {}),
    };
  }

  async translate(request: TranslationRequest): Promise<TranslationResult> {
    const hasConfiguredEndpoint = Boolean(process.env.TRANSLATION_API_URL?.trim());
    const indianLanguages = new Set(["kn", "hi"]);
    if (!hasConfiguredEndpoint) {
      const detectedScript = request.sourceLanguage === "und"
        ? detectIndicOrCjkSourceLanguage(request.text)
        : null;
      const normalizedSource = request.sourceLanguage === "und"
        ? detectedScript ?? "en"
        : normalizeMyMemoryLanguage(request.sourceLanguage);
      const sourceIsIndian = indianLanguages.has(normalizedSource);
      const targetIsIndian = indianLanguages.has(normalizeMyMemoryLanguage(request.targetLanguage));

      if (targetIsIndian) {
        if (request.sourceLanguage === "und" && !detectedScript) {
          const gtxAutoResult = await this.translateWithGoogleGtx(request);
          if (gtxAutoResult) {
            return {
              translatedText: gtxAutoResult.translatedText,
              sourceLanguage: request.sourceLanguage,
              ...(gtxAutoResult.detectedLanguage ? { detectedLanguage: gtxAutoResult.detectedLanguage } : {}),
              targetLanguage: request.targetLanguage,
              provider: "google-gtx",
            };
          }
        }
        let text = request.text;
        let sourceLanguage = normalizedSource;
        if (!["en", "kn", "hi"].includes(sourceLanguage)) {
          const sourceRequest = { ...request, sourceLanguage, targetLanguage: "en" as const };
          const englishText =
            await this.translateWithMyMemory(sourceRequest)
            ?? await this.translateWithLibre(sourceRequest)
            ?? (await this.translateWithGoogleGtx(sourceRequest))?.translatedText;
          if (!englishText) throw new CommentAccessError("Translation is unavailable. Please try again later.", 503);
          text = englishText;
          sourceLanguage = "en";
        }
        const translatedText = await this.translateWithBhasini({ ...request, text, sourceLanguage });
        if (translatedText) {
          return {
            translatedText,
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            provider: sourceLanguage === normalizedSource ? "bhasini" : "mymemory+bhasini",
          };
        }
        const fallbackText = await this.translateWithMyMemory(request) ?? await this.translateWithLibre(request);
        if (fallbackText) {
          return {
            translatedText: fallbackText,
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            provider: "mymemory",
          };
        }
        const gtxFallback = await this.translateWithGoogleGtx(request);
        if (gtxFallback) {
          return {
            translatedText: gtxFallback.translatedText,
            sourceLanguage: request.sourceLanguage,
            ...(gtxFallback.detectedLanguage ? { detectedLanguage: gtxFallback.detectedLanguage } : {}),
            targetLanguage: request.targetLanguage,
            provider: "google-gtx",
          };
        }
        throw new CommentAccessError("Translation is unavailable. Please try again later.", 503);
      }

      if (sourceIsIndian && request.targetLanguage === "en") {
        const translatedText = await this.translateWithBhasini({ ...request, sourceLanguage: normalizedSource });
        if (translatedText) {
          return {
            translatedText,
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            provider: "bhasini",
          };
        }
        const fallbackText = await this.translateWithMyMemory(request) ?? await this.translateWithLibre(request);
        if (fallbackText) {
          return {
            translatedText: fallbackText,
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            provider: "mymemory",
          };
        }
        const gtxFallback = await this.translateWithGoogleGtx(request);
        if (gtxFallback) {
          return {
            translatedText: gtxFallback.translatedText,
            sourceLanguage: request.sourceLanguage,
            ...(gtxFallback.detectedLanguage ? { detectedLanguage: gtxFallback.detectedLanguage } : {}),
            targetLanguage: request.targetLanguage,
            provider: "google-gtx",
          };
        }
        throw new CommentAccessError("Translation is unavailable. Please try again later.", 503);
      }

      if (sourceIsIndian) {
        const englishText = await this.translateWithBhasini({ ...request, sourceLanguage: normalizedSource, targetLanguage: "en" });
        const englishSourceRequest = { ...request, text: englishText ?? "", sourceLanguage: "en" };
        const translatedText = englishText
          ? await this.translateWithMyMemory(englishSourceRequest) ?? await this.translateWithLibre(englishSourceRequest)
          : null;
        if (translatedText) {
          return {
            translatedText,
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            provider: "bhasini+mymemory",
          };
        }
        const fallbackText = await this.translateWithMyMemory(request) ?? await this.translateWithLibre(request);
        if (fallbackText) {
          return {
            translatedText: fallbackText,
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            provider: "mymemory",
          };
        }
        const gtxFallback = await this.translateWithGoogleGtx(request);
        if (gtxFallback) {
          return {
            translatedText: gtxFallback.translatedText,
            sourceLanguage: request.sourceLanguage,
            ...(gtxFallback.detectedLanguage ? { detectedLanguage: gtxFallback.detectedLanguage } : {}),
            targetLanguage: request.targetLanguage,
            provider: "google-gtx",
          };
        }
        throw new CommentAccessError("Translation is unavailable. Please try again later.", 503);
      }

      if (!(request.sourceLanguage === "und" && !detectedScript)) {
        const translatedText = await this.translateWithMyMemory(request);
        if (translatedText) {
          return {
            translatedText,
            sourceLanguage: request.sourceLanguage,
            targetLanguage: request.targetLanguage,
            provider: "mymemory",
          };
        }
      }
    }

    const apiKey = hasConfiguredEndpoint ? process.env.TRANSLATION_API_KEY?.trim() : undefined;
    const deadline = Date.now() + 10_000;
    let rateLimited = false;

    for (const endpoint of getTranslationEndpoints()) {
      try {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) break;
        const attemptTimeoutMs = hasConfiguredEndpoint ? remainingMs : Math.min(remainingMs, 2_500);
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(apiKey ? { "X-API-Key": apiKey } : {}),
          },
          body: JSON.stringify({
            q: request.text,
            source: request.sourceLanguage === "und" ? "auto" : request.sourceLanguage,
            target: request.targetLanguage === "zh-Hans" ? "zh" : request.targetLanguage,
            format: "text",
            ...(apiKey ? { api_key: apiKey } : {}),
          }),
          signal: getTranslationAttemptSignal(request.signal, attemptTimeoutMs),
        });

        if (response.status === 429) {
          rateLimited = true;
          continue;
        }
        if (!response.ok) continue;

        const body = (await response.json()) as {
          translatedText?: unknown;
          detectedLanguage?: unknown;
        };
        if (typeof body.translatedText !== "string" || !body.translatedText.trim()) continue;

        const detectedLanguage = typeof body.detectedLanguage === "string"
          ? body.detectedLanguage.trim()
          : body.detectedLanguage && typeof body.detectedLanguage === "object" &&
              typeof (body.detectedLanguage as { language?: unknown }).language === "string"
            ? ((body.detectedLanguage as { language: string }).language).trim()
            : undefined;

        return {
          translatedText: body.translatedText.trim(),
          sourceLanguage: request.sourceLanguage,
          ...(detectedLanguage ? { detectedLanguage } : {}),
          targetLanguage: request.targetLanguage,
          provider: getActiveProviderIdentity(),
        };
      }
      catch {
        // Move to the next official mirror while the shared timeout remains.
      }
    }

    if (rateLimited) {
      throw new CommentAccessError("Translation rate limit exceeded. Please try again later.", 429);
    }
    if (!hasConfiguredEndpoint) {
      const gtxFallback = await this.translateWithGoogleGtx(request);
      if (gtxFallback) {
        return {
          translatedText: gtxFallback.translatedText,
          sourceLanguage: request.sourceLanguage,
          ...(gtxFallback.detectedLanguage ? { detectedLanguage: gtxFallback.detectedLanguage } : {}),
          targetLanguage: request.targetLanguage,
          provider: "google-gtx",
        };
      }
    }
    throw new CommentAccessError("Translation is unavailable. Please try again later.", 503);
  }

  private async translateWithBhasini(request: TranslationRequest): Promise<string | null> {
    try {
      const apiKey = process.env.BHASINI_API_KEY?.trim();
      const response = await fetch(BHASINI_TRANSLATION_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          text: request.text,
          ...(request.sourceLanguage !== "und" ? { source: request.sourceLanguage } : {}),
          target: request.targetLanguage,
        }),
        signal: getTranslationAttemptSignal(request.signal, 10_000),
      });
      if (response.status === 429) throw translationRateLimitError();
      if (!response.ok) return null;
      const body = (await response.json()) as { translation?: unknown };
      return typeof body.translation === "string" && body.translation.trim()
        ? body.translation.trim()
        : null;
    } catch (error) {
      if (error instanceof CommentAccessError) throw error;
      return null;
    }
  }

  private async translateWithLibre(request: TranslationRequest): Promise<string | null> {
    const endpoint = getTranslationEndpoints()[0];
    if (!endpoint) return null;
    const timeoutMs = process.env.TRANSLATION_API_URL?.trim() ? 10_000 : 2_500;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          q: request.text,
          source: request.sourceLanguage === "und" ? "auto" : request.sourceLanguage,
          target: request.targetLanguage === "zh-Hans" ? "zh" : request.targetLanguage,
          format: "text",
        }),
        signal: getTranslationAttemptSignal(request.signal, timeoutMs),
      });
      if (response.status === 429) throw translationRateLimitError();
      if (!response.ok) return null;
      const body = (await response.json()) as { translatedText?: unknown };
      return typeof body.translatedText === "string" && body.translatedText.trim()
        ? body.translatedText.trim()
        : null;
    } catch (error) {
      if (error instanceof CommentAccessError) throw error;
      return null;
    }
  }

  private async translateWithMyMemory(request: TranslationRequest): Promise<string | null> {
    const source = request.sourceLanguage === "und"
      ? detectIndicOrCjkSourceLanguage(request.text) ?? "en"
      : normalizeMyMemoryLanguage(request.sourceLanguage);
    const target = normalizeMyMemoryLanguage(request.targetLanguage);
    if (source === target) {
      return null;
    }
    const chunks = splitMyMemoryText(request.text);
    if (!chunks.length) return null;

    const deadline = Date.now() + 10_000;
    const translatedChunks: string[] = [];
    for (const chunk of chunks) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) return null;
      const query = new URLSearchParams({
        q: chunk,
        langpair: `${source}|${target}`,
        mt: "1",
      });
      const contactEmail = process.env.TRANSLATION_MYMEMORY_EMAIL?.trim();
      if (contactEmail) query.set("de", contactEmail);
      try {
        const response = await fetch(`https://api.mymemory.translated.net/get?${query.toString()}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: getTranslationAttemptSignal(request.signal, remainingMs),
        });
        if (response.status === 429) throw translationRateLimitError();
        if (!response.ok) return null;
        const body = (await response.json()) as {
          responseStatus?: unknown;
          responseData?: { translatedText?: unknown };
        };
        if (Number(body.responseStatus) === 429) throw translationRateLimitError();
        const value = body.responseData?.translatedText;
        if (Number(body.responseStatus) !== 200 || typeof value !== "string" ||
          !value.trim() || /^MYMEMORY WARNING/iu.test(value.trim())) return null;
        translatedChunks.push(value.trim());
      } catch (error) {
        if (error instanceof CommentAccessError) throw error;
        return null;
      }
    }

    return translatedChunks.join(" ");
  }
}

let activeProvider: TranslationProvider = new HttpTranslationProvider();

export function setTranslationProvider(provider: TranslationProvider): void {
  activeProvider = provider;
}

export function getTranslationProvider(): TranslationProvider {
  return activeProvider;
}

export function getActiveProviderIdentity(): string {
  const provider = getTranslationProvider();
  const configuredProvider = process.env.TRANSLATION_PROVIDER?.trim();
  const baseName = configuredProvider || provider.name;
  const model = process.env.TRANSLATION_MODEL?.trim();
  return model ? `${baseName}:${model}` : baseName;
}

export function isSupportedTranslationLanguage(lang: string): lang is SupportedTranslationLanguage {
  return SUPPORTED_TRANSLATION_LANGUAGES.includes(lang as SupportedTranslationLanguage);
}

/**
 * Translates comment text with full validation, identical-language prevention,
 * and production-safe error masking.
 */
export async function translateCommentText(
  text: string,
  targetLanguage: string,
  sourceLanguage = "und",
  provider: TranslationProvider = activeProvider,
): Promise<TranslationResult> {
  const trimmed = text?.trim();
  if (!trimmed) {
    throw new CommentAccessError("Comment text is empty.", 400);
  }

  if ([...trimmed].length > 2000) {
    throw new CommentAccessError("Comment text exceeds maximum translatable length of 2,000 characters.", 400);
  }

  const normalizedTarget = targetLanguage?.trim();
  if (!normalizedTarget || normalizedTarget === "und" || !isSupportedTranslationLanguage(normalizedTarget)) {
    throw new CommentAccessError("Choose a valid target language for translation.", 400);
  }

  const normalizedSource = sourceLanguage?.trim() || "und";

  // Prevent translation requests where source and target languages are identical
  if (isSameTranslationLanguage(normalizedSource, normalizedTarget)) {
    throw new CommentAccessError("Comment is already in the requested target language.", 400);
  }

  if (!provider.isConfigured()) {
    throw new CommentAccessError("Comment translation is not configured.", 503);
  }

  const configuredTimeoutMs = Number(process.env.TRANSLATION_REQUEST_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs >= 100
    ? Math.floor(configuredTimeoutMs)
    : DEFAULT_TRANSLATION_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutResult = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new CommentAccessError("Translation timed out. Please try again later.", 503));
      controller.abort();
    }, timeoutMs);
  });
  const translation = Promise.resolve().then(() => provider.translate({
    text: trimmed,
    sourceLanguage: normalizedSource,
    targetLanguage: normalizedTarget,
    signal: controller.signal,
  }));

  try {
    return await Promise.race([translation, timeoutResult]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
