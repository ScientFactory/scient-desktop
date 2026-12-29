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
      const tags = words([item.label, ...item.cards, item.purpose].join(" "));
      const exact = normalize(item.label) === normalize(hint.label);
      if (kind === "text" && !exact) return [];
      const matches = purpose.filter((group) => shares(group, tags)).length;
      const taskMatch = intents.some((group) => shares(group, task) && shares(group, tags));
      const byAccount = !!account && item.accounts.includes(account);
      const byProfile = item.profiles.some((id) => id === context.profileId);
      const bySite = [...host].some((word) => word.length >= 4 && tags.has(word));
      const remembered = context.preferred === item.id;
      // A field for another person or entity needs an explicit matching label, even with one saved value.
      const conflict =
        kind !== "id" &&
        kind !== "signature" &&
        !remembered &&
        !exact &&
        (purpose.some((group) => !shares(group, tags)) ||
          qualifiers.some((word) => !tags.has(word)));
      const score =
        (conflict ? -500 : 0) +
        (remembered ? 1000 : 0) +
        (exact ? 100 : 0) +
        matches * 25 +
        (taskMatch ? 8 : 0) +
        (byAccount ? 5 : 0) +
        (byProfile ? 2 : 0) +
        (bySite ? 1 : 0);
      const reason = remembered
        ? "remembered"
        : exact || matches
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
      return [{ item, score, reason, conflict }];
    })
    .sort((a, b) => b.score - a.score);
}
