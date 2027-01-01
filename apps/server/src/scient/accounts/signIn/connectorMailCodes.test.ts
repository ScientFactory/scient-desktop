import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { connectorMailCodes, mailConnectorKind, outlookCodeSearch } from "./connectorMailCodes.ts";

const now = Date.UTC(2026, 11, 8, 10);
const look = {
  sinceMs: now - 60_000,
  service: ["example"],
  sites: ["https://login.example.com"],
  username: "me@example.org",
};

const mail = (
  id: string,
  from: string,
  to: ReadonlyArray<string>,
  at: number,
  subject = "Your Example sign-in code",
) => ({
  id,
  subject,
  bodyPreview: "Use 482913 to sign in.",
  receivedDateTime: DateTime.formatIso(DateTime.makeUnsafe(at)),
  from: { emailAddress: { name: "Example", address: from } },
  toRecipients: to.map((address) => ({ emailAddress: { address } })),
});

/**
 * outlook-mcp 1.32's `outlook_search_mail` answer, as `_format_message_summary` builds each
 * message: the sender is `from_email`, `received` is Python's `str(datetime)`, and its `$select`
 * leaves recipients out.
 */
const outlookMcpAnswer = (received: string, fromEmail = "no-reply@accounts.example.com") =>
  JSON.stringify({
    messages: [
      {
        id: "AAMkAGI2TG93AAA=",
        subject: "Your Example sign-in code",
        from_email: fromEmail,
        from_name: "Example",
        received,
        is_read: false,
        importance: "normal",
        preview: "Use 482913 to sign in to Example. It expires in 10 minutes.",
        has_attachments: false,
        categories: [],
        flag: "notFlagged",
        conversation_id: "AAQkAGI2TG93",
        classification: "focused",
      },
    ],
    count: 1,
    has_more: false,
    cursor: null,
  });

