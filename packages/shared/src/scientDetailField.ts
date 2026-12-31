import type { DetailKind } from "@t3tools/contracts/scient/accounts";
export type FillKind = Exclude<DetailKind, "private">;
export type FieldHint = {
  label: string;
  autocomplete?: string;
  type?: string;
  task?: string;
};
export function normalize(text: string) {
  return text
    .normalize("NFKC")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[״"׳']/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
export function classifyDetail({
  label,
  autocomplete = "",
  type = "",
}: FieldHint): FillKind | undefined {
  const text = normalize(label);
  const ac = autocomplete.trim().toLowerCase().split(/\s+/).at(-1) ?? "";
  if (
    /(?:password|passcode|passkey|\b(?:otp|pin|cvv|cvc|iban|username|login|search|captcha|ssn)\b|credit card|card number|bank account|סיסמ|קוד|אשראי)/u.test(
      text,
    ) ||
    (/\bcode\b/.test(text) && !/\b(?:postal|zip) code\b/.test(text)) ||
    /^(?:username|one-time-code|cc-|current-password|new-password|webauthn)/.test(ac) ||
    !["", "text", "email", "number", "tel", "file", "textarea"].includes(type)
  )
    return;
  if (/\b(?:signature|sign here)\b|חתימ|signature manuscrite/.test(text))
    return type === "file" || !type ? "signature" : undefined;
  if (type === "file") return;
  if (
    /\b(?:national id|identity number|identity card|government id|israeli id|id (?:number|no)|passport (?:number|no))\b|^id$|תעודת זהות|מספר זהות|(?:^| )ת ?ז(?: |$)|رقم الهوية/.test(
      text,
    )
  )
    return "id";
  if (
    /\b(?:first|last|middle|family|given|sur|user|company|organization|business|bank|school|institution|team) name\b|\bsurname\b|שם (?:פרטי|משפחה|חברה)|\b(?:zip|postcode|city|country|state|province|postal code|address line [12])\b/.test(
      text,
    ) ||
    /^(?:given-name|family-name|additional-name|organization|address-|postal-|country|tel-)/.test(
      ac,
    )
  )
    return text ? "text" : undefined;
  if (
    type === "email" ||
    ac === "email" ||
    /\be ?mail\b|דואל|אימייל|דואר אלקטרוני|courriel|بريد إلكتروني/.test(text)
  )
    return "email";
  if (
    ac === "tel" ||
    /\b(?:phone|telephone|mobile|cell|tel|téléphone)\b|טלפון|נייד|פלאפון|هاتف/.test(text)
  )
    return "phone";
  if (type === "tel") return "phone";
  if (type === "number") return;
  if (ac === "street-address" || /\b(?:address|adresse)\b|כתובת|عنوان/.test(text)) return "address";
  if (ac === "name" || /\b(?:name|nom complet)\b|(?:^| )שם(?: |$)|الاسم/.test(text)) return "name";
  if (text.length > 2 && !/\b(?:message|comment|notes)\b/.test(text)) return "text";
}
