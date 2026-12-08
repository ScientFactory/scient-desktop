import * as DateTime from "effect/DateTime";
import { codeSenderSites, mailCandidate } from "./mailCodes.ts";
import type { CodeLook } from "./codeSourcesHelper.ts";
import type { CodeCandidate } from "./messageCodes.ts";

/**
 * What Scient can do with a connector as a mailbox: read codes from it (`outlook`), or nothing yet
 * though it is one (`unsupported`). Undefined: not a mailbox.
 */
export type MailConnectorKind = "outlook" | "unsupported";

const OUTLOOK = /outlook|hotmail|live\.com|microsoft[\s_-]*mail/iu;
const OTHER_MAIL =
  /gmail|google[\s_-]*mail|imap|fastmail|proton[\s_-]*mail|yahoo[\s_-]*mail|\bmail\b|mailbox|email/iu;

export function mailConnectorKind(connector: {
  readonly serverName: string;
  readonly displayName: string;
  readonly url?: string | undefined;
}): MailConnectorKind | undefined {
  const names = `${connector.serverName} ${connector.displayName}`;
  // Outlook's calendar isn't its mail.
  if (OUTLOOK.test(names) && !/calendar/iu.test(names)) return "outlook";
  return OTHER_MAIL.test(names) ? "unsupported" : undefined;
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
    tool: "outlook_search_mail",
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
function messagesIn(answer: unknown): ReadonlyArray<Row> {
  if (Array.isArray(answer)) return answer.filter(isRow);
  if (!isRow(answer)) return [];
  for (const key of ["messages", "value", "results", "items", "emails"]) {
    const list = answer[key];
    if (Array.isArray(list)) return list.filter(isRow);
  }
  return [];
}

/**
 * The codes in a mail connector's answer to `outlookCodeSearch`, under the same rules as Mail on a
 * Mac. Only the candidates leave here; the answer's text is dropped with it.
 */
export function connectorMailCodes(
  answer: string,
  connectorId: string,
  look: CodeLook,
): ReadonlyArray<CodeCandidate> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return [];
  }
  const account = { sites: look.sites, username: look.username };
  return messagesIn(parsed).flatMap((message) => {
    const id = text(message["id"]) ?? text(message["message_id"]);
    const received = Date.parse(
      text(message["receivedDateTime"]) ??
        text(message["received"]) ??
        text(message["received_at"]) ??
        text(message["date"]) ??
        "",
    );
    if (id === undefined || !Number.isFinite(received) || received <= look.sinceMs) return [];
    const recipients = addressesOf(message["toRecipients"] ?? message["to"]);
    const candidate = mailCandidate(
      {
        key: `mailbox:${connectorId}:${id}`,
        receivedMs: received,
        subject: text(message["subject"]),
        summary:
          text(message["bodyPreview"]) ?? text(message["preview"]) ?? text(message["snippet"]),
        sender: addressOf(message["from"] ?? message["sender"]),
        recipients: recipients === undefined ? undefined : () => recipients,
      },
      look.service,
      account,
      look.shared === true,
    );
    return candidate === undefined ? [] : [candidate];
  });
}
