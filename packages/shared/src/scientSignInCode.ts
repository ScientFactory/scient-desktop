const CODE_WORDS = /code|otp|passcode|password|verif|one.?time|קוד|סיסמ|אימות/iu;
// Not part of a date, price or phone number, though Google writes its codes as G-123456.
const CODE = /(?<![\d/.:,]|(?<!\bG)-)\d{4,8}(?![\d/.:,-]*\d)/gu;
// Named as the code just before it ("Your code is 2026", "קוד: 2026"): a year-like code counts.
const SAYS_CODE = /(?:code|otp|passcode|קוד|סיסמ)\S*[\s:]*(?:is[\s:]*)?$/iu;

/**
 * The sign-in code in a message, whoever it names. A message holding two different codes gives
 * none: which is which can't be told.
 */
export function codeInText(text: string) {
  if (!CODE_WORDS.test(text)) return undefined;
  // Every candidate of any length counts: 123456 beside 4821 is two codes, so none (round 6d).
  // A year (1900–2099) is no code, unless the message says it is: "Your code is 2026" (6e).
  const codes = new Set(
    [...text.matchAll(CODE)].flatMap((found) => {
      const year = /^(?:19|20)\d{2}$/u.test(found[0]);
      const said = SAYS_CODE.test(text.slice(Math.max(0, found.index - 24), found.index));
      return !year || said ? [found[0]] : [];
    }),
  );
  return codes.size === 1 ? [...codes][0] : undefined;
}
