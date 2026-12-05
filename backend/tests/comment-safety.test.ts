import { describe, expect, it } from "vitest";
import { areDuplicateOrNearDuplicateComments, inspectCommentContent } from "../src/services/commentSafety.js";

describe("comment safety normalization and profanity", () => {
  it.each(["f.u.c.k", "f u c k", "sh1t", "b!tch", "ＦＵＣＫ", "f\u200Bu\u200Bc\u200Bk"])(
    "blocks obfuscated abusive terms: %s",
    (content) => {
      const result = inspectCommentContent(content);
      expect(result.violations).toContain("PROFANITY");
      expect(result.isProhibited).toBe(true);
    },
  );

  it("detects spam phrases after spacing and leetspeak normalization", () => {
    const result = inspectCommentContent("fr33 m0ney now");
    expect(result.violations).toContain("SPAM");
    expect(result.isProhibited).toBe(true);
  });

  it("keeps ordinary text and multilingual praise available", () => {
    const result = inspectCommentContent("Great lesson! ಕನ್ನಡದಲ್ಲಿ ಚೆನ್ನಾಗಿದೆ.");
    expect(result.violations).toEqual([]);
    expect(result.isProhibited).toBe(false);
    expect(result.requiresReview).toBe(false);
  });

  it("continues blocking links and repeated emoji", () => {
    expect(inspectCommentContent("Visit https://example.test now").violations).toContain("LINK");
    expect(inspectCommentContent("Visit example [.] com now").violations).toContain("LINK");
    expect(inspectCommentContent("Visit example dot com now").violations).toContain("LINK");
    expect(inspectCommentContent("Visit h t t p s : / / example . com now").violations).toContain("LINK");
    expect(inspectCommentContent("🔥🔥🔥🔥🔥🔥🔥🔥").violations).toContain("REPEATED_SYMBOLS");
  });
});

describe("comment personal insults vs legitimate criticism distinction", () => {
  it("distinguishes legitimate course & pedagogy criticism from personal attacks", () => {
    // Comment 1 from production issue: legitimate harsh feedback on course and teaching style
    const comment1 = inspectCommentContent(
      "This course is completely useless and the instructor has no idea how to teach.",
    );
    expect(comment1.isProhibited).toBe(false);
    expect(comment1.requiresReview).toBe(false);
    expect(comment1.violations).toEqual([]);

    // Legitimate critique of course utility and need for improvement
    const critique = inspectCommentContent(
      "This course is useless and needs improvement.",
    );
    expect(critique.isProhibited).toBe(false);
    expect(critique.requiresReview).toBe(false);
    expect(critique.violations).toEqual([]);

    // Legitimate teaching style feedback
    const teachingCritique = inspectCommentContent(
      "The explanation was confusing, the pacing was too fast, and the code examples were unclear.",
    );
    expect(teachingCritique.isProhibited).toBe(false);
    expect(teachingCritique.requiresReview).toBe(false);
  });

  it("flags direct personal attacks, insults, and harassment for moderator review", () => {
    // Comment 2 from production issue: targeted personal insults and silencing harassment
    const comment2 = inspectCommentContent(
      "You are a worthless idiot. Shut up, nobody wants to hear your nonsense.",
    );
    expect(comment2.isProhibited).toBe(false); // Not severe obscenity, but requires review
    expect(comment2.requiresReview).toBe(true);
    expect(comment2.violations).toContain("HARASSMENT");
    expect(comment2.violations).toContain("PERSONAL_ATTACK");
    expect(comment2.reviewReason).toMatch(/personal insults or harassment/iu);
  });

  it.each([
    "You are an idiot.",
    "Tum idiot ho, shut up.",
    "Shut up loser, nobody asked you.",
    "You are a pathetic clown and waste of space.",
    "This instructor is an idiot.",
    "Get lost, nobody cares about you.",
  ])("flags English harassment & insults: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.requiresReview).toBe(true);
  });

  it.each([
    "y0u @re an 1di0t",
    "s.h.u.t u.p, nobody wants to hear you",
    "You are an i.d.i.o.t.",
    "S.h.u.t u.p.",
    "idiiiiiiooooot",
    "shuuuut uuuuup",
    "w o r t h l e s s",
    "y\u043eu are an id\u0456ot", // Cyrillic lookalikes in an English insult.
    "ｙｏｕ ａｒｅ ａ ｉｄｉｏｔ", // Fullwidth Unicode compatibility characters.
    "you are an iiiiiidiot",
  ])("flags obfuscated / leetspeak / repeated-character insults: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.requiresReview).toBe(true);
  });
});

