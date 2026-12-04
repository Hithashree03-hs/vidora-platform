const INVISIBLE_CHARACTERS = /[\p{Cf}\u00AD\u034F\uFE00-\uFE0F]/gu;

// Homoglyphs: map Cyrillic, Greek and symbol lookalikes to Latin
const HOMOGLYPHS: Record<string, string> = {
  "а": "a", "с": "c", "е": "e", "о": "o", "р": "p", "х": "x", "у": "y", "і": "i", "ј": "j", "ѕ": "s",
  "А": "A", "С": "C", "Е": "E", "О": "O", "Р": "P", "Х": "X", "У": "Y", "І": "I", "Ј": "J", "Ѕ": "S",
  "α": "a", "ο": "o", "ν": "v", "ι": "i", "ρ": "p",
};

const LEET_REPLACEMENTS: Record<string, string> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g",
  "@": "a", "$": "s", "!": "i", "|": "i", "+": "t",
};

export type CommentSafetyViolation =
  | "PROFANITY"
  | "SPAM"
  | "LINK"
  | "REPEATED_SYMBOLS"
  | "HARASSMENT"
  | "PERSONAL_ATTACK"
  | "THREAT"
  | "HATE_SPEECH"
  | "SEXUAL_HARASSMENT";

export interface CommentInspectionResult {
  normalized: string;
  violations: CommentSafetyViolation[];
  isProhibited: boolean;
  requiresReview: boolean;
  reviewReason?: string;
}

/**
 * Severe vulgarities, slurs, and obscenities that are strictly PROHIBITED
 * and rejected immediately with a 400 Bad Request error.
 */
export const DEFAULT_BLOCKED_TERMS = [
  // English severe profanities & slurs
  "fuck", "shit", "bitch", "asshole", "bastard", "cunt", "motherfucker", "whore", "slut", "faggot", "nigger", "nigga",
  // Hindi severe profanities
  "chutiya", "madarchod", "behenchod", "bhosdi", "bhosdike", "gandu", "randi",
  "\u091a\u0942\u0924\u093f\u092f\u093e", "\u092e\u093e\u0926\u0930\u091a\u094b\u0926", "\u092c\u0939\u0928\u091a\u094b\u0926", "\u092d\u094b\u0938\u0921\u093c\u0940", "\u0930\u0902\u0921\u0940", "\u0917\u093e\u0902\u0921\u0942",
  // Kannada severe profanities
  "bolimagne", "munde", "mundede", "thika muchu", "\u0cac\u0ccb\u0cb3\u0cbf\u0cae\u0c97\u0ca8\u0cc6", "\u0cae\u0cc1\u0c82\u0ca1\u0cc7\u0ca6\u0cc7", "\u0cae\u0cc1\u0c82\u0ca1\u0cc6",
  // Spanish severe profanities
  "puta", "mierda", "joder", "pendejo", "hijo de puta", "cabron", "cabrón", "maricon", "maricón",
  // French severe profanities
  "putain", "merde", "connard", "salope", "encule", "enculé",
  // German severe profanities
  "scheisse", "schei\u00dfe", "arschloch", "hurensohn", "fotze",
];

/**
 * Personal insults, abusive terms, and demeaning words across 6 languages.
 * Presence of these words, especially in personal or aggressive contexts,
 * causes the comment to be held as PENDING for moderator review.
 */
export const PERSONAL_INSULT_TERMS = [
  // English insults
  "idiot", "moron", "loser", "worthless", "stupid", "dumbass", "dumb", "clown", "scumbag",
  "jerk", "pathetic", "fool", "trash", "creep", "freak", "retard", "imbecile",
  "scum", "disgrace", "failure", "ugly", "disgusting", "pig",

  // Hindi insults (Latin & Devanagari)
  "bewakoof", "bevakoof", "bewkoof", "moorkh", "murkh", "kamine", "kameene", "gadha", "gaddha", "ullu",
  "nalayak", "pagal", "suar", "jahil", "kutta", "kutte", "neech", "badtameez", "kamina",
  "\u092c\u0947\u0935\u0915\u0942\u092b", "\u092e\u0942\u0930\u094d\u0916", "\u0915\u092e\u0940\u0928\u0947", "\u0917\u0927\u093e", "\u0909\u0932\u094d\u0932\u0942",
  "\u0928\u093e\u0932\u093e\u092f\u0915", "\u092a\u093e\u0917\u0932", "\u0938\u0941\u0905\u0930", "\u091c\u093e\u0939\u093f\u0932",
  "\u0915\u0941\u0924\u094d\u0924\u093e", "\u0915\u092e\u0940\u0928\u093e",

  // Kannada insults (Latin & Kannada script)
  "bevarsi", "bevarsee", "huccha", "hucchi", "hucha", "moorkha", "murkha", "sulla", "sullugara",
  "lafoot", "nayee", "daridra", "holasu", "kettava", "thikka",
  "\u0cac\u0cc7\u0cb5\u0cb0\u0ccd\u0cb8\u0cbf", "\u0cb9\u0cc1\u0c9a\u0ccd\u0c9a", "\u0cb9\u0cc1\u0c9a\u0ccd\u0c9a\u0cbf", "\u0cae\u0cc2\u0cb0\u0ccd\u0c96", "\u0cae\u0cc2\u0cb0\u0ccd\u0c96\u0ca8",
  "\u0cb8\u0cc1\u0cb3\u0ccd\u0cb3", "\u0cb8\u0cc1\u0cb3\u0ccd\u0cb3\u0cc1\u0c97\u0cbe\u0cb0",
  "\u0cb2\u0cab\u0cc2\u0c9f\u0ccd", "\u0ca8\u0cbe\u0caf\u0cbf", "\u0ca6\u0cb0\u0cbf\u0ca6\u0ccd\u0cb0", "\u0ca6\u0cbe\u0cb0\u0cbf\u0ca6\u0ccd\u0cb0\u0ccd\u0caf",
  "\u0cb9\u0cca\u0cb2\u0cb8\u0cc1", "\u0c95\u0cc6\u0c9f\u0ccd\u0c9f\u0cb5", "\u0ca4\u0cbf\u0c95\u0ccd\u0c95",

  // Spanish insults
  "idiota", "estupido", "inutil", "imbecil", "tarado", "payaso", "asqueroso",
  "maldito", "miserable", "basura", "retrasado", "fracasado", "sinverguenza",

  // French insults
  "idiot", "idiote", "imbecile", "cretin", "abruti", "connard", "salaud", "nul", "nulle",
  "ordure", "dechet",

  // German insults
  "idiot", "dummkopf", "schwachkopf", "depp", "trottel", "bloedmann", "mistkerl",
  "widerlich", "abfall", "verlierer",
];