describe("codes from a connected mailbox", () => {
  it("reads outlook-mcp's own answer: its sender, its time, and no recipients", () => {
    const answer = outlookMcpAnswer("2026-12-08 10:00:00+00:00");
    const found = connectorMailCodes(answer, "con_outlook", look);
    expect(found).toEqual([
      {
        key: expect.stringMatching(/^mailbox:con_outlook:[\w-]{43}$/u),
        code: "482913",
        source: "mail",
        sourceId: "mailbox:con_outlook",
        at: now,
        sender: "no-reply@accounts.example.com",
        // No recipients in the answer: offered for the person's click, never typed alone.
        toAccount: undefined,
      },
    ]);
    // Only the code leaves the reader: no message id, subject or mail text.
    const left = JSON.stringify(found);
    for (const kept of ["AAMkAGI2TG93", "AAQkAGI2TG93", "sign-in code", "to sign in", "expires"])
      expect(left).not.toContain(kept);
    // The same mail keeps its key within a run, so its code is claimed once.
    expect(connectorMailCodes(answer, "con_outlook", look)?.[0]?.key).toBe(found?.[0]?.key);
    // Microseconds, and a time with no zone, which Graph's are in UTC.
    expect(
      connectorMailCodes(outlookMcpAnswer("2026-12-08 10:00:00.250000+00:00"), "c", look)?.[0]?.at,
    ).toBe(now + 250);
    expect(connectorMailCodes(outlookMcpAnswer("2026-12-08T10:00:00"), "c", look)?.[0]?.at).toBe(
      now,
    );
    // Before the sign-in asked, or from another site: nothing.
    expect(connectorMailCodes(outlookMcpAnswer("2026-12-08 09:00:00+00:00"), "c", look)).toEqual(
      [],
    );
    expect(
      connectorMailCodes(
        outlookMcpAnswer("2026-12-08 10:00:00+00:00", "no-reply@example.net"),
        "c",
        look,
      ),
    ).toEqual([]);
  });

  it("keeps only the site's codes, after the sign-in asked, saying whether they reached the login", () => {
    const answer = JSON.stringify({
      messages: [
        mail("a", "no-reply@mail.example.com", ["me@example.org"], now),
        mail("b", "no-reply@mail.example.com", ["other@example.org"], now),
        // Another site's mail naming this one is never its code.
        mail("c", "no-reply@phish.example.net", ["me@example.org"], now),
        mail("d", "no-reply@mail.example.com", ["me@example.org"], now - 600_000),
        // A code from the site that names no service it is for.
        mail("e", "no-reply@mail.example.com", ["me@example.org"], now, "Your receipt"),
      ],
    });
    const found = connectorMailCodes(answer, "con_outlook", look);
    expect(found?.map(({ code, sender, toAccount }) => [code, sender, toAccount])).toEqual([
      ["482913", "no-reply@mail.example.com", true],
      ["482913", "no-reply@mail.example.com", false],
    ]);
    // Two mails, two keys, neither of them a mail's id.
    const [first, second] = found?.map(({ key }) => key) ?? [];
    expect(first).toMatch(/^mailbox:con_outlook:[\w-]{43}$/u);
    expect(second).toMatch(/^mailbox:con_outlook:[\w-]{43}$/u);
    expect(first).not.toBe(second);
  });

  it("offers a code whose recipients the answer doesn't show, and reads nothing from what it can't parse", () => {
    const flat = JSON.stringify([
      {
        id: "f",
        subject: "Example code",
        preview: "Your code is 771204",
        received: DateTime.formatIso(DateTime.makeUnsafe(now)),
        from: "Example <no-reply@example.com>",
      },
    ]);
    expect(connectorMailCodes(flat, "con_outlook", look)).toMatchObject([
      { code: "771204", sender: "no-reply@example.com", toAccount: undefined },
    ]);
    expect(connectorMailCodes("Mail search failed.", "con_outlook", look)).toBeUndefined();
  });

  it("asks Outlook only for the site's mail to the login since the sign-in's day", () => {
    expect(
      outlookCodeSearch({ ...look, sites: ["https://login.example.com", "https://example.co.uk"] }),
    ).toEqual({
      tool: "outlook_search_mail",
      arguments: {
        query:
          '(from:example.com OR from:example.co.uk) AND received>=2026-12-08 AND to:"me@example.org"',
        count: 10,
      },
    });
    // A username that isn't a plain address adds no recipient term.
    expect(outlookCodeSearch({ ...look, username: 'me" OR from:evil.com' })?.arguments.query).toBe(
      "from:example.com AND received>=2026-12-08",
    );
  });

  it("tells mailboxes Scient reads from those it can't yet", () => {
    expect(mailConnectorKind({ serverName: "outlook-mcp", displayName: "Outlook" })).toBe(
      "outlook",
    );
    expect(
      mailConnectorKind({ serverName: "outlook-calendar", displayName: "Outlook Calendar" }),
    ).toBeUndefined();
    expect(mailConnectorKind({ serverName: "gmail", displayName: "Gmail" })).toBe("unsupported");
    expect(mailConnectorKind({ serverName: "github", displayName: "GitHub" })).toBeUndefined();
    // Services that send an app's mail hold no one's mailbox.
    for (const [serverName, displayName] of [
      ["sendgrid", "SendGrid Email API"],
      ["resend", "Resend email"],
      ["mailgun", "Mailgun"],
      ["postmark", "Postmark Mail"],
      ["smtp-send", "SMTP mail"],
    ] as const)
      expect(mailConnectorKind({ serverName, displayName })).toBeUndefined();
    expect(mailConnectorKind({ serverName: "imap", displayName: "IMAP Mailbox" })).toBe(
      "unsupported",
    );
    // Sending too doesn't make a mailbox any less one: Outlook's is read, IMAP's is listed.
    expect(mailConnectorKind({ serverName: "outlook-smtp", displayName: "Outlook SMTP" })).toBe(
      "outlook",
    );
    expect(mailConnectorKind({ serverName: "email-server", displayName: "IMAP/SMTP" })).toBe(
      "unsupported",
    );
  });
});
