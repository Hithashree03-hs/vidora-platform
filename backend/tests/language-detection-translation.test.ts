import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  detectLanguage,
  isScriptMismatch,
  normalizeTextForDetection,
} from "../src/services/language-detector.service.js";
import {
  translateCommentText,
  SUPPORTED_TRANSLATION_LANGUAGES,
  setTranslationProvider,
  getTranslationProvider,
  HttpTranslationProvider,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResult,
} from "../src/services/translation.service.js";
import { CommentAccessError } from "../src/services/comment.service.js";

describe("Task 4 Phase 3: Automatic Language Detection", () => {
  describe("Script-Based Language Detection", () => {
    it("detects Kannada text accurately using the Kannada Unicode block", () => {
      const kannada = "ನಮಸ್ಕಾರ, ಈ ವಿಡಿಯೋ ಪಾಠವು ತುಂಬಾ ಚೆನ್ನಾಗಿದೆ ಮತ್ತು ಉಪಯುಕ್ತವಾಗಿದೆ.";
      expect(detectLanguage(kannada)).toBe("kn");
    });

    it("detects Hindi text accurately using the Devanagari Unicode block", () => {
      const hindi = "नमस्ते, यह वीडियो ट्यूटोरियल बहुत ही उपयोगी और स्पष्ट है।";
      expect(detectLanguage(hindi)).toBe("hi");
    });

    it("detects Japanese text containing Hiragana and Kanji", () => {
      const japanese = "このレッスンは本当に分かりやすくて役に立ちました。ありがとうございます。";
      expect(detectLanguage(japanese)).toBe("ja");
    });

    it("detects Japanese text containing Katakana", () => {
      const japaneseKatakana = "デザインシステムとコンポーネントのチュートリアル";
      expect(detectLanguage(japaneseKatakana)).toBe("ja");
    });

    it("detects Simplified Chinese text containing CJK Ideographs without Kana", () => {
      const chinese = "这个视频教程讲解得非常清楚，对我学习UI设计很有帮助。";
      expect(detectLanguage(chinese)).toBe("zh-Hans");
    });
  });

  describe("Statistical Latin Trigram Language Detection", () => {
    it("detects English comments accurately", () => {
      const english = "This is an exceptional tutorial on building scalable microservices.";
      expect(detectLanguage(english)).toBe("en");
    });

    it("detects Spanish comments accurately with characteristic trigrams and diacritics", () => {
      const spanish = "Este curso de diseño es increíble y muy útil para los desarrolladores frontend.";
      expect(detectLanguage(spanish)).toBe("es");
    });

    it("detects French comments accurately with characteristic trigrams and diacritics", () => {
      const french = "C'est une excellente leçon avec des explications très claires et précises.";
      expect(detectLanguage(french)).toBe("fr");
    });

    it("detects German comments accurately with characteristic trigrams and diacritics", () => {
      const german = "Das ist eine hervorragende Lektion über moderne Benutzeroberflächen.";
      expect(detectLanguage(german)).toBe("de");
    });
  });

  describe("Safety, Noise, Ambiguity, and 'und' Fallbacks", () => {
    it("returns 'und' for pure emojis", () => {
      expect(detectLanguage("😀🎉🚀🔥💯👏")).toBe("und");
    });

    it("returns 'und' for pure numbers and math symbols", () => {
      expect(detectLanguage("1234567890 42 + 99 = 141")).toBe("und");
    });

    it("returns 'und' for pure punctuation or symbols", () => {
      expect(detectLanguage("??? !!! ... --- ***")).toBe("und");
    });

    it("returns 'und' for empty string or whitespace", () => {
      expect(detectLanguage("")).toBe("und");
      expect(detectLanguage("   ")).toBe("und");
    });

    it("returns 'und' for very short or ambiguous single words", () => {
      expect(detectLanguage("k")).toBe("und");
      expect(detectLanguage("ok")).toBe("und");
    });

    it("cleans URLs, mentions, and emojis before detection while preserving actual text", () => {
      const mixed = "@john_doe https://example.com/learn check out this great lesson! 🔥👍";
      expect(normalizeTextForDetection(mixed)).toBe("check out this great lesson");
      expect(detectLanguage(mixed)).toBe("en");
    });

    it("identifies script mismatches where a Latin tag is claimed for non-Latin scripts", () => {
      expect(isScriptMismatch("ನಮಸ್ಕಾರ", "en")).toBe(true);
      expect(isScriptMismatch("नमस्ते", "en")).toBe(true);
      expect(isScriptMismatch("こんにちは", "en")).toBe(true);
      expect(isScriptMismatch("你好", "en")).toBe(true);

      // No mismatch when tags correspond to scripts
      expect(isScriptMismatch("ನಮಸ್ಕಾರ", "kn")).toBe(false);
      expect(isScriptMismatch("नमस्ते", "hi")).toBe(false);
      expect(isScriptMismatch("こんにちは", "ja")).toBe(false);
      expect(isScriptMismatch("你好", "zh-Hans")).toBe(false);
      expect(isScriptMismatch("Hello world", "en")).toBe(false);
    });
  });
});

