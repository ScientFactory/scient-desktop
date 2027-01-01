import * as DateTime from "effect/DateTime";
import { codeSenderSites, mailCandidate } from "./mailCodes.ts";
import { connectedCodeKey } from "./connectedCodeSources.ts";
import type { CodeLook } from "./codeSourcesHelper.ts";
import type { CodeCandidate } from "./messageCodes.ts";

/**
 * What Scient can do with a connector as a mailbox: read codes from it (`outlook`), or nothing yet
 * though it is one (`unsupported`). Undefined: not a mailbox.
 */
export type MailConnectorKind = "outlook" | "unsupported";

const OUTLOOK = /outlook|hotmail|live\.com|microsoft[\s_-]*mail/iu;
/** Mailbox providers and protocols: a mailbox though it also sends (`IMAP/SMTP`). */
const MAILBOX_SERVICE =
  /gmail|google[\s_-]*mail|imap|fastmail|proton[\s_-]*mail|yahoo[\s_-]*mail|icloud[\s_-]*mail|zoho[\s_-]*mail/iu;
const MAILBOX_WORD = /mailbox|inbox/iu;
/** Services that send mail for an app: no one's mailbox. */
const SENDING =
  /sendgrid|resend|mailgun|postmark|mailchimp|mailjet|sparkpost|brevo|sendinblue|amazon[\s_-]*ses|smtp|newsletter/iu;

/** The one tool Scient asks a mailbox: a connector without it is no mailbox Scient can read. */
const OUTLOOK_SEARCH_TOOL = "outlook_search_mail";

export function mailConnectorKind(connector: {
  readonly serverName: string;
  readonly displayName: string;
  readonly url?: string | undefined;
}): MailConnectorKind | undefined {
  const names = `${connector.serverName} ${connector.displayName}`;
  // Outlook's calendar isn't its mail. Named Outlook, whatever else it sends with, its read tells
  // whether it has the mail search.
  if (OUTLOOK.test(names) && !/calendar/iu.test(names)) return "outlook";
  if (MAILBOX_SERVICE.test(names)) return "unsupported";
  if (SENDING.test(names)) return undefined;
  return MAILBOX_WORD.test(names) ? "unsupported" : undefined;
}

/** Only what a KQL term can hold safely: a host, or a plain address. */
const host = (value: string) => value.toLowerCase().replace(/[^a-z0-9.-]/gu, "");
const address = (value: string | undefined) =>
  value !== undefined && /^[^\s"@()]+@[a-z0-9.-]+$/iu.test(value) ? value.toLowerCase() : undefined;

/**
 * The one search an Outlook connector gets for a look: mail from the site's domains, to the login's
 * address, received on or after the day the sign-in asked. Every rule is applied again to what
 * comes back; the search only keeps the rest of the mailbox from being read.
 */
export function outlookCodeSearch(look: CodeLook) {
  const domains = codeSenderSites(look.sites).map(host).filter(Boolean);
  if (domains.length === 0) return undefined;
  const day = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(look.sinceMs));
  const to = address(look.username);
  const from = domains.map((domain) => `from:${domain}`).join(" OR ");
  return {
    tool: OUTLOOK_SEARCH_TOOL,
    arguments: {
      query: [
        domains.length > 1 ? `(${from})` : from,
        `received>=${day}`,
        ...(to ? [`to:"${to}"`] : []),
      ].join(" AND "),
      count: 10,
    },
  };
}

type Row = Readonly<Record<string, unknown>>;
const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const filled = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);

/**
 * ISO 8601, or Python's `str(datetime)` (`2026-12-08 10:00:00+00:00`, as outlook-mcp sends it);
 * a time with no zone is UTC, as Graph's are.
 */
function receivedMs(value: string | undefined) {
  if (value === undefined) return Number.NaN;
  const iso = value.trim().replace(/^(\d{4}-\d{2}-\d{2}) (?=\d)/u, "$1T");
  return Date.parse(/T[\d:.]+$/u.test(iso) ? `${iso}Z` : iso);
}

/** `a@b`, `{ address }`, `{ emailAddress: { address } }` or `Name <a@b>`. */
function addressOf(value: unknown): string | undefined {
  if (typeof value === "string") return /<([^>]+)>/u.exec(value)?.[1] ?? value;
  if (!isRow(value)) return undefined;
  return addressOf(value["emailAddress"]) ?? text(value["address"]) ?? text(value["email"]);
}

function addressesOf(value: unknown): ReadonlyArray<string> | undefined {
  if (value === undefined || value === null) return undefined;
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,;]/u)
      : [value];
  return list.flatMap((item) => {
    const found = addressOf(item)?.trim();
    return found ? [found] : [];
  });
}

/** The message list in a tool's answer: the answer itself, or its first list of messages. */
function messagesIn(answer: unknown): ReadonlyArray<unknown> | undefined {
  if (Array.isArray(answer)) return answer;
  if (!isRow(answer) || answer["error"]) return undefined;
  for (const key of ["messages", "value", "results", "items", "emails"]) {
    const list = answer[key];
    if (Array.isArray(list)) return list;
  }
  return undefined;
}

/**
 * The codes in a mail connector's answer to `outlookCodeSearch`, under the same rules as Mail on a
 * Mac. Only the candidates leave here; the answer's text is dropped with it.
 */
export function connectorMailCodes(
  answer: string,
  connectorId: string,
  look: CodeLook,
): ReadonlyArray<CodeCandidate> | undefined {
  const sourceId = `mailbox:${connectorId}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return undefined;
  }
  const account = { sites: look.sites, username: look.username };
  const messages = messagesIn(parsed);
  if (messages === undefined) return undefined;
  let readable = messages.length === 0;
  const found = messages.flatMap((message) => {
    if (!isRow(message)) return [];
    const id = filled(message["id"]) ?? filled(message["message_id"]);
    const received = receivedMs(
      filled(message["received"]) ??
        filled(message["receivedDateTime"]) ??
        filled(message["received_at"]) ??
        filled(message["date"]),
    );
    const sender = filled(message["from_email"]) ?? addressOf(message["from"] ?? message["sender"]);
    if (!sender || id === undefined || !Number.isFinite(received)) return [];
    readable = true;
    if (received <= look.sinceMs) return [];
    const recipients = addressesOf(message["toRecipients"] ?? message["to"]);
    const candidate = mailCandidate(
      {
        key: connectedCodeKey(sourceId, id),
        receivedMs: received,
        subject: text(message["subject"]),
        summary:
          text(message["preview"]) ?? text(message["bodyPreview"]) ?? text(message["snippet"]),
        sender,
        recipients: recipients === undefined ? undefined : () => recipients,
      },
      look.service,
      account,
      look.shared === true,
      sourceId,
    );
    return candidate === undefined ? [] : [candidate];
  });
  // Nonempty replies in an unrecognized schema are failed reads, not empty mailboxes.
  return readable ? found : undefined;
}
