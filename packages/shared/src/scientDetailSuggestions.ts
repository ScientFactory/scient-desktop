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
].map((group) => new Set(group.split(" ")));
// A written warning is never positive evidence. These hints cannot enforce an access policy.
const negative =
  /\b(?:never|avoid|exclude|not|don['’]?t|except|without|no)\b|(?:^|\s)(?:לא|אסור|מלבד)(?:\s|$)/iu;
const otherPerson =
  /\b(?:co[ -]?author|supervisor|referee|dependent|parent|guardian|spouse|beneficiary|applicant's representative|next of kin|emergency contact|recipient|second author|guest)\b|מנחה|מחבר נוסף|איש קשר לשעת חירום/iu;
const words = (text: string) =>
  new Set(
    normalize(text)
      .split(" ")
      .filter((word) => word.length > 1),
  );
const shares = (a: Set<string>, b: Set<string>) => [...a].some((word) => b.has(word));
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
  const subject = otherPerson.exec(hint.label)?.[0] ?? otherPerson.exec(hint.task ?? "")?.[0];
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
  return items
    .flatMap((item) => {
      if (item.kind !== kind) return [];
      const name = normalize(item.label);
      const notes = item.purpose.split(/[.,;!\n]/u);
      const tags = words(
        [item.label, ...item.cards, ...notes.filter((line) => !negative.test(line))].join(" "),
      );
      const excluded = notes.some(
        (line) => negative.test(line) && requested.some((group) => shares(group, words(line))),
      );
      const exact = name === normalize(hint.label);
      if (kind === "text" && !exact) return [];
      const specific =
        exact && (kind === "text" || qualifiers.length > 0 || fieldIntent.length > 0);
      const matches = fieldIntent.filter((group) => shares(group, tags)).length;
      const taskMatch = tasks.some((group) => shares(group, tags));
      const subjectMismatch =
        !!subject && !normalize([item.label, ...item.cards].join(" ")).includes(normalize(subject));
      const wrongTask =
        !fieldIntent.length &&
        tasks.length > 0 &&
        !taskMatch &&
        intents.some((group) => shares(group, tags));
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
      const remembered = !conflict && context.preferred === item.id;
      const semanticScore =
        (conflict ? -500 : 0) +
        (remembered ? 1000 : 0) +
        (specific ? 100 : 0) +
        matches * 25 +
        (taskMatch ? 8 : 0);
      const score = semanticScore + (byAccount ? 5 : 0) + (byProfile ? 2 : 0) + (bySite ? 1 : 0);
      const reason = remembered
        ? "remembered"
        : specific || matches
          ? "purpose"
          : taskMatch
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
