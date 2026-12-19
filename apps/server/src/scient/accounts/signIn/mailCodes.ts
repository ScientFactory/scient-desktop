// oxlint-disable effecttsgo/node-builtin-import -- Reads Apple Mail's index with Node's own SQLite.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { siteHost, siteOf } from "@t3tools/shared/scientSiteMatch";
import { namedCodeInText, type CodeCandidate } from "./messageCodes.ts";

/** Mail keeps its index under a folder named for its format, V10 on recent macOS. */
const mailDatabase = (root = NodePath.join(NodeOS.homedir(), "Library/Mail")) => {
  if (!NodeFS.existsSync(root)) return undefined;
  const newest = NodeFS.readdirSync(root)
    .filter((name) => /^V\d+$/u.test(name))
    .toSorted((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0];
  return newest === undefined ? undefined : NodePath.join(root, newest, "MailData/Envelope Index");
};

/**
 * Whether macOS lets Scient read Mail's index here (false too where there is no Mail). Finding
 * the index can itself be refused, so that is inside the same catch.
 */
export function mailReadable(root?: string) {
  try {
    const database = mailDatabase(root);
    if (database === undefined) return false;
    const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
    try {
      db.prepare("SELECT 1 FROM messages LIMIT 1").get();
    } finally {
      db.close();
    }
    return true;
  } catch {
    return false;
  }
}

/** The registrable sites a code for these account sites may come from, such as `example.com`. */
export const codeSenderSites = (sites: ReadonlyArray<string>) => [
  ...new Set(sites.map((site) => siteOf(siteHost(site)))),
];

/**
 * Codes in mail received since `sinceMs` that name the service, from the subject and Mail's
 * preview. Certain only from the site's own domain, to the account when its username is an
 * address. Throws when macOS refuses access, like Messages.
 */
export function readMailCodes(
  sinceMs: number,
  service: ReadonlyArray<string>,
  account: { readonly sites: ReadonlyArray<string>; readonly username?: string | undefined },
  database = mailDatabase(),
  shared = false,
): ReadonlyArray<CodeCandidate> {
  if (database === undefined) return [];
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT m.ROWID AS id, m.date_received AS received, s.subject AS subject, su.summary AS summary, a.address AS sender FROM messages m LEFT JOIN subjects s ON s.ROWID = m.subject LEFT JOIN summaries su ON su.ROWID = m.summary LEFT JOIN addresses a ON a.ROWID = m.sender WHERE m.date_received > ? AND m.deleted = 0 ORDER BY m.date_received DESC LIMIT 20",
      )
      .all(Math.floor(sinceMs / 1000)) as unknown as ReadonlyArray<{
      readonly id: number;
      readonly received: number;
      readonly subject: string | null;
      readonly summary: string | null;
      readonly sender: string | null;
    }>;
    const recipients = db.prepare(
      "SELECT a.address AS address FROM recipients r JOIN addresses a ON a.ROWID = r.address WHERE r.message = ?",
    );
    return rows.flatMap((row) => {
      const candidate = mailCandidate(
        {
          key: `mail:${row.id}`,
          receivedMs: row.received * 1000,
          subject: row.subject,
          summary: row.summary,
          sender: row.sender,
          recipients: () =>
            (recipients.all(row.id) as unknown as ReadonlyArray<{ readonly address: string }>).map(
              ({ address }) => address,
            ),
        },
        service,
        account,
        shared,
      );
      return candidate === undefined ? [] : [candidate];
    });
  } finally {
    db.close();
  }
}

/** One received mail, whichever reader found it; `recipients` is undefined where it can't be known. */
export interface MailSeen {
  readonly key: string;
  readonly receivedMs: number;
  readonly subject: string | null | undefined;
  /** The start of its text: Mail's preview, or a mail service's. */
  readonly summary: string | null | undefined;
  readonly sender: string | null | undefined;
  readonly recipients: (() => ReadonlyArray<string>) | undefined;
}

/**
 * The code a mail holds for this login, under Mail's rules: named by its sender, or offered when
 * only its subject names the service; never from another site's domain; `toAccount` says whether
 * it reached the login when the username is an address.
 */
export function mailCandidate(
  mail: MailSeen,
  service: ReadonlyArray<string>,
  account: { readonly sites: ReadonlyArray<string>; readonly username?: string | undefined },
  shared = false,
  /** The mailbox it came from; absent for Mail on this Mac. */
  sourceId?: string,
): CodeCandidate | undefined {
  // Named by its sender only: a subject naming the service only offers the code, for the
  // person to tap, never typed; a preview's mention is nothing (rounds 6d, 6e).
  const codeText = `${mail.subject ?? ""}\n${mail.summary ?? ""}`;
  const bySender = namedCodeInText("", service, mail.sender, shared, codeText);
  const bySubject =
    bySender || shared
      ? undefined
      : namedCodeInText(mail.subject ?? "", service, mail.sender, false, codeText);
  const named = bySender ?? (bySubject && { ...bySubject, shared: true });
  if (named === undefined) return undefined;
  const sender = (mail.sender ?? "").toLowerCase();
  // Mail from another site is never this site's code, even one that names it.
  if (!new Set(codeSenderSites(account.sites)).has(siteOf(sender.split("@")[1] ?? "")))
    return undefined;
  const username = account.username?.includes("@") ? account.username.toLowerCase() : undefined;
  const toAccount =
    username === undefined || mail.recipients === undefined
      ? undefined
      : mail.recipients().some((address) => address.toLowerCase() === username);
  return {
    key: mail.key,
    code: named.code,
    source: "mail",
    ...(sourceId === undefined ? {} : { sourceId }),
    at: mail.receivedMs,
    sender,
    toAccount,
    ...(named.shared ? { named: "shared" as const } : {}),
    ...(named.ambiguous ? { ambiguous: true as const } : {}),
  };
}