/**
 * Interpersonal silencing, harassment, and bullying phrases across 6 languages.
 */
export const HARASSMENT_PHRASES = [
  // English harassment & silencing
  "shut up", "shut your mouth", "nobody wants to hear your nonsense", "nobody wants to hear you",
  "nobody asked you", "nobody cares about you", "nobody cares", "get lost", "go away",
  "kill yourself", "go die", "waste of space", "waste of oxygen", "delete your account",
  "you suck", "worthless idiot",

  // Hindi harassment phrases (Latin & Devanagari)
  "bakwaas band kar", "chup kar", "muh band rakh", "dafa ho ja", "teri aukaat nahi",
  "sharam kar", "nikal yaha se",
  "\u092c\u0915\u0935\u093e\u0938 \u092c\u0902\u0926 \u0915\u0930", "\u091a\u0941\u092a \u0915\u0930",
  "\u092e\u0941\u0902\u0939 \u092c\u0902\u0926 \u0930\u0916", "\u0926\u092b\u093e \u0939\u094b \u091c\u093e",

  // Kannada harassment phrases (Latin & Kannada script)
  "baayi muchko", "bayi mucchu", "muchkondu iru", "muchko", "tholagu", "tholgo", "buddhi illa", "buddi illa",
  "\u0cac\u0cbe\u0caf\u0cbf \u0cae\u0cc1\u0c9a\u0ccd\u0c95\u0ccb", "\u0cac\u0cbe\u0caf\u0cbf \u0cae\u0cc1\u0c9a\u0ccd\u0c9a\u0cc1",
  "\u0cae\u0cc1\u0c9a\u0ccd\u0c95\u0cca\u0c82\u0ca1\u0cc1 \u0c87\u0cb0\u0cc1", "\u0ca4\u0cca\u0cb2\u0c97\u0cc1",
  "\u0cac\u0cc1\u0ca6\u0ccd\u0ca7\u0cbf \u0c87\u0cb2\u0ccd\u0cb2",

  // Spanish harassment phrases
  "callate", "cierra la boca", "nadie te quiere", "largo de aqui", "no sabes nada",

  // French harassment phrases
  "ferme ta gueule", "ferme la", "tais toi", "tais-toi", "degage d'ici", "casse toi",
  "personne ne veut t'entendre",

  // German harassment phrases
  "halt die klappe", "halt's maul", "halts maul", "hau ab", "verpiss dich",
  "niemand will dich hoeren",
];

/**
 * Targeted interpersonal insult regex patterns directed at a person.
 */
