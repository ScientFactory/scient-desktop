import type { AccountSummary, DetailSummary } from "@t3tools/contracts/scient/accounts";
import { matchingSignIns } from "./scientAccountSignIn.ts";

import { classifyDetail, normalize, type FieldHint } from "./scientDetailField.ts";
export { classifyDetail, type FieldHint } from "./scientDetailField.ts";

const intents = [
  "billing reimbursement reimbursements receipts receipt invoice invoices payment payments finance accounting חיוב חשבונית חשבוניות קבלה החזר",
  "academic university campus research programme thesis faculty college huji לימודים אוניברסיטה מחקר אקדמי",
  "work business company office corporate employer עבודה חברה עסקי",
  "demo demos customer customers sales מכירות הדגמה",
  "home family personal private בית משפחה אישי",
  "shipping delivery postal mailing משלוח דואר",
  "workshop workshops סדנה סדנאות",
  "legal official passport רשמי דרכון",
  "emergency חירום",
  "teaching teach instructor lecturer professor הוראה מרצה",
].map((group) => new Set(group.split(" ")));
// A written warning is never positive evidence. These hints cannot enforce an access policy.
const negative =
  /\b(?:never|avoid|exclude|not|don['’]?t|except|without|no)\b|(?:^|\s)(?:לא|אסור|מלבד)(?:\s|$)/iu;
const otherPerson =
  /\b(?:co[ -]?author|supervisor|referee|dependent|parent|guardian|spouse|beneficiary|applicant's representative|next of kin|emergency contact|recipient|second author|third author|author [2-9]|advis[oe]r|client|student|guest)\b|מנחה|מחבר נוסף|איש קשר לשעת חירום/iu;
const intentWord = (word: string) =>
  /^[לבמהכ]/u.test(word) &&
  !intents.some((group) => group.has(word)) &&
  intents.some((group) => group.has(word.slice(1)))
    ? word.slice(1)
    : word;
const words = (text: string) =>
  new Set(
    normalize(text)
      .split(" ")
      .filter((word) => word.length > 1)
      .map(intentWord),
  );
const shares = (a: Set<string>, b: Set<string>) => [...a].some((word) => b.has(word));
function purposeWords(item: DetailSummary) {
  const notes = item.purpose.split(
    /[.,;!\n]|\s+(?=never\b|avoid\b|exclude\b|not\b|don['’]?t\b|except\b|without\b|no\b|(?:לא|אסור|מלבד)\s)/iu,
  );
  return {
    positive: [item.label, ...item.cards, ...notes.filter((line) => !negative.test(line))].join(
      " ",
    ),
    denied: words(notes.filter((line) => negative.test(line)).join(" ")),
  };
}

// Keep keyword searches literal, but respect warnings even when a card or
// label repeats the excluded purpose, or the query uses a synonym.
export function detailQuery(query: string) {
  const terms = normalize(query)
    .split(" ")
    .filter((word) => word && !["my", "for", "the"].includes(word))
    .map(intentWord);
  if (!terms.length) return;
  const groups = intents.filter((group) => terms.some((word) => group.has(word)));
  return (item: DetailSummary) => {
    const { positive, denied } = purposeWords(item);
    const tags = new Set(
      normalize(item.kind + " " + positive)
        .split(" ")
        .map(intentWord),
    );
    return (
      !groups.some((group) => shares(group, denied)) &&
      terms.every((word) => tags.has(word) && !denied.has(word))
    );
  };
}
export type DetailContext = {
  origin: string;
  profileId: string;
  accounts: readonly AccountSummary[];
  preferred?: string | undefined;
};
function contextAccount({ accounts, origin, profileId }: DetailContext) {
  if (!origin) return;
  const signed = matchingSignIns(accounts, origin, profileId).filter(
    (row) =>
      row.details.kind === "website" &&
      row.details.profileId === profileId &&
      row.signIn?.state === "signed-in",
  );
  return signed.length === 1 ? signed[0]?.accountId : undefined;
}
export function rankDetails<T extends DetailSummary>(
  items: readonly T[],
  hint: FieldHint,
  context: DetailContext,
) {
  const kind = classifyDetail(hint);
  const field = words(hint.label),
    task = words(hint.task ?? "");
  const host = words(URL.parse(context.origin)?.hostname ?? "");
  const account = contextAccount(context);
  const purpose = intents.filter((group) => shares(group, field));
  const tasks = intents.filter((group) => shares(group, task));
  const headingSubject = otherPerson.exec(hint.task ?? "")?.[0];
  const subject =
    otherPerson.exec(hint.label)?.[0] ??
    (headingSubject?.toLowerCase() === "guest" ||
    (headingSubject?.toLowerCase() === "student" && normalize(hint.task ?? "") !== "student")
      ? undefined
      : headingSubject);
  const section = normalize(hint.autocomplete ?? "").split(" ");
  const use = section.find((token) => token === "billing" || token === "shipping");
  const fieldIntent = purpose.length
    ? purpose
    : use
      ? intents.filter((group) => group.has(use))
      : [];
  // A specific field beats the form heading. A workshop can be academic and still request billing.
  const requested = fieldIntent.length ? fieldIntent : tasks;
  const generic = new Set(
    "your my the please enter confirm repeat primary contact full legal first last name address email mail e mobile phone telephone number tel cell street required optional personal correspondence for of שם מלא כתובת טלפון נייד מספר דואל אימייל דואר אלקטרוני חובה".split(
      " ",
    ),
  );
  const qualifiers = [...field].filter(
    (word) => !generic.has(word) && !purpose.some((group) => group.has(word)),
  );
  const requestText = " " + normalize(hint.task ?? "") + " ";
  const mentions = (part: string) => {
    const term = normalize(part);
    return term.length > 1 && !generic.has(term) && requestText.includes(" " + term + " ");
  };
  const required = tasks.filter((group) => !group.has("workshop"));
  return items
    .flatMap((item) => {
      if (item.kind !== kind) return [];
      const name = normalize(item.label);
      const { positive, denied } = purposeWords(item);
      const tags = words(positive);
      const excluded =
        requested.some((group) => shares(group, denied)) ||
        qualifiers.some((word) => denied.has(word));
      const exact = name === normalize(hint.label);
      if (kind === "text" && !exact) return [];
      const specific =
        exact && (kind === "text" || qualifiers.length > 0 || fieldIntent.length > 0);
      const matches = fieldIntent.filter((group) => shares(group, tags)).length;
      // Workshop and registration headings describe events rather than a required identity.
      const taskMatch = tasks.some((group) => shares(group, tags));
      const namedContext = item.cards.some((path) => path.split(" / ").some(mentions));
      const namedRole = item.cards.some((path) => path.split(" / ").slice(1).some(mentions));
      const subjectMismatch =
        !!subject && !normalize([item.label, ...item.cards].join(" ")).includes(normalize(subject));
      const wrongTask =
        !fieldIntent.length &&
        (required.some((group) => group.has("billing") && !shares(group, tags)) ||
          (required.length > 0 &&
            !required.some((group) => shares(group, tags)) &&
            intents.some((group) => shares(group, tags))));
      const byAccount = !!account && item.accounts.includes(account);
      const byProfile = item.profiles.some((id) => id === context.profileId);
      const bySite = [...host].some((word) => word.length >= 4 && tags.has(word));
      // Saved choices only reorder compatible candidates. A label match cannot remove a contradiction.
      const conflict =
        excluded ||
        subjectMismatch ||
        (kind !== "id" &&
          kind !== "signature" &&
          kind !== "text" &&
          (wrongTask ||
            fieldIntent.some((group) => !shares(group, tags)) ||
            (!specific && qualifiers.some((word) => !tags.has(word)))));
      const remembered = context.preferred === item.id;
      const semanticScore =
        (conflict ? -500 : 0) +
        (remembered ? (conflict ? 200 : 1000) : 0) +
        (specific ? 100 : 0) +
        matches * 25 +
        (taskMatch ? 8 : 0) +
        (namedRole ? 20 : namedContext ? 10 : 0);
      const score = semanticScore + (byAccount ? 5 : 0) + (byProfile ? 2 : 0) + (bySite ? 1 : 0);
      const reason = remembered
        ? "remembered"
        : specific || matches
          ? "purpose"
          : taskMatch || namedContext
            ? "task"
            : byAccount
              ? "account"
              : byProfile
                ? "profile"
                : bySite
                  ? "site"
                  : "type";
      return [{ item, score, semanticScore, reason, conflict }];
    })
    .sort((a, b) => b.score - a.score);
}
