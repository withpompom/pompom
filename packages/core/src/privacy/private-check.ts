// The private check (docs/capture-plan.md, section 5): does a capture's text look as if it holds
// something private? Best effort, and Settings says so: it looks for card and account numbers (by
// their check digit), keys and tokens (known shapes, and long random strings), passwords and codes
// next to the words that name them, in English and Chinese, and personal identifiers (Chinese ID
// numbers by their check digit, US social security and UK national insurance numbers). Each finding
// is a reason in words, never the thing found. It adds to the Private folder and private tags; it
// never replaces them.

/** Why a capture looks private. */
export type PrivateReason = "card" | "account" | "key" | "password" | "code" | "identity";

/** The reasons in words, for the card: "Private: it looks like it has …". */
export const REASON_WORDS: Record<PrivateReason, string> = {
  card: "a card number",
  account: "a bank account number",
  key: "a key or token",
  password: "a password",
  code: "a sign-in or verification code",
  identity: "an identity number",
};

/** Whether a run of digits passes the Luhn check, as every card number does. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Whether digits start as an issued card's do: Visa, Mastercard, American Express, Discover,
 * UnionPay, JCB and Diners. A date, a timestamp or an order number rarely does and passes Luhn too.
 */
function issued(d: string): boolean {
  const two = Number(d.slice(0, 2));
  const four = Number(d.slice(0, 4));
  return (
    d[0] === "4" ||
    (two >= 51 && two <= 55) ||
    (four >= 2221 && four <= 2720) ||
    two === 34 ||
    two === 37 ||
    two === 62 ||
    two === 65 ||
    four === 6011 ||
    (four >= 6440 && four <= 6499) ||
    two === 35 ||
    two === 36 ||
    two === 38 ||
    (two === 30 && Number(d[2]) <= 5)
  );
}

/** A Chinese resident ID number's check character (GB 11643). */
function chineseId(id: string): boolean {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(id[i]) * (weights[i] as number);
  return "10X98765432"[sum % 11] === id[17]?.toUpperCase();
}

/** An IBAN's own check (ISO 13616: mod 97 of the rearranged number). */
function iban(s: string): boolean {
  const moved = `${s.slice(4)}${s.slice(0, 4)}`.toUpperCase();
  let rest = 0;
  for (const c of moved) {
    const v = /[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c;
    for (const d of v) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

/** Known shapes of keys and tokens. */
const KEYS: RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)-(?:live|test|proj|ant|or)-[A-Za-z0-9_-]{16,}/,
  /\bsk-[A-Za-z0-9]{32,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bxox[abpors]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];

/** Words that name a password or a code, in English and Chinese, then what follows them. */
const PASSWORD = /(?:\b(?:password|passwd|passcode|pwd)\b|密码|口令)\s*(?:is|:|：|=|是)\s*\S{4,}/i;
const CODE =
  /(?:\b(?:verification|security|one[- ]time|sign[- ]in|login|2fa|otp|pin)\s+code\b|\bPIN\b|验证码|动态码|校验码)\s*(?:is|:|：|=|是|为)?\s*\d{4,8}\b/i;

/** A long run that looks random, as a key is: letters and digits mixed, with many kinds. */
function randomLooking(s: string): boolean {
  if (s.length < 32) return false;
  const kinds = Number(/[a-z]/.test(s)) + Number(/[A-Z]/.test(s)) + Number(/[0-9]/.test(s));
  if (kinds < 3) return false;
  // Not a word, a path or a hash-like run of one case only.
  const changes = [...s].filter(
    (c, i) => i > 0 && /\d/.test(c) !== /\d/.test(s[i - 1] as string),
  ).length;
  return changes >= 6;
}

/**
 * What in the text looks private, each reason once, in the order found. `random: false` leaves out
 * long random-looking runs and keeps only keys of a known shape: for a page's hidden fields, where
 * every form's anti-forgery token is one.
 */
/** A UK national insurance number, and the words that name one: found anywhere in the text. */
export const NI_NUMBER = /\b[A-CEGHJ-PR-TW-Z]{2} ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/;
export const NI_LABEL = /national insurance|\bNI\b|\bNINO\b/i;

export function privateCheck(text: string, o: { random?: boolean } = {}): PrivateReason[] {
  const found = new Set<PrivateReason>();
  // Card numbers: 13 to 19 digits, in groups of digits split by spaces or dashes, passing Luhn. A
  // full stop after one ends a sentence, unless a digit follows it, a full-width one too; one before
  // it must end an abbreviation (`No.`), or the number is a decimal's end, never a card.
  for (const m of text.matchAll(
    /(?<![\d-]|(?<!\p{L})\.)(?:\d[ -]?){12,18}\d(?![\d-]|\.\p{Nd})/gu,
  )) {
    const digits = m[0].replace(/[ -]/g, "");
    if (digits.length >= 13 && digits.length <= 19 && issued(digits) && luhn(digits))
      found.add("card");
  }
  // Bank accounts: an IBAN by its own check, or digits after the words that name an account.
  for (const m of text.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g))
    if (iban(m[0].replace(/ /g, ""))) found.add("account");
  if (
    /\b(?:account|acct)\s*(?:no\.?|number|#)?\s*[:：]?\s*\d{6,}/i.test(text) ||
    /\bsort code\s*[:：]?\s*\d{2}-\d{2}-\d{2}\b/i.test(text) ||
    /(?:账号|帐号|卡号|账户)\s*[:：]?\s*\d{6,}/.test(text)
  )
    found.add("account");
  if (KEYS.some((re) => re.test(text))) found.add("key");
  else if (o.random !== false)
    for (const m of text.matchAll(/[A-Za-z0-9_+/=-]{32,}/g))
      if (randomLooking(m[0])) {
        found.add("key");
        break;
      }
  if (PASSWORD.test(text)) found.add("password");
  if (CODE.test(text)) found.add("code");
  for (const m of text.matchAll(/(?<!\d)\d{17}[\dXx](?!\d)/g))
    if (chineseId(m[0])) found.add("identity");
  if (/(?:\bSSN\b|social security)[^\n]{0,20}\b\d{3}-\d{2}-\d{4}\b/i.test(text))
    found.add("identity");
  if (NI_NUMBER.test(text) && NI_LABEL.test(text)) found.add("identity");
  if (/(?:passport|护照)\s*(?:no\.?|number|号码?)?\s*[:：]?\s*[A-Z]{1,2}\d{6,8}\b/i.test(text))
    found.add("identity");
  return [...found];
}