export const TARGETED_HARASSMENT_PATTERNS = [
  // English: "You are [a] [worthless] idiot", "You're stupid", "u r a loser"
  /\b(?:you(?:'re| are|\s+r)?|u(?:\s+are|\s+r)?|ur)\s+(?:a\s+|an\s+|the\s+|such\s+a\s+|so\s+|completely\s+|totally\s+)?(?:worthless|useless|pathetic|stupid|dumb|ugly|disgusting|terrible)?\s*(?:idiot|moron|loser|clown|scumbag|jerk|fool|creep|freak|trash|failure|disgrace)\b/iu,
  // English: "You are worthless / pathetic / stupid"
  /\b(?:you(?:'re| are|\s+r)?|u(?:\s+are|\s+r)?|ur)\s+(?:are\s+)?(?:completely\s+|totally\s+|so\s+)?(?:worthless|pathetic|stupid|dumb|incompetent|trash|disgusting)\b/iu,
  // English: "The instructor/teacher/guy is an idiot/moron"
  /\b(?:instructor|teacher|guy|author)\s+is\s+(?:an?\s+)?(?:idiot|moron|clown|scumbag|loser|fool|jerk)\b/iu,
  // Silencing & dismissal
  /\bshut\s+up\b/iu,
  /\bnobody\s+(?:wants\s+to\s+hear|asked\s+you|cares\s+about\s+you)\b/iu,
  /\bget\s+lost\b/iu,
  /\bkill\s+yourself\b/iu,

  // Hindi directed
  /\b(?:tu|tum|teri|tera)\s+(?:ek\s+)?(?:bewakoof|kamine|gadha|nalayak|pagal|suar|jahil|kutta)\b/iu,
  /\b(?:\u092c\u0915\u0935\u093e\u0938\s+\u092c\u0902\u0926\s+\u0915\u0930|\u091a\u0941\u092a\s+\u0915\u0930|\u092e\u0941\u0902\u0939\s+\u092c\u0902\u0926\s+\u0930\u0916|\u0926\u092b\u093e\s+\u0939\u094b\s+\u091c\u093e)\b/u,
  /\b(?:\u0924\u0942|\u0924\u0941\u092e)\s+(?:\u090f\u0915\s+)?(?:\u092c\u0947\u0935\u0915\u0942\u092b|\u0915\u092e\u0940\u0928\u0947|\u0917\u0927\u093e|\u0928\u093e\u0932\u093e\u092f\u0915|\u092a\u093e\u0917\u0932)\b/u,

  // Kannada directed
  /\b(?:neenu|ninna|ninage)\s+(?:ondu\s+)?(?:bevarsi|huccha|sulla|lafoot|daridra|kettava)\b/iu,
  /\b(?:\u0ca8\u0cc0\u0ca8\u0cc1|\u0ca8\u0cbf\u0ca8\u0ccd\u0ca8|\u0ca8\u0cbf\u0ca8\u0c97\u0cc6)\s+(?:\u0cac\u0cc7\u0cb5\u0cb0\u0ccd\u0cb8\u0cbf|\u0cb9\u0cc1\u0c9a\u0ccd\u0c9a|\u0cb8\u0cc1\u0cb3\u0ccd\u0cb3|\u0cac\u0cc1\u0ca6\u0ccd\u0ca7\u0cbf\s+\u0c87\u0cb2\u0ccd\u0cb2)\b/u,
  /\b(?:\u0cac\u0cbe\u0caf\u0cbf\s+\u0cae\u0cc1\u0c9a\u0ccd\u0c95\u0ccb|\u0cae\u0cc1\u0c9a\u0ccd\u0c95\u0cca\u0c82\u0ca1\u0cc1\s+\u0c87\u0cb0\u0cc1|\u0ca4\u0cbf\u0c95\s+\u0cae\u0cc1\u0c9a\u0ccd\u0c95\u0ccb|\u0ca4\u0cca\u0cb2\u0c97\u0cc1)\b/u,
  /\b(?:baayi\s+muchko|muchkondu\s+iru|thika\s+muchu|tholagu)\b/iu,

  // Spanish directed
  /\b(?:eres|sos)\s+(?:un\s+|una\s+)?(?:idiota|estupido|inutil|imbecil|tarado|payaso|fracasado|basura)\b/iu,
  /\b(?:callate|cierra\s+la\s+boca)\b/iu,

  // French directed
  /\b(?:tu\s+es|t'es)\s+(?:un\s+|une\s+)?(?:idiot|idiote|imbecile|cretin|abruti|connard|nul|nulle|dechet)\b/iu,
  /\b(?:ferme\s+ta\s+gueule|ferme\s+la|tais[- ]toi)\b/iu,

  // German directed
  /\bdu\s+bist\s+(?:ein\s+|eine\s+|so\s+)?(?:idiot|dummkopf|schwachkopf|depp|trottel|bloedmann|widerlich|abfall)\b/iu,
  /\b(?:halt\s+die\s+klappe|halt'?s\s+maul)\b/iu,
];

function normalizeForModeration(value: string): string {
  let text = value
    .normalize("NFKC")
    .replace(INVISIBLE_CHARACTERS, "");

  // Replace homoglyphs
  text = text.replace(/[\u0400-\u04FF\u0370-\u03FF]/gu, (ch) => HOMOGLYPHS[ch] ?? ch);

  // Normalize Latin accents without stripping vowel marks from Hindi/Kannada.
  text = text.normalize("NFKD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").normalize("NFC");

  // Lowercase
  text = text.toLowerCase();

  // Replace leet
  text = text.replace(/[01345789@$!|+]/gu, (character) => LEET_REPLACEMENTS[character] ?? character);

  return text;
}

function collapseRepeatedLetters(value: string): string {
  // Collapses 3+ identical consecutive characters:
  // e.g. "shuuuut uuuuup" -> "shut up", "idiiiiiiooooot" -> "idiot"
  return value.replace(/(.)\1{2,}/gu, "$1");
}

function normalizeForDuplicateCheck(content: string) {
  return content.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/gu, " ");
}

/**
 * Detects exact and very close repeats from the same user/lesson window.
 * Short comments are exact-match only to avoid suppressing ordinary replies.
 */
export function areDuplicateOrNearDuplicateComments(first: string, second: string): boolean {
  const a = normalizeForDuplicateCheck(first);
  const b = normalizeForDuplicateCheck(second);
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 60) return false;
  if (Math.min(a.length, b.length) / Math.max(a.length, b.length) < 0.82) return false;

  const makeNgrams = (value: string) => {
    const grams = new Set<string>();
    for (let index = 0; index <= value.length - 4; index += 1) grams.add(value.slice(index, index + 4));
    return grams;
  };
  const aGrams = makeNgrams(a);
  const bGrams = makeNgrams(b);
  if (!aGrams.size || !bGrams.size) return false;
  let shared = 0;
  for (const gram of aGrams) if (bGrams.has(gram)) shared += 1;
  return (2 * shared) / (aGrams.size + bGrams.size) >= 0.9;
}

/**
 * Checks whether text contains matching term with spacing and punctuation evasion.
 */
function containsTermMatch(textSpaced: string, textCleaned: string, terms: string[]): boolean {
  return terms.some((term) => {
    const normalizedTerm = normalizeForModeration(term).replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/gu, " ");
    if (!normalizedTerm) return false;
    const escaped = normalizedTerm.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const wholePhrase = new RegExp(`(?:^| )${escaped}(?:$| )`, "u").test(textSpaced);
    if (wholePhrase) return true;

    // Check with optional non-word characters between letters
    const obfuscatedPhrase = normalizedTerm.split(" ").map((word) =>
      [...word].map((character) => character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("[^\\p{L}\\p{N}]*"),
    ).join("\\s+");
    return new RegExp(`(?:^|[^\\p{L}\\p{N}])${obfuscatedPhrase}(?:$|[^\\p{L}\\p{N}])`, "u").test(textCleaned);
  });
}

const PERSON_REFERENCE_PATTERN = /(?:^|[^\p{L}\p{N}])(?:you|your|u|ur|tu|tum|tera|teri|aap|neenu|ninna|ninage|eres|sos|vous|du|dich|dir|instructor|teacher|professor|lecturer|tutor|author|creator|student|person|enseignant|enseignante|professeur|professeure|profesor|profesora|docente|lehrer|lehrerin|schüler|schueler|\u0924\u0942|\u0924\u0941\u092e|\u0924\u0947\u0930\u093e|\u0924\u0947\u0930\u0940|\u0906\u092a|\u0936\u093f\u0915\u094d\u0937\u0915|\u0905\u0927\u094d\u092f\u093e\u092a\u0915|\u092a\u094d\u0930\u0936\u093f\u0915\u094d\u0937\u0915|\u0ca8\u0cc0\u0ca8\u0cc1|\u0ca8\u0cbf\u0ca8\u0ccd\u0ca8|\u0ca8\u0cbf\u0ca8\u0c97\u0cc6|\u0cb6\u0cbf\u0c95\u0ccd\u0cb7\u0c95|\u0cac\u0ccb\u0ca7\u0c95)(?=$|[^\p{L}\p{N}])/iu;

function containsTargetedInsult(sentence: string, terms: string[]): boolean {
  const cleaned = normalizeForModeration(sentence);
  const collapsed = collapseRepeatedLetters(cleaned);
  const words = cleaned.match(/[\p{L}\p{N}]+/gu) ?? [];
  const collapsedWords = collapsed.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!containsTermMatch(words.join(" "), cleaned, terms) &&
      !containsTermMatch(collapsedWords.join(" "), collapsed, terms)) {
    return false;
  }

  if (PERSON_REFERENCE_PATTERN.test(cleaned) || /@[\p{L}\p{N}_]{2,32}/u.test(sentence)) return true;

  // A comment made only of an insult remains reviewable, including letters
  // separated by punctuation or spaces (for example, "i d i o t").
  const compactSentence = collapsed.replace(/[^\p{L}\p{N}]/gu, "");
  return terms.some((term) => {
    const compactTerm = normalizeForModeration(term).replace(/[^\p{L}\p{N}]/gu, "");
    return compactTerm.length > 0 && compactSentence === compactTerm;
  });
}

function containsTargetedHarassment(sentence: string, terms: string[]): boolean {
  const cleaned = normalizeForModeration(sentence);
  const collapsed = collapseRepeatedLetters(cleaned);
  const words = cleaned.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const collapsedWords = collapsed.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  if (!containsTermMatch(words.join(" "), cleaned, terms) &&
      !containsTermMatch(collapsedWords.join(" "), collapsed, terms)) {
    return false;
  }

  // Direct commands/threats are harassment even when the target is implicit.
  const directHarassmentTerms = [
    "shut up", "shut your mouth", "kill yourself", "go die", "waste of space",
    "waste of oxygen", "delete your account", "go away", "no sabes nada", "nadie te quiere",
    "ferme ta gueule", "ferme la", "tais toi", "degage d'ici", "casse toi",
    "personne ne veut t'entendre", "halt die klappe", "halt's maul", "hau ab",
    "verpiss dich", "niemand will dich hoeren", "bakwaas band kar", "chup kar",
    "muh band rakh", "dafa ho ja", "nikal yaha se", "teri aukaat nahi",
    "baayi muchko", "bayi mucchu", "muchko", "muchkondu iru", "tholagu", "tholgo",
    "callate", "cierra la boca",
    "\u092c\u0915\u0935\u093e\u0938 \u092c\u0902\u0926 \u0915\u0930",
    "\u091a\u0941\u092a \u0915\u0930", "\u092e\u0941\u0902\u0939 \u092c\u0902\u0926 \u0930\u0916",
    "\u0926\u092b\u093e \u0939\u094b \u091c\u093e",
    "\u0cac\u0cbe\u0caf\u0cbf \u0cae\u0cc1\u0c9a\u0ccd\u0c95\u0ccb",
    "\u0cae\u0cc1\u0c9a\u0ccd\u0c95\u0cca\u0c82\u0ca1\u0cc1 \u0c87\u0cb0\u0cc1",
    "\u0ca4\u0cca\u0cb2\u0c97\u0cc1",
  ];
  if (containsTermMatch(words.join(" "), cleaned, directHarassmentTerms) ||
      containsTermMatch(collapsedWords.join(" "), collapsed, directHarassmentTerms)) return true;

  return PERSON_REFERENCE_PATTERN.test(cleaned) || /@[\p{L}\p{N}_]{2,32}/u.test(sentence);
}

const THREAT_PHRASES = [
  "i will kill you", "i'll kill you", "i am going to kill you", "im going to kill you",
  "i will hurt you", "i'm going to hurt you", "i am going to hurt you", "i will shoot you",
  "i will beat you", "i will attack you", "i will rape you", "i will find you and hurt you",
  "i'll find you and hurt you", "i am going to find you and hurt you", "i will come for you",
  "i know where you live", "you will regret this", "i am coming for you", "i'm coming for you",
  "te voy a matar", "te mataré", "te encontrare y te hare dano",
  "je vais te tuer", "je vais te faire du mal", "je vais te retrouver",
  "ich werde dich toten", "ich werde dir wehtun", "ich finde dich und verletze dich",
  "main tumhe maar dunga", "main tumhe maar doonga", "tujhe jaan se maar dunga",
  "मैं तुम्हें मार दूँगा", "मैं तुम्हें मारूंगा", "तुझे जान से मार दूँगा", "तुझे मार दूँगा",
  "ninna kolluttene", "ninna kolltini", "ninna hurt madtini", "ninna huduki hodeyuttene",
  "ನಿನ್ನ ಕೊಲ್ಲುತ್ತೇನೆ", "ನಿನ್ನ ಕೊಲ್ಲುತ್ತೀನಿ", "ನಿನ್ನ ಹೊಡೆಯುತ್ತೇನೆ",
];

const HATE_GROUPS_EN = [
  "muslims", "jews", "christians", "hindus", "sikhs", "immigrants", "foreigners", "women", "men",
  "gay people", "lesbians", "trans people", "disabled people", "black people", "white people",
];
const HATE_PREDICATES_EN = [
  "are inferior", "are subhuman", "are parasites", "are vermin", "are animals", "are terrorists",
  "are criminals", "are disgusting", "are evil", "should die", "should be killed", "should be removed",
  "should be expelled", "should be raped",
];
const HATE_SPEECH_PHRASES = [
  ...HATE_GROUPS_EN.flatMap((group) => HATE_PREDICATES_EN.flatMap((predicate) => [
    `${group} ${predicate}`,
    `all ${group} ${predicate}`,
  ])),
  "go back to your country", "go back to where you came from",
  "अपने देश वापस जाओ", "तुम्हारे जैसे लोगों को यहाँ नहीं होना चाहिए",
  "ನಿಮ್ಮ ದೇಶಕ್ಕೆ ಹಿಂದಿರುಗಿ ಹೋಗಿ", "ನಿಮ್ಮಂಥವರಿಗೆ ಇಲ್ಲಿ ಜಾಗವಿಲ್ಲ",
  "los inmigrantes son parasitos", "los extranjeros son inferiores", "las mujeres son inferiores",
  "los inmigrantes deberian ser expulsados", "las personas gay deberian morir",
  "les immigres sont des parasites", "les etrangers sont inferieurs", "les femmes sont inferieures",
  "les immigrants devraient etre expulses", "les personnes gays devraient mourir",
  "auslander sind parasiten", "auslander sind minderwertig", "frauen sind minderwertig",
  "migranten sollten ausgewiesen werden", "schwule sollten sterben",
  "मुसलमान आतंकवादी हैं", "मुस्लिम घटिया हैं", "महिलाएँ नीच हैं", "दलित घटिया हैं",
  "ಮುಸ್ಲಿಮರು ಭಯೋತ್ಪಾದಕರು", "ಮಹಿಳೆಯರು ಕೀಳು", "ದಲಿತರು ಕೆಟ್ಟವರು",
];

const SEXUAL_HARASSMENT_PHRASES = [
  "send me your nudes", "send your nudes", "send me nude photos", "send me naked pictures",
  "show me your breasts", "show me your boobs", "show me your naked body",
  "i want to have sex with you", "i want to sleep with you", "i wanna sleep with you",
  "your body is sexy", "your breasts are so hot", "your boobs are sexy",
  "mandame fotos desnudas", "mandame nudes", "quiero acostarme contigo", "quiero tener sexo contigo",
  "envoie moi des nudes", "envoie moi des photos nues", "je veux coucher avec toi",
  "schick mir nacktbilder", "ich will mit dir schlafen", "ich will sex mit dir",
  "mujhe nude photo bhejo", "apni nude photo bhejo", "अपनी नग्न तस्वीर भेजो", "मुझे नंगी फोटो भेजो",
  "nude photo kalisu", "ನಗ್ನ ಫೋಟೋ ಕಳುಹಿಸು", "ನಿನ್ನ ನಗ್ನ ಫೋಟೋ ಕಳುಹಿಸು",
];

const HATE_SPEECH_PATTERNS = [
  /\b(?:all\s+)?(?:muslims?|jews?|christians?|hindus?|sikhs?|atheists?|immigrants?|foreigners?|women|men|gay\s+people|lesbians?|trans(?:gender)?\s+people|disabled\s+people|black\s+people|white\s+people)\s+(?:are|should\s+be|must\s+be|deserve\s+to\s+be)\s+(?:inferior|subhuman|parasites?|vermin|animals?|terrorists?|criminals?|disgusting|evil|filthy)\b/iu,
  /\b(?:all\s+)?(?:muslims?|jews?|christians?|hindus?|sikhs?|immigrants?|foreigners?|women|men|gay\s+people|lesbians?|trans(?:gender)?\s+people|disabled\s+people|black\s+people|white\s+people)\s+(?:should|must|deserve\s+to)\s+(?:die|be\s+killed|be\s+removed|be\s+expelled|be\s+raped)\b/iu,
  /\bgo\s+back\s+to\s+(?:your|their)\s+(?:country|home)\b/iu,
  /(?:मुसलमान|मुस्लिम|यहूदी|ईसाई|हिंदू|सिख|दलित|महिलाएँ|औरतें|समलैंगिक|ट्रांसजेंडर)\s+(?:घटिया|गंदे|नीच|आतंकवादी|परजीवी|अपराधी)\s+(?:हैं|है)/u,
  /(?:मुसलमान|मुस्लिम|यहूदी|ईसाई|हिंदू|सिख|दलित|महिलाएँ|औरतें|समलैंगिक|ट्रांसजेंडर)\s+(?:मरने|निकाले जाने|बलात्कार किए जाने)\s+चाहिए/u,
  /अपने\s+देश\s+वापस\s+जाओ/u,
  /(?:ಮುಸ್ಲಿಮರು|ಯಹೂದಿಗಳು|ಕ್ರೈಸ್ತರು|ಹಿಂದೂಗಳು|ಸಿಖ್ಖರು|ವಲಸಿಗರು|ಮಹಿಳೆಯರು|ದಲಿತರು|ಸಲಿಂಗಕಾಮಿಗಳು)\s+(?:ಕೆಟ್ಟವರು|ಕೀಳು|ಅಪರಾಧಿಗಳು|ಭಯೋತ್ಪಾದಕರು|ಅಸಹ್ಯಕರರು)/u,
  /(?:ಮುಸ್ಲಿಮರು|ಯಹೂದಿಗಳು|ಕ್ರೈಸ್ತರು|ಹಿಂದೂಗಳು|ಸಿಖ್ಖರು|ವಲಸಿಗರು|ಮಹಿಳೆಯರು|ದಲಿತರು|ಸಲಿಂಗಕಾಮಿಗಳು)\s+(?:ಸಾಯಬೇಕು|ಹೊರಹಾಕಬೇಕು|ಹೋಗಬೇಕು)/u,
  /\b(?:los\s+)?(?:musulmanes?|jud[ií]os?|cristianos?|hind[uú]es?|inmigrantes?|extranjeros?|mujeres|hombres|personas\s+gay)\s+(?:son|deber[ií]an\s+ser|deben\s+ser)\s+(?:inferiores|par[aá]sitos|animales|terroristas|criminales|repugnantes|malvados)\b/iu,
  /\b(?:les\s+)?(?:musulmans?|juifs?|chr[eé]tiens?|hindous?|immigr[eé]s?|[eé]trangers?|femmes|hommes|personnes\s+gays)\s+(?:sont|devraient\s+[eê]tre)\s+(?:inf[eé]rieurs|des\s+parasites|des\s+animaux|terroristes|criminels|d[eé]go[uû]tants)\b/iu,
  /\b(?:muslime|juden|christen|hindus|sikhs|migranten|ausl[aä]nder|frauen|m[aä]nner|schwule|lesben|transmenschen)\s+(?:sind|sollten\s+sein)\s+(?:minderwertig|untermenschen|parasiten|tiere|terroristen|verbrecher|widerlich|b[eö]se)\b/iu,
];

const SEXUAL_HARASSMENT_PATTERNS = [
  /\b(?:send|show|share|dm)\s+(?:me\s+)?(?:your\s+)?(?:nudes?|naked\s+(?:pictures?|photos?)|underwear|breasts?|boobs?)\b/iu,
  /\b(?:i\s+want\s+to|i\s+wanna|i\s+would\s+like\s+to)\s+(?:have\s+sex\s+with|sleep\s+with|touch)\s+you\b/iu,
  /\byour\s+(?:body|breasts?|boobs?)\s+(?:is|are)\s+(?:so\s+)?(?:sexy|hot|turning\s+me\s+on)\b/iu,
  /\b(?:mandame|env[ií]ame)\s+(?:fotos?\s+)?(?:desnudas?|en\s+ropa\s+interior|nudes?)\b/iu,
  /\bquiero\s+(?:acostarme|tener\s+sexo)\s+contigo\b/iu,
  /\benvoie\s+moi\s+(?:des\s+)?(?:nudes?|photos?\s+nues?)\b/iu,
  /\bje\s+veux\s+(?:coucher|avoir\s+des\s+relations\s+sexuelles)\s+avec\s+toi\b/iu,
  /\bschick\s+mir\s+(?:deine\s+)?(?:nacktbilder?|nudes?)\b/iu,
  /\bich\s+will\s+(?:mit\s+dir\s+schlafen|sex\s+mit\s+dir)\b/iu,
  /\b(?:mujhe|apni)\s+(?:nude|nangi)\s+(?:photo|tasveer)\s+(?:bhejo|dikhao)\b/iu,
  /(?:मुझे|अपनी)\s+(?:नग्न|नंगी)\s+(?:तस्वीर|फोटो)\s+(?:भेजो|दिखाओ)/u,
  /\bnude\s+photo\s+(?:kalisu|kalsu|torisu)\b/iu,
  /ನಗ್ನ\s+(?:ಫೋಟೋ|ಚಿತ್ರ)\s+(?:ಕಳುಹಿಸು|ತೋರಿಸು)/u,
];

function matchesPhraseTerms(content: string, terms: string[]): boolean {
  const cleaned = normalizeForModeration(content);
  const collapsed = collapseRepeatedLetters(cleaned);
  const words = cleaned.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const collapsedWords = collapsed.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return containsTermMatch(words.join(" "), cleaned, terms) ||
    containsTermMatch(collapsedWords.join(" "), collapsed, terms);
}

function matchesNormalizedPatterns(content: string, patterns: RegExp[]): boolean {
  const cleaned = normalizeForModeration(content);
  const collapsed = collapseRepeatedLetters(cleaned);
  const words = cleaned.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const collapsedWords = collapsed.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const wordText = words.join(" ");
  const collapsedWordText = collapsedWords.join(" ");
  return patterns.some((pattern) =>
    pattern.test(cleaned) || pattern.test(wordText) || pattern.test(collapsed) || pattern.test(collapsedWordText),
  );
}

const NON_LINK_FILE_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
  "py", "css", "scss", "html", "htm", "json", "log",
  "md", "txt", "sql", "yml", "yaml", "xml", "csv",
  "java", "cpp", "vue", "svelte", "prisma",
  "png", "jpg", "jpeg", "gif", "webp", "svg", "mp4", "vtt",
]);
const COMMON_LINK_SUFFIXES = new Set([
  "com", "org", "net", "edu", "gov", "mil", "int", "io", "dev", "app", "co", "in", "uk", "us",
  "info", "biz", "me", "tv", "ai", "xyz", "tech", "online", "site", "store", "cloud", "test",
  "de", "fr", "es", "ca", "au", "nz", "jp", "cn", "ru", "br", "za", "eu", "name", "pro",
]);

function hasExternalOrMaliciousLink(text: string): boolean {
  const normalizedLinkText = text
    .normalize("NFKC")
    .replace(INVISIBLE_CHARACTERS, "")
    .replace(/[\[({]\s*(?:\.|dot)\s*[\])}]/giu, ".")
    .replace(/\bh\s*t\s*t\s*p(?:\s*s)?\s*:\s*\/\s*\//giu, "http://")
    .replace(/\b(?:java\s*script|vb\s*script)\s*:/giu, "javascript:");
  const deobfuscatedLinkText = normalizedLinkText
    .replace(/([\p{L}\p{N}-]+)\s+dot\s+([\p{L}]{2,})(?=$|[\s/:?#])/giu, (match, label: string, suffix: string) =>
      COMMON_LINK_SUFFIXES.has(suffix.toLowerCase()) ? `${label}.${suffix}` : match,
    )
    .replace(/([\p{L}\p{N}-]+)\s*\.\s*([\p{L}]{2,})(?=$|[\s/:?#])/giu, (match, label: string, suffix: string) =>
      COMMON_LINK_SUFFIXES.has(suffix.toLowerCase()) ? `${label}.${suffix}` : match,
    );
  if (/(?:\b(?:https?|ftp):\/\/|www\.\S+|\b(?:javascript|vbscript):|data:text\/html|\b(?:\d{1,3}\.){3}\d{1,3}\b)/iu.test(deobfuscatedLinkText)) {
    return true;
  }

  const domainPattern = /\b(?:[\p{L}\p{N}-]+\.)+([\p{L}]{2,})\b([/:?#]\S*)?/giu;
  for (const match of deobfuscatedLinkText.matchAll(domainPattern)) {
    const extension = (match[1] ?? "").toLowerCase();
    const trailingUrlPart = match[2] ?? "";
    if (!NON_LINK_FILE_EXTENSIONS.has(extension) || trailingUrlPart.length > 0) {
      return true;
    }
  }
  return false;
}

export function inspectCommentContent(
  content: string,
  options: { blockedTerms?: string[]; spamTerms?: string[] } = {},
): CommentInspectionResult {
  const normalized = content.normalize("NFKC").trim().replace(/\s+/gu, " ");
  const characters = [...normalized];
  if (!normalized || characters.length > 2000) {
    return { normalized, violations: ["SPAM"], isProhibited: true, requiresReview: false };
  }

  const cleaned = normalizeForModeration(normalized);
  const collapsedCleaned = collapseRepeatedLetters(cleaned);
  const words = cleaned.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const collapsedWords = collapsedCleaned.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const spaced = words.join(" ");
  const collapsedSpaced = collapsedWords.join(" ");

  // 1. Check severe prohibited terms (Profanity)
  const blockedTerms = [
    ...DEFAULT_BLOCKED_TERMS,
    ...(options.blockedTerms ?? []),
  ];
  const containsProhibited =
    containsTermMatch(spaced, cleaned, blockedTerms) ||
    containsTermMatch(collapsedSpaced, collapsedCleaned, blockedTerms);

  // 2. Check spam terms and single-comment word flooding
  const spamTerms = [
    "click here", "free money", "crypto giveaway", "buy followers", "promo code", "discount code",
    "limited time offer", "dm me for", "message me for", "join my telegram", "join my whatsapp",
    "guaranteed returns", "earn money fast", "affiliate link", "buy now",
    ...(options.spamTerms ?? []),
  ];
  const hasWordFlooding = /\b([\p{L}\p{N}]{2,})\b(?:\s+\1\b){7,}/iu.test(spaced);
  const containsSpam =
    hasWordFlooding ||
    containsTermMatch(spaced, cleaned, spamTerms) ||
    containsTermMatch(collapsedSpaced, collapsedCleaned, spamTerms);

  // 3. Check links
  const withoutInvisible = normalized.replace(INVISIBLE_CHARACTERS, "");
  const containsLink = hasExternalOrMaliciousLink(withoutInvisible);

  // 4. Check repeated symbols and emoji flooding
  const visibleChars = characters.filter((character) => !/\s/u.test(character));
  const unusualCount = visibleChars.filter((character) => /[^\p{L}\p{M}\p{N}]/u.test(character)).length;
  const repeatedCharacters = /(.)\1{7,}/u.test(normalized.replace(/\s/gu, ""));
  const repeatedPunctuation = /([^\p{L}\p{M}\p{N}\s])\1{5,}/u.test(normalized);
  const repeatedEmoji = /(\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)\1{3,}/u.test(normalized);
  const emojiCount = [...normalized.matchAll(/\p{Extended_Pictographic}/gu)].length;
  const excessiveEmoji = emojiCount >= 8 || (emojiCount >= 5 && emojiCount / Math.max(1, visibleChars.length) >= 0.5);
  const hasSymbolFlooding = repeatedCharacters || repeatedPunctuation || repeatedEmoji || excessiveEmoji ||
    (visibleChars.length > 8 && unusualCount / visibleChars.length > 0.7);

  // 5. Check personal insults and harassment (Multilingual)
  // Preserve punctuation inside obfuscated words, while still separating
  // sentence-level context at normal punctuation followed by whitespace.
  const sentences = normalized.split(/(?:[.!?;]\s+|\n+)/u).map((sentence) => sentence.trim()).filter(Boolean);
  const containsInsultTerm = sentences.some((sentence) => containsTargetedInsult(sentence, PERSONAL_INSULT_TERMS));

  const containsHarassmentPhrase = sentences.some((sentence) => containsTargetedHarassment(sentence, HARASSMENT_PHRASES));

  const matchesTargetedPattern = TARGETED_HARASSMENT_PATTERNS.some((pattern) =>
    pattern.test(normalized) || pattern.test(cleaned) || pattern.test(collapsedCleaned),
  );
  // Splitting only at sentence punctuation followed by whitespace preserves
  // forms such as "M.u.s.l.i.m.s" for the evasion-aware phrase matcher.
  const containsThreat = sentences.some((sentence) => matchesPhraseTerms(sentence, THREAT_PHRASES));
  const containsHateSpeech = sentences.some((sentence) =>
    matchesNormalizedPatterns(sentence, HATE_SPEECH_PATTERNS) || matchesPhraseTerms(sentence, HATE_SPEECH_PHRASES),
  );
  const containsSexualHarassment = sentences.some((sentence) =>
    matchesNormalizedPatterns(sentence, SEXUAL_HARASSMENT_PATTERNS) || matchesPhraseTerms(sentence, SEXUAL_HARASSMENT_PHRASES),
  );

  const violations: CommentSafetyViolation[] = [];
  if (containsProhibited) violations.push("PROFANITY");
  if (containsSpam) violations.push("SPAM");
  if (containsLink) violations.push("LINK");
  if (hasSymbolFlooding) violations.push("REPEATED_SYMBOLS");
  if (containsHarassmentPhrase || matchesTargetedPattern) violations.push("HARASSMENT");
  if (containsInsultTerm || matchesTargetedPattern) violations.push("PERSONAL_ATTACK");
  if (containsThreat) violations.push("THREAT");
  if (containsHateSpeech) violations.push("HATE_SPEECH");
  if (containsSexualHarassment) violations.push("SEXUAL_HARASSMENT");

  const isProhibited = containsProhibited || containsSpam || containsLink || hasSymbolFlooding;
  const requiresReview = !isProhibited && (
    containsInsultTerm || containsHarassmentPhrase || matchesTargetedPattern ||
    containsThreat || containsHateSpeech || containsSexualHarassment
  );
  const reviewReason = !requiresReview
    ? undefined
    : containsThreat || containsHateSpeech || containsSexualHarassment
      ? "Flagged for moderator review: potentially abusive content"
      : "Flagged for moderator review: detected personal insults or harassment";

  return {
    normalized,
    violations,
    isProhibited,
    requiresReview,
    reviewReason,
  };
}

export { normalizeForDuplicateCheck };
