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

describe("codes from a connected mailbox", () => {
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
    expect(
      connectorMailCodes(answer, "con_outlook", look).map(({ key, code, sender, toAccount }) => [
        key,
        code,
        sender,
        toAccount,
      ]),
    ).toEqual([
      ["mailbox:con_outlook:a", "482913", "no-reply@mail.example.com", true],
      ["mailbox:con_outlook:b", "482913", "no-reply@mail.example.com", false],
    ]);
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
    expect(connectorMailCodes("Mail search failed.", "con_outlook", look)).toEqual([]);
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
  });
});