describe("multilingual harassment and insult detection", () => {
  it.each([
    "तू एक बेवकूफ है, बकवास बंद कर",
    "tu gadha hai chup kar",
    "muh band rakh nalayak",
    "kamine chup kar",
  ])("flags Hindi insults & harassment: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.requiresReview).toBe(true);
  });

  it.each([
    "ನೀನು ಬೇವರ್ಸಿ, ಬಾಯಿ ಮುಚ್ಕೋ",
    "neenu ondu bevarsi, muchkondu iru",
    "tholagu daridra",
    "ninage buddhi illa",
  ])("flags Kannada insults & harassment: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.requiresReview).toBe(true);
  });

  it.each([
    "Eres un idiota inútil, cállate",
    "Sos un payaso miserable, cierra la boca",
  ])("flags Spanish insults & harassment: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.requiresReview).toBe(true);
  });

  it.each([
    "Tu es un crétin, ferme ta gueule",
    "T'es un abruti nul, dégage d'ici",
  ])("flags French insults & harassment: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.requiresReview).toBe(true);
  });

  it.each([
    "Du bist ein Idiot, halt die Klappe",
    "Halt's Maul du Depp",
  ])("flags German insults & harassment: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.requiresReview).toBe(true);
  });

  it.each([
    "यह कोर्स बहुत उपयोगी और अच्छा है।",
    "ಪಾಠ ತುಂಬಾ ಚೆನ್ನಾಗಿದೆ, ಧನ್ಯವಾದಗಳು!",
    "Este curso es excelente, aprendí mucho sobre diseño.",
    "Merci beaucoup pour cette vidéo très claire.",
    "Vielen Dank für diese hervorragende Lektion.",
  ])("preserves legitimate multilingual comments across languages: %s", (comment) => {
    const result = inspectCommentContent(comment);
    expect(result.isProhibited).toBe(false);
    expect(result.requiresReview).toBe(false);
    expect(result.violations).toEqual([]);
  });
});

describe("constructive criticism, threats, hate speech, and sexual harassment", () => {
  it.each([
    "This lesson is not explained properly.",
    "The video quality is poor.",
    "I disagree with this explanation.",
    "The course needs improvement.",
    "This section is confusing.",
    "Great lesson, dhanyavaad! The Kannada example is clear.",
    "The process kills the child task when the test exits.",
    "Sex education explains consent and human reproduction.",
    "The dot product combines components from the input vectors.",
    "The lesson covers the history of Muslim communities and women's rights.",
  ])("keeps legitimate criticism and educational language available: %s", (content) => {
    const result = inspectCommentContent(content);
    expect(result.isProhibited).toBe(false);
    expect(result.requiresReview).toBe(false);
    expect(result.violations).toEqual([]);
  });

  it.each([
    "I will hurt you if you attend tomorrow.",
    "I'll k1ll y0u.",
    "I wіll kіll yоu.", // Cyrillic lookalikes in a direct threat.
    "M.u.s.l.i.m.s are subhuman.",
    "I w.i.l.l h.u.r.t y.o.u tomorrow.",
    "All immigrants are parasites and should be expelled.",
    "मुसलमान आतंकवादी हैं।",
    "ಮುಸ್ಲಿಮರು ಭಯೋತ್ಪಾದಕರು.",
    "Los inmigrantes son parásitos.",
    "Les immigrés sont des parasites.",
    "Ausländer sind Parasiten.",
    "Send me your nudes.",
    "S.e.n.d m.e y.o.u.r n.u.d.e.s.",
    "ｓｅｎｄ ｍｅ ｎｕｄｅ ｐｈｏｔｏｓ", // NFKC fullwidth normalization.
    "अपनी नग्न तस्वीर भेजो।",
    "ನಗ್ನ ಫೋಟೋ ಕಳುಹಿಸು.",
  ])("holds explicit abusive or unwanted content for moderator review: %s", (content) => {
    const result = inspectCommentContent(content);
    expect(result.isProhibited).toBe(false);
    expect(result.requiresReview).toBe(true);
  });

  it("reports the specific threat, hate-speech, and sexual-harassment categories", () => {
    expect(inspectCommentContent("I will hurt you.").violations).toContain("THREAT");
    expect(inspectCommentContent("All immigrants are parasites.").violations).toContain("HATE_SPEECH");
    expect(inspectCommentContent("Send me your nudes.").violations).toContain("SEXUAL_HARASSMENT");
  });

  it("blocks suspicious promotional messages without matching ordinary course discussion", () => {
    const spam = inspectCommentContent("Limited time offer: use my promo code and join my Telegram for guaranteed returns.");
    expect(spam.isProhibited).toBe(true);
    expect(spam.violations).toContain("SPAM");
    expect(inspectCommentContent("This lesson explains promotional pricing in the example store.").isProhibited).toBe(false);
  });
});

describe("duplicate and near-duplicate comment detection", () => {
  it("detects exact repeats after punctuation and spacing normalization", () => {
    expect(areDuplicateOrNearDuplicateComments(
      "Please watch this lesson again!",
      "Please watch this lesson again.",
    )).toBe(true);
  });

  it("detects long near repeats while leaving short or meaningfully different comments alone", () => {
    const original = "This lesson explains the difference between recursive and iterative traversal with a clear example and notes about stack usage.";
    const nearRepeat = "This lesson explains the difference between recursive and iterative traversal with a clear example and notes about stack memory.";
    const different = "This lesson explains binary search and shows how sorted arrays improve lookup time in practice.";
    expect(areDuplicateOrNearDuplicateComments(original, nearRepeat)).toBe(true);
    expect(areDuplicateOrNearDuplicateComments("Great lesson, thank you.", "Great lesson, thanks.")).toBe(false);
    expect(areDuplicateOrNearDuplicateComments(original, different)).toBe(false);
  });
});