describe("Task 4 Phase 3: Translation Service Architecture", () => {
  const originalApiUrl = process.env.TRANSLATION_API_URL;
  const originalApiKey = process.env.TRANSLATION_API_KEY;
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TRANSLATION_API_URL = "https://translation.service.internal/v1/translate";
    process.env.TRANSLATION_API_KEY = "test-secret-api-key";
    setTranslationProvider(new HttpTranslationProvider());
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalApiUrl !== undefined) process.env.TRANSLATION_API_URL = originalApiUrl;
    else delete process.env.TRANSLATION_API_URL;
    if (originalApiKey !== undefined) process.env.TRANSLATION_API_KEY = originalApiKey;
    else delete process.env.TRANSLATION_API_KEY;
  });

  it("translates text using configured HttpTranslationProvider and passes headers and payload", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ translatedText: "Bonjour le monde" }), { status: 200 }),
    );

    const result = await translateCommentText("Hello world", "fr", "en");

    expect(result).toEqual({
      translatedText: "Bonjour le monde",
      sourceLanguage: "en",
      targetLanguage: "fr",
      provider: "http-api",
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://translation.service.internal/v1/translate");
    expect(options.method).toBe("POST");
    expect((options.headers as Record<string, string>)["X-API-Key"]).toBe("test-secret-api-key");
    const parsedBody = JSON.parse(String(options.body));
    expect(parsedBody.q).toBe("Hello world");
    expect(parsedBody.source).toBe("en");
    expect(parsedBody.target).toBe("fr");
  });

  it("prevents translation requests when source and target languages are identical", async () => {
    await expect(
      translateCommentText("Hola amigo", "es", "es"),
    ).rejects.toMatchObject<CommentAccessError>({
      statusCode: 400,
      message: "Comment is already in the requested target language.",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects unsupported target languages with a 400 validation error", async () => {
    await expect(
      translateCommentText("Hello world", "unsupported-lang", "en"),
    ).rejects.toMatchObject<CommentAccessError>({
      statusCode: 400,
      message: "Choose a valid target language for translation.",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates all officially supported languages are in SUPPORTED_TRANSLATION_LANGUAGES", () => {
    const required = ["en", "kn", "hi", "es", "fr", "de", "ja", "zh-Hans"];
    for (const code of required) {
      expect(SUPPORTED_TRANSLATION_LANGUAGES).toContain(code);
    }
  });

  it("rejects empty text or whitespace-only text with a 400 error", async () => {
    await expect(translateCommentText("", "fr", "en")).rejects.toMatchObject({
      statusCode: 400,
      message: "Comment text is empty.",
    });

    await expect(translateCommentText("    ", "fr", "en")).rejects.toMatchObject({
      statusCode: 400,
      message: "Comment text is empty.",
    });
  });

  it("rejects text exceeding 2,000 characters with a 400 error", async () => {
    const longText = "a".repeat(2001);
    await expect(translateCommentText(longText, "fr", "en")).rejects.toMatchObject({
      statusCode: 400,
      message: "Comment text exceeds maximum translatable length of 2,000 characters.",
    });
  });

  it("uses MyMemory for all-language translation when no endpoint is configured", async () => {
    delete process.env.TRANSLATION_API_URL;
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({
        responseStatus: 200,
        responseData: { translatedText: "Bonjour le monde" },
      }), { status: 200 }),
    );

    await expect(translateCommentText("Hello world", "fr", "en")).resolves.toMatchObject({
      translatedText: "Bonjour le monde",
      sourceLanguage: "en",
      targetLanguage: "fr",
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("https://api.mymemory.translated.net/get?");
  });

  it.each([
    ["zh-Hans", "zh-CN"],
    ["zh-Hant", "zh-TW"],
  ])("preserves the requested Chinese script for %s", async (targetLanguage, providerLanguage) => {
    delete process.env.TRANSLATION_API_URL;
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({
        responseStatus: 200,
        responseData: { translatedText: "Vidora 翻譯測試" },
      }), { status: 200 }),
    );

    await translateCommentText("Vidora translation test", targetLanguage, "en");

    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("langpair")).toBe(`en|${providerLanguage}`);
  });

  it("handles provider rate limiting (HTTP 429) cleanly with a 429 error", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }));

    await expect(
      translateCommentText("Hello world", "fr", "en"),
    ).rejects.toMatchObject<CommentAccessError>({
      statusCode: 429,
      message: "Translation rate limit exceeded. Please try again later.",
    });
  });

  it("masks provider 500, network errors, and malformed JSON into a safe 503 without leaking details", async () => {
    fetchMock.mockRejectedValueOnce(new Error("connect ECONNREFUSED https://internal-translation-host:9999"));

    await expect(
      translateCommentText("Hello world", "fr", "en"),
    ).rejects.toMatchObject<CommentAccessError>({
      statusCode: 503,
      message: "Translation is unavailable. Please try again later.",
    });

    // Empty response payload
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    await expect(
      translateCommentText("Hello world", "fr", "en"),
    ).rejects.toMatchObject<CommentAccessError>({
      statusCode: 503,
      message: "Translation is unavailable. Please try again later.",
    });
  });

  it("supports mock or alternative provider injection via setTranslationProvider", async () => {
    const customMockProvider: TranslationProvider = {
      name: "custom-mock",
      isConfigured: () => true,
      translate: async (req: TranslationRequest): Promise<TranslationResult> => ({
        translatedText: `[MOCK:${req.targetLanguage}] ${req.text}`,
        sourceLanguage: req.sourceLanguage,
        targetLanguage: req.targetLanguage,
        provider: "custom-mock",
      }),
    };

    setTranslationProvider(customMockProvider);
    expect(getTranslationProvider().name).toBe("custom-mock");

    const result = await translateCommentText("Testing provider", "de", "en");
    expect(result.translatedText).toBe("[MOCK:de] Testing provider");
    expect(result.provider).toBe("custom-mock");
  });

  it("checks script mismatch statelessly across repeated calls", () => {
    for (let i = 0; i < 4; i += 1) {
      expect(isScriptMismatch("ಕನ್ನಡ", "en")).toBe(true);
      expect(isScriptMismatch("हिंदी", "en")).toBe(true);
      expect(isScriptMismatch("こんにちは", "en")).toBe(true);
      expect(isScriptMismatch("你好", "en")).toBe(true);
      expect(isScriptMismatch("ಕನ್ನಡ", "kn")).toBe(false);
    }
  });
});
