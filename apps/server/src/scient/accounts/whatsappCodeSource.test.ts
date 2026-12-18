import { describe, expect, it } from "@effect/vitest";
import {
  WhatsAppToolError,
  type WhatsAppChat,
  type WhatsAppMessage,
  type WhatsAppStatus,
} from "@t3tools/contracts";
import { DateTime, Effect, Stream } from "effect";
import type { WhatsAppService } from "../whatsapp/WhatsAppService.ts";
import { whatsappCodeReader } from "./whatsappCodeSource.ts";

const now = Date.UTC(2026, 11, 8, 10);
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const look = { sinceMs: now - 60_000, service: ["example"], sites: ["https://example.com"] };

const chat = (jid: string, name: string, kind: WhatsAppChat["kind"], at = now): WhatsAppChat => ({
  jid,
  name,
  kind,
  lastMessageAt: iso(at),
  unreadCount: 1,
  archived: false,
  pinned: false,
});
const message = (
  id: string,
  chatJid: string,
  senderName: string,
  text: string,
  at = now,
  fromMe = false,
): WhatsAppMessage => ({
  id,
  chatJid,
  chatName: senderName,
  senderJid: chatJid,
  senderName,
  fromMe,
  timestamp: iso(at),
  text,
});

/** A fake WhatsApp store: chats and their messages, as wacli would list them. */
const fakeWhatsApp = (input: {
  readonly status: WhatsAppStatus["state"];
  readonly chats?: ReadonlyArray<WhatsAppChat>;
  readonly messages?: Readonly<Record<string, ReadonlyArray<WhatsAppMessage>>>;
  readonly fails?: boolean;
}) => {
  const opened: Array<string> = [];
  const service = {
    status: Effect.succeed({ state: input.status, deviceName: "Scient", platformSupported: true }),
    changes: Stream.empty,
    startLink: Effect.die("unused"),
    cancelLink: Effect.die("unused"),
    unlink: Effect.die("unused"),
    listChats: () =>
      input.fails
        ? Effect.fail(new WhatsAppToolError({ code: "not-connected", message: "Not connected." }))
        : Effect.succeed(input.chats ?? []),
    listMessages: ({ chat }: { readonly chat: string }) =>
      Effect.sync(() => {
        opened.push(chat);
        return input.messages?.[chat] ?? [];
      }),
    searchMessages: () => Effect.die("unused"),
    searchContacts: () => Effect.die("unused"),
    sendText: () => Effect.die("unused"),
    sendFile: () => Effect.die("unused"),
  } satisfies WhatsAppService["Service"];
  return { service, opened };
};

const linked = { _tag: "Linked", account: "+15550100", connection: "connected" } as never;

describe("sign-in codes from WhatsApp", () => {
  it.effect(
    "offers codes from one-to-one chats that name the service, sent after the sign-in asked",
    () =>
      Effect.gen(function* () {
        const { service, opened } = fakeWhatsApp({
          status: linked,
          chats: [
            chat("example@s.whatsapp.net", "Example", "dm"),
            chat("mom@s.whatsapp.net", "Mom", "dm"),
            chat("family@g.us", "Family", "group"),
            chat("old@s.whatsapp.net", "Example Old", "dm", now - 3_600_000),
          ],
          messages: {
            "example@s.whatsapp.net": [
              message(
                "3EB0C431D2A8F0AB01",
                "example@s.whatsapp.net",
                "Example",
                "Your verification code is 482913",
              ),
              message(
                "2",
                "example@s.whatsapp.net",
                "Example",
                "Your code is 111111",
                now - 600_000,
              ),
              message("3", "example@s.whatsapp.net", "Example", "My code is 222222", now, true),
            ],
            // A person's message with a code that names nothing is never offered.
            "mom@s.whatsapp.net": [
              message("4", "mom@s.whatsapp.net", "Mom", "Code 333333 for the gate"),
            ],
          },
        });
        const reader = whatsappCodeReader(service);
        expect(yield* reader.sources).toEqual([
          { id: "whatsapp", kind: "whatsapp", name: "WhatsApp", state: "ready" },
        ]);
        const found = (yield* reader.read("whatsapp", look)) ?? [];
        expect(
          found.map(({ key, code, source, sender, toAccount }) => [
            key,
            code,
            source,
            sender,
            toAccount,
          ]),
        ).toEqual([
          [
            expect.stringMatching(/^whatsapp:[\w-]{43}$/u),
            "482913",
            "whatsapp",
            "example@s.whatsapp.net",
            undefined,
          ],
        ]);
        // Only the code and who sent it leave the reader: no message id or message text.
        const left = JSON.stringify(found);
        expect(left).not.toContain("3EB0C431D2A8F0AB01");
        expect(left).not.toContain("verification");
        // Groups and chats quiet since the sign-in asked are never opened.
        expect(opened).toEqual(["example@s.whatsapp.net", "mom@s.whatsapp.net"]);
        // The same message keeps its key within a run, so its code is claimed once.
        expect((yield* reader.read("whatsapp", look))?.[0]?.key).toBe(found[0]?.key);
      }),
  );

  it.effect("says WhatsApp needs linking, and reads nothing when it can't", () =>
    Effect.gen(function* () {
      const unlinked = whatsappCodeReader(fakeWhatsApp({ status: { _tag: "Unlinked" } }).service);
      expect((yield* unlinked.sources).map(({ state }) => state)).toEqual(["not-linked"]);
      const failing = whatsappCodeReader(fakeWhatsApp({ status: linked, fails: true }).service);
      // Unknown this time, not empty: codes it found before stand.
      expect(yield* failing.read("whatsapp", look)).toBeUndefined();
    }),
  );

  it.effect("names the chat as the person saved it, not as its sender calls itself", () =>
    Effect.gen(function* () {
      const saved = "example@s.whatsapp.net";
      const stranger = "15550101@s.whatsapp.net";
      const { service } = fakeWhatsApp({
        status: linked,
        chats: [chat(saved, "Example", "dm"), chat(stranger, "+1 555 0101", "dm")],
        messages: {
          [saved]: [
            {
              ...message("5", saved, "Example", "Your verification code is 482913"),
              senderName: "Promotions",
            },
          ],
          // A stranger who calls itself the service names nothing the person saved.
          [stranger]: [
            {
              ...message("6", stranger, "+1 555 0101", "Code 444444"),
              senderName: "Example",
            },
          ],
        },
      });
      const found = (yield* whatsappCodeReader(service).read("whatsapp", look)) ?? [];
      expect(found.map(({ code, senderName }) => [code, senderName])).toEqual([
        ["482913", "Example"],
      ]);
    }),
  );
});
