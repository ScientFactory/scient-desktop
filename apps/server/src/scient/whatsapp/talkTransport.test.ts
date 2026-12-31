import { invitationText } from "./signInMessage.ts";
import { readMessages } from "./wacliJson.ts";
import { describe, expect, it } from "@effect/vitest";
import { WhatsAppToolError } from "@t3tools/contracts/scient/whatsapp";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  GROUP_PROOF_MAX_AGE_MS,
  makeTalkTransport,
  type TalkTransportDeps,
  type WacliReply,
} from "./talkTransport.ts";

const OWN = "972500000001@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";
const NOW = 1_800_000_000_000;
const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

/** A message as `messages show` prints it: the user's own text in their own chat. */
const row = (fields: Record<string, unknown> = {}) => ({
  ChatJID: OWN,
  MsgID: "M1",
  SenderJID: OWN,
  SenderName: "me",
  FromMe: true,
  Timestamp: iso(NOW - 5_000),
  Text: "@scient summarise the paper",
  DisplayText: "@scient summarise the paper",
  IsForwarded: false,
  ForwardingScore: 0,
  ReactionToID: "",
  ReactionEmoji: "",
  MediaType: "",
  MediaCaption: "",
  Filename: "",
  MimeType: "",
  Edited: false,
  Revoked: false,
  DeletedForMe: false,
  ...fields,
});

interface Scenario {
  readonly account?: string;
  readonly linkedJid?: string;
  readonly connectedAt?: number | undefined;
  readonly messages?: Record<string, object>;
  readonly groups?: ReadonlyArray<object>;
  readonly participants?: Record<string, ReadonlyArray<object>>;
  readonly changes?: WacliReply;
  readonly ownerPage?: WacliReply;
  readonly media?: { readonly bytes: Uint8Array; readonly mimeType: string | undefined };
  readonly sendText?: TalkTransportDeps["sendText"];
  readonly onShow?: (id: string) => Effect.Effect<void>;
  /** `chats show` rows by JID. */
  readonly chats?: Record<string, object>;
  /** Commands that fail to read, by name. */
  readonly unreadable?: ReadonlyArray<string>;
  /** Texts of sends WhatsApp never confirmed. */
  readonly unconfirmed?: ReadonlyArray<string>;
}

const ok = (data: unknown): WacliReply => ({ ok: true, data });

function fakeDeps(scenario: Scenario) {
  const calls: Array<string> = [];
  const sends: Array<Parameters<TalkTransportDeps["sendText"]>[0]> = [];
  const files: Array<Parameters<TalkTransportDeps["sendFile"]>[0]> = [];
  const downloads: Array<string> = [];
  const sent: Array<string> = [];
  const state = { account: scenario.account ?? "+972500000001" };
  const flag = (args: ReadonlyArray<string>, name: string) =>
    args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? "";
  const deps: TalkTransportDeps = {
    read: (args, name) =>
      Effect.gen(function* () {
        calls.push(args.join(" "));
        if (scenario.unreadable?.includes(name))
          return { ok: false, error: "disk I/O error" } as const;
        switch (name) {
          case "chats show": {
            const found = scenario.chats?.[flag(args, "jid")];
            return found === undefined
              ? ({ ok: false, error: "sql: no rows in result set" } as const)
              : ok(found);
          }
          case "messages show": {
            const id = flag(args, "id");
            yield* scenario.onShow?.(id) ?? Effect.void;
            const found = scenario.messages?.[`${flag(args, "chat")}/${id}`];
            return found === undefined
              ? ({ ok: false, error: "sql: no rows in result set" } as const)
              : ok(found);
          }
          case "messages list":
            return scenario.ownerPage ?? ok(undefined);
          case "messages changes":
            return (
              scenario.changes ??
              ok({ store_id: "s1", changes: [], has_more: false, next_checkpoint: "CP2" })
            );
          case "groups list": {
            const query = flag(args, "query");
            return ok(
              (scenario.groups ?? []).filter(
                (group) => query === "" || (group as { JID: string }).JID.includes(query),
              ),
            );
          }
          case "groups participants list":
            return ok(scenario.participants?.[flag(args, "jid")] ?? []);
          default:
            return { ok: false, error: `unexpected ${name}` } as const;
        }
      }),
    sendTyping: () => Effect.void,
    doctor: Effect.sync(() => ({
      authenticated: true,
      session_revoked: false,
      linked_jid: scenario.linkedJid ?? "972500000001:7@s.whatsapp.net",
    })),
    account: Effect.sync(() => state.account),
    connectedAt: Effect.succeed(
      "connectedAt" in scenario ? scenario.connectedAt : NOW - 60 * 60_000,
    ),
    // The service saves what it sent before it answers.
    sendText: (request) =>
      (scenario.sendText?.(request) ?? Effect.sync(() => `SENT${sends.push(request)}`)).pipe(
        Effect.tap((id) => Effect.sync(() => void sent.push(id))),
      ),
    sendFile: (request) =>
      Effect.sync(() => {
        sent.push(`FILE${files.push(request)}`);
        return `FILE${files.length}`;
      }),
    downloadMedia: (input) =>
      Effect.sync(() => {
        downloads.push(`${input.chat}/${input.id}`);
        return scenario.media ?? { bytes: new Uint8Array(), mimeType: undefined };
      }),
    sent: {
      has: (id) => Effect.sync(() => sent.includes(id)),
      unconfirmed: (text) => Effect.sync(() => (scenario.unconfirmed ?? []).includes(text.trim())),
    },
  };
  return { deps, calls, sends, files, downloads, sent, state };
}

const transportFor = (scenario: Scenario) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const fake = fakeDeps(scenario);
    return { ...fake, talk: yield* makeTalkTransport(fake.deps) };
  });

const failure = <A>(effect: Effect.Effect<A, WhatsAppToolError>) => Effect.flip(effect);

const groupRow = (fields: Record<string, unknown> = {}) => ({
  JID: GROUP,
  Name: "Scient",
  OwnerJID: OWN,
  IsParent: false,
  LinkedParentJID: "",
  CreatedAt: iso(NOW - 86_400_000),
  LeftAt: "0001-01-01T00:00:00Z",
  UpdatedAt: iso(NOW - 60_000),
  ...fields,
});
const member = (jid: string, updatedAt: number, chat = GROUP) => ({
  group_jid: chat,
  user_jid: jid,
  role: "superadmin",
  updated_at: iso(updatedAt),
});

describe("talkTransport", () => {
  it.effect("reads only the user's own original messages", () =>
    Effect.gen(function* () {
      const messages = {
        [`${OWN}/M1`]: row(),
        [`${OWN}/EDITED`]: row({ MsgID: "EDITED", Edited: true }),
        [`${OWN}/FWD`]: row({ MsgID: "FWD", IsForwarded: true }),
        [`${OWN}/FWD2`]: row({ MsgID: "FWD2", ForwardingScore: 3 }),
        [`${OWN}/REACT`]: row({ MsgID: "REACT", ReactionToID: "M1", ReactionEmoji: "👍" }),
        [`${OWN}/GONE`]: row({ MsgID: "GONE", Revoked: true }),
        [`${OWN}/GONE2`]: row({ MsgID: "GONE2", deleted_at: iso(NOW) }),
        [`${OWN}/PURGED`]: row({ MsgID: "PURGED", payload_purged_at: iso(NOW) }),
        // What this device sent is stored without a sender.
        [`${OWN}/DEVICE`]: row({ MsgID: "DEVICE", SenderJID: "" }),
        [`${OWN}/OTHER`]: row({
          MsgID: "OTHER",
          FromMe: false,
          SenderJID: "972500000002@s.whatsapp.net",
        }),
        [`${OWN}/PLACE`]: row({ MsgID: "PLACE", Text: "", MediaType: "location" }),
        [`${OWN}/ALIAS`]: row({ MsgID: "ALIAS", ChatJID: "123456@lid" }),
        [`${OWN}/VOICE`]: row({
          MsgID: "VOICE",
          Text: "",
          MediaType: "audio",
          MimeType: "audio/ogg; codecs=opus",
          quoted_msg_id: "SENT0",
        }),
      };
      const { talk, calls } = yield* transportFor({ messages });
      expect(yield* talk.message(OWN, "M1")).toEqual({
        chat: OWN,
        id: "M1",
        at: NOW - 5_000,
        text: "@scient summarise the paper",
      });
      expect(yield* talk.message(OWN, "VOICE")).toEqual({
        chat: OWN,
        id: "VOICE",
        at: NOW - 5_000,
        text: "",
        quotedId: "SENT0",
        media: "audio",
        mimeType: "audio/ogg; codecs=opus",
      });
      // A forward is the owner's material, marked so it never counts as their own words.
      for (const id of ["FWD", "FWD2"]) {
        expect(yield* talk.message(OWN, id), id).toMatchObject({ id, forwarded: true });
      }
      for (const id of [
        "EDITED",
        "REACT",
        "GONE",
        "GONE2",
        "PURGED",
        "DEVICE",
        "OTHER",
        "PLACE",
        "ALIAS",
        "MISSING",
      ]) {
        expect(yield* talk.message(OWN, id), id).toBeUndefined();
      }
      // Another person's chat is refused before anything is read from it.
      const before = calls.length;
      const refused = yield* failure(talk.message("972500000002@s.whatsapp.net", "M1"));
      expect(refused.code).toBe("invalid-input");
      expect(yield* failure(talk.message(OWN, "--chat=x"))).toMatchObject({
        code: "invalid-input",
      });
      expect(calls.length).toBe(before);
    }),
  );

  it.effect(
    "sends to the user's own chat with allow-self, and never mistakes its reply for theirs",
    () =>
      Effect.gen(function* () {
        const showing = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const sends: Array<Parameters<TalkTransportDeps["sendText"]>[0]> = [];
        const { talk, sent } = yield* transportFor({
          // wacli stores a sent message before it answers; here, with the sender the phone's
          // history would give it.
          messages: { [`${OWN}/SENT1`]: row({ MsgID: "SENT1", Text: "Scient · done" }) },
          onShow: () => Deferred.succeed(showing, undefined).pipe(Effect.asVoid),
          sendText: (request) =>
            Effect.gen(function* () {
              sends.push(request);
              yield* Deferred.await(release);
              return "SENT1";
            }),
        });
        const send = yield* Effect.forkChild(talk.send(OWN, "Scient · done", "M1"), {
          startImmediately: true,
        });
        const read = yield* Effect.forkChild(talk.message(OWN, "SENT1"), {
          startImmediately: true,
        });
        // The row must be checked only after the outstanding send is recorded.
        expect(yield* Deferred.isDone(showing)).toBe(false);
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(send)).toBe("SENT1");
        expect(yield* Fiber.join(read)).toBeUndefined();
        expect(sends).toEqual([{ to: OWN, text: "Scient · done", replyTo: "M1" }]);
        expect(sent).toEqual(["SENT1"]);
        // Only one person or group: never another chat, and never empty text.
        for (const chat of ["972500000002@s.whatsapp.net", "status@broadcast", "123@newsletter"]) {
          expect((yield* failure(talk.send(chat, "hi"))).code).toBe("invalid-input");
        }
        expect((yield* failure(talk.send(OWN, "  "))).code).toBe("invalid-input");
        expect(sends).toHaveLength(1);
      }),
  );

  it.effect("registers the sent ID even when cancelled during dispatch", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { talk, sent } = yield* transportFor({
        sendText: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return "SENT1";
          }),
      });
      const send = yield* Effect.forkChild(talk.send(OWN, "answer"));
      yield* Deferred.await(started);
      const cancel = yield* Effect.forkChild(Fiber.interrupt(send), { startImmediately: true });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(cancel);
      expect(sent).toEqual(["SENT1"]);
    }),
  );

  it.effect("follows the link: another account gives another own chat, a mismatch none", () =>
    Effect.gen(function* () {
      const { talk, state, deps } = yield* transportFor({});
      expect(yield* talk.selfChat()).toBe(OWN);
      // The link now shows another number while doctor still names the old one: refuse.
      state.account = "+972500000009";
      expect((yield* failure(talk.selfChat())).code).toBe("failed");
      const relinked = yield* makeTalkTransport({
        ...deps,
        doctor: Effect.succeed({
          authenticated: true,
          session_revoked: false,
          linked_jid: "972500000009:3@s.whatsapp.net",
        }),
      });
      expect(yield* relinked.selfChat()).toBe("972500000009@s.whatsapp.net");
      // A send to the old account's chat after a relink is just another person's chat.
      expect((yield* failure(relinked.send(OWN, "hi"))).code).toBe("invalid-input");
    }),
  );

  it.effect("uses a group only while a fresh member list shows the user alone", () =>
    Effect.gen(function* () {
      const fresh = NOW - 2 * 60_000;
      const message = row({ ChatJID: GROUP, MsgID: "G1" });
      const scenario = (fields: Partial<Scenario>): Scenario => ({
        groups: [groupRow()],
        participants: { [GROUP]: [member(OWN, fresh)] },
        messages: { [`${GROUP}/G1`]: message },
        ...fields,
      });

      const proven = yield* transportFor(scenario({}));
      expect(yield* proven.talk.message(GROUP, "G1")).toMatchObject({ chat: GROUP, id: "G1" });
      expect((yield* failure(proven.talk.send(GROUP, "Scient · ok"))).code).toBe("invalid-input");
      expect(proven.sends).toEqual([]);

      const cases: ReadonlyArray<readonly [string, Scenario, string]> = [
        [
          "another member",
          scenario({
            participants: {
              [GROUP]: [member(OWN, fresh), member("972500000002@s.whatsapp.net", fresh)],
            },
          }),
          "2 members",
        ],
        [
          "too old",
          scenario({
            participants: { [GROUP]: [member(OWN, NOW - GROUP_PROOF_MAX_AGE_MS - 60_000)] },
          }),
          "11 minutes ago",
        ],
        [
          "read before the connection",
          scenario({ connectedAt: NOW - 60_000 }),
          "before WhatsApp last connected",
        ],
        ["offline", scenario({ connectedAt: undefined }), "isn't connected"],
        ["no list", scenario({ participants: {} }), "no member list"],
        [
          "someone else alone",
          scenario({ participants: { [GROUP]: [member("123456@lid", fresh)] } }),
          "isn't shown as your number",
        ],
        ["community", scenario({ groups: [groupRow({ IsParent: true })] }), "community"],
        ["left", scenario({ groups: [groupRow({ LeftAt: iso(NOW - 1_000) })] }), "left this group"],
        ["unknown", scenario({ groups: [] }), "doesn't know this group"],
      ];
      for (const [name, value, evidence] of cases) {
        const { talk, sends, calls } = yield* transportFor(value);
        const sendError = yield* failure(talk.send(GROUP, "hi"));
        expect(sendError.code, name).toBe(
          ["another member", "community", "left"].includes(name) ? "invalid-input" : "failed",
        );
        expect(sendError.message, name).toContain(evidence);
        expect(sends, name).toEqual([]);
        expect((yield* failure(talk.message(GROUP, "G1"))).message, name).toContain(evidence);
        // The group's messages are never read without the proof.
        expect(
          calls.some((call) => call.startsWith("messages show")),
          name,
        ).toBe(false);
      }
    }),
  );

  it.effect("lists groups whose saved member list holds only the user", () =>
    Effect.gen(function* () {
      const alone = "120363000000000002@g.us";
      const shared = "120363000000000003@g.us";
      const community = "120363000000000004@g.us";
      const { talk } = yield* transportFor({
        groups: [
          groupRow({ JID: alone, Name: "Notes" }),
          groupRow({ JID: shared, Name: "Family" }),
          groupRow({ JID: community, Name: "Club", LinkedParentJID: "120363000000000009@g.us" }),
        ],
        participants: {
          [alone]: [member(OWN, NOW - 86_400_000, alone)],
          [shared]: [member(OWN, NOW, shared), member("972500000002@s.whatsapp.net", NOW, shared)],
          [community]: [member(OWN, NOW, community)],
        },
      });
      expect(yield* talk.privateGroups()).toEqual([{ chat: alone, name: "Notes" }]);
      expect(yield* talk.privateGroups(shared)).toEqual([]);
      expect(yield* talk.privateGroups(alone)).toEqual([{ chat: alone, name: "Notes" }]);
    }),
  );

  it.effect("passes on upserts since a checkpoint and refuses replaying everything", () =>
    Effect.gen(function* () {
      const { talk, calls } = yield* transportFor({
        changes: ok({
          store_id: "s1",
          changes: [
            { sequence: 1, operation: "upsert", chat_jid: OWN, msg_id: "A" },
            { sequence: 2, operation: "delete", chat_jid: OWN, msg_id: "B" },
            { sequence: 3, operation: "identity_move", chat_jid: OWN, msg_id: "C" },
            { sequence: 4, operation: "upsert", chat_jid: OWN, msg_id: "A" },
            { sequence: 5, operation: "upsert", chat_jid: GROUP, msg_id: "D" },
          ],
          has_more: true,
          next_checkpoint: "CP3",
        }),
      });
      expect(yield* talk.changes("CP2")).toEqual({
        storeId: "s1",
        checkpoint: "CP3",
        hasMore: true,
        changes: [
          { chat: OWN, id: "A" },
          { chat: GROUP, id: "D" },
        ],
      });
      expect(calls.at(-1)).toBe("messages changes --since=CP2 --limit=500");
      const malformed = yield* transportFor({
        changes: ok({
          store_id: "s1",
          changes: [{ operation: "upsert", msg_id: "x" }],
          has_more: false,
          next_checkpoint: "CP3",
        }),
      });
      expect(yield* malformed.talk.changes("CP2")).toMatchObject({
        skippedRows: true,
        changes: [],
        checkpoint: "CP3",
      });
      for (const checkpoint of ["beginning", "", "a b", "CP=/x"]) {
        expect((yield* failure(talk.changes(checkpoint))).code).toBe("invalid-input");
      }
      expect(calls).toHaveLength(1);

      const expired = yield* transportFor({
        changes: {
          ok: false,
          error:
            "expired checkpoint: obtain a fresh --checkpoint before a full export, then replay changes after processing that export; restart an invalidated export",
        },
      });
      expect(yield* failure(expired.talk.changes("CP1"))).toMatchObject({
        code: "invalid-input",
        message: expect.stringContaining("Take a new checkpoint"),
      });
      const relinked = yield* transportFor({
        changes: { ok: false, error: "checkpoint belongs to another store" },
      });
      expect((yield* failure(relinked.talk.changes("CP1"))).message).toContain(
        "earlier WhatsApp link",
      );
    }),
  );

  it.effect("downloads audio, photos, videos and documents from the owner", () =>
    Effect.gen(function* () {
      const pdf = new TextEncoder().encode("%PDF-1.7 tiny");
      const voice = new Uint8Array([0x4f, 0x67, 0x67, 0x53]);
      const messages = {
        [`${OWN}/PDF`]: row({
          MsgID: "PDF",
          Text: "",
          MediaType: "document",
          MimeType: "application/pdf; charset=binary",
          Filename: "../../paper.pdf",
        }),
        [`${OWN}/DOC`]: row({ MsgID: "DOC", MediaType: "document", MimeType: "application/zip" }),
        [`${OWN}/VIDEO`]: row({ MsgID: "VIDEO", MediaType: "video", MimeType: "video/mp4" }),
        [`${OWN}/VOICE`]: row({
          MsgID: "VOICE",
          MediaType: "audio",
          MimeType: "audio/ogg; codecs=opus",
        }),
        [`${OWN}/TEXT`]: row({ MsgID: "TEXT" }),
      };
      const good = yield* transportFor({
        messages,
        media: { bytes: pdf, mimeType: "application/pdf" },
      });
      expect(yield* good.talk.download(OWN, "PDF")).toEqual({
        bytes: pdf,
        filename: "paper.pdf",
        mimeType: "application/pdf",
      });
      const voiced = yield* transportFor({
        messages,
        media: { bytes: voice, mimeType: "audio/ogg; codecs=opus" },
      });
      expect(yield* voiced.talk.download(OWN, "VOICE")).toEqual({
        bytes: voice,
        filename: "whatsapp-VOICE.ogg",
        mimeType: "audio/ogg",
      });

      // A "PDF" whose bytes aren't one is refused after the download.
      const fake = yield* transportFor({
        messages,
        media: { bytes: new TextEncoder().encode("MZ"), mimeType: "application/pdf" },
      });
      expect((yield* failure(fake.talk.download(OWN, "PDF"))).message).toContain("PDF");

      const doc = yield* transportFor({
        messages,
        media: { bytes: new Uint8Array([80, 75]), mimeType: "application/zip" },
      });
      expect((yield* doc.talk.download(OWN, "DOC")).mimeType).toBe("application/zip");
      const clip = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);
      const video = yield* transportFor({
        messages,
        media: { bytes: clip, mimeType: "video/mp4" },
      });
      expect(yield* video.talk.download(OWN, "VIDEO")).toEqual({
        bytes: clip,
        filename: "whatsapp-VIDEO.mp4",
        mimeType: "video/mp4",
      });
      const notVideo = yield* transportFor({
        messages,
        media: { bytes: clip, mimeType: "text/html" },
      });
      expect((yield* failure(notVideo.talk.download(OWN, "VIDEO"))).code).toBe("invalid-input");
      // Everything else is refused before anything is fetched.
      const { talk, downloads } = yield* transportFor({ messages });
      for (const id of ["TEXT", "MISSING"]) {
        expect((yield* failure(talk.download(OWN, id))).code, id).toBe("invalid-input");
      }
      expect((yield* failure(talk.download("972500000002@s.whatsapp.net", "PDF"))).code).toBe(
        "invalid-input",
      );
      expect(downloads).toEqual([]);
    }),
  );

  it.effect("refuses an account whose link WhatsApp no longer confirms", () =>
    Effect.gen(function* () {
      const { deps } = fakeDeps({});
      const talk = yield* makeTalkTransport({
        ...deps,
        doctor: Effect.succeed({ authenticated: false, session_revoked: true, linked_jid: null }),
      });
      expect((yield* failure(talk.selfChat())).code).toBe("not-linked");
      expect(
        (yield* failure(
          makeTalkTransport({
            ...deps,
            doctor: Effect.fail(new WhatsAppToolError({ code: "failed", message: "x" })),
          }).pipe(Effect.flatMap((other) => other.send(OWN, "hi"))),
        )).code,
      ).toBe("failed");
    }),
  );
});
it.effect("only owner-authored original mentions can reference a same-chat message and file", () =>
  Effect.gen(function* () {
    const dm = "1555555@s.whatsapp.net";
    const messages: Record<string, object> = {};
    const fake = fakeDeps({
      messages,
      media: { bytes: new TextEncoder().encode("%PDF-1.7"), mimeType: "application/pdf" },
    });
    const transport = yield* makeTalkTransport(fake.deps);
    for (const chat of [GROUP, dm, "222@lid"]) {
      const key = chat + "/M1";
      for (const fields of [
        { FromMe: false },
        { SenderJID: dm },
        { SenderJID: "" },
        { Text: "@scientist query" },
        { Text: "hi@scient.org" },
        { Text: "see @scient.org" },
        { Text: "hey @scient_notes" },
        { Text: "https://example.com/@scient" },
        { Edited: true },
        { Revoked: true },
        { IsForwarded: true },
        { ReactionToID: "M2" },
      ]) {
        messages[key] = row({ ChatJID: chat, ...fields });
        expect(yield* transport.message(chat, "M1", true)).toBeUndefined();
      }
      messages[key] = row({
        ChatJID: chat,
        Text: "please @scient summarize",
        quoted_msg_id: "M2",
        quoted_sender_jid: dm,
      });
      const request = yield* transport.message(chat, "M1", true);
      if (!request) return expect.fail("missing mention");
      const quote = row({
        ChatJID: chat,
        MsgID: "M2",
        FromMe: false,
        SenderJID: dm,
        Text: "see paper",
        MediaType: "document",
        MimeType: "application/pdf",
      });
      for (const fields of [
        { ChatJID: OWN },
        { MediaType: "image" },
        { MediaType: "audio" },
        { SenderJID: OWN },
        { Revoked: true },
        { Edited: true },
      ]) {
        messages[chat + "/M2"] = { ...quote, ...fields };
        yield* Effect.flip(transport.quote(request));
      }
      messages[chat + "/M2"] = quote;
      expect((yield* transport.quote(request)).media?.media).toBe("document");
      yield* Effect.flip(transport.quote({ ...request, quotedId: "M3" }));
      yield* Effect.flip(transport.download(chat, "M2", true));
    }
    expect(fake.downloads).toEqual([GROUP + "/M2", dm + "/M2", "222@lid/M2"]);
    fake.sent.push("M1");
    expect(yield* transport.message(GROUP, "M1", true)).toBeUndefined();
    expect(yield* transport.message("status@broadcast", "M1", true)).toBeUndefined();
  }),
);

it.effect("uses a complete owner page to skip other people's messages, never a truncated one", () =>
  Effect.gen(function* () {
    const changes = ok({
      store_id: "one",
      next_checkpoint: "CP2",
      has_more: false,
      changes: [GROUP, GROUP, OWN].map((chat_jid, i) => ({
        operation: "upsert",
        chat_jid,
        msg_id: "m" + i,
        message_time: iso(NOW),
      })),
    });
    for (const has_more of [false, true]) {
      const { talk, calls } = yield* transportFor({
        changes,
        ownerPage: ok({ page: { has_more }, messages: [row({ MsgID: "m1", ChatJID: GROUP })] }),
      });
      const page = yield* talk.changes("CP1", { chat: OWN, self: OWN, since: NOW - 3000 });
      expect(page.changes.map((c) => c.id)).toEqual(has_more ? ["m0", "m1", "m2"] : ["m1", "m2"]);
      expect(calls.at(-1)).toContain("messages list --from-me");
    }
  }),
);

describe("authorized chats", () => {
  const DM = "15555550100@s.whatsapp.net";
  const OTHER = "972500000002@s.whatsapp.net";

  it.effect("take the owner's unprefixed originals without a roster, and nothing else", () =>
    Effect.gen(function* () {
      const messages: Record<string, object> = {};
      // Others joined the dedicated group: no solo proof holds, and none is needed.
      const fake = fakeDeps({
        messages,
        groups: [groupRow()],
        participants: { [GROUP]: [member(OWN, NOW), member(OTHER, NOW)] },
        media: { bytes: new TextEncoder().encode("%PDF-1.7"), mimeType: "application/pdf" },
        unconfirmed: ["the agent's lost words"],
      });
      const talk = yield* makeTalkTransport(fake.deps);
      for (const chat of [GROUP, DM]) {
        const key = `${chat}/M1`;
        messages[key] = row({ ChatJID: chat, Text: "summarise it" });
        expect(yield* talk.message(chat, "M1", true)).toBeUndefined();
        expect(yield* talk.message(chat, "M1", true, true)).toMatchObject({
          chat,
          id: "M1",
          text: "summarise it",
        });
        for (const fields of [
          { FromMe: false, SenderJID: OTHER },
          // What this device sent, the agent tools' sends included, carries no sender.
          { SenderJID: "" },
          { Edited: true },
          { Revoked: true },
          { ReactionToID: "M0" },
          { Text: "the agent's lost words" },
        ]) {
          messages[key] = row({ ChatJID: chat, Text: "summarise it", ...fields });
          expect(yield* talk.message(chat, "M1", true, true)).toBeUndefined();
        }
        messages[key] = row({ ChatJID: chat, Text: "@scient summarise it", IsForwarded: true });
        expect(yield* talk.message(chat, "M1", true, true)).toMatchObject({ forwarded: true });
        // A forwarded tag never addresses Scient.
        expect(yield* talk.message(chat, "M1", true)).toBeUndefined();
        messages[`${chat}/DOC`] = row({
          ChatJID: chat,
          MsgID: "DOC",
          Text: "",
          MediaType: "document",
          MimeType: "application/pdf",
          Filename: "paper.pdf",
        });
        yield* Effect.flip(talk.download(chat, "DOC", true));
        expect((yield* talk.download(chat, "DOC", true, true)).filename).toBe("paper.pdf");
      }
      // The flag means nothing without `mention`: the solo proof still decides.
      messages[`${GROUP}/M1`] = row({ ChatJID: GROUP, Text: "summarise it" });
      expect((yield* failure(talk.message(GROUP, "M1", false, true))).code).toBe("invalid-input");
      expect(yield* talk.message("status@broadcast", "M1", true, true)).toBeUndefined();
      fake.sent.push("M1");
      expect(yield* talk.message(GROUP, "M1", true, true)).toBeUndefined();
      expect(fake.calls.some((call) => call.startsWith("groups participants"))).toBe(true);
    }),
  );

  it.effect("finds what the owner quoted under another of their ids", () =>
    Effect.gen(function* () {
      const owner = "972500000009@s.whatsapp.net";
      const lid = "777@lid";
      const from = { FromMe: false, SenderJID: lid };
      const messages = {
        [`${lid}/M1`]: row({ ...from, ChatJID: lid, Text: "and this?", quoted_msg_id: "Q1" }),
        [`${owner}/Q1`]: row({ ...from, ChatJID: owner, MsgID: "Q1", Text: "the first draft" }),
      };
      const { deps } = fakeDeps({ messages });
      const talk = yield* makeTalkTransport({
        ...deps,
        owner: Effect.succeed({ jid: owner, also: [lid] }),
      });
      const request = yield* talk.message(lid, "M1", true, true);
      if (!request) return expect.fail("missing request");
      expect(yield* talk.quote(request, true)).toEqual({ text: "the first draft" });
    }),
  );

  it.effect("tells its own sends apart while the store can't be read", () =>
    Effect.gen(function* () {
      const { talk, sent } = yield* transportFor({ unreadable: ["messages show"] });
      sent.push("mine");
      expect(yield* talk.sentHere(OTHER, "mine", "yes")).toBe(true);
      expect(yield* talk.sentHere(OTHER, "theirs", "yes")).toBe(false);
    }),
  );

  it.effect("resolve a quote under an unprefixed owner request only when allowed", () =>
    Effect.gen(function* () {
      const messages = {
        [`${GROUP}/M1`]: row({
          ChatJID: GROUP,
          Text: "what does this say?",
          quoted_msg_id: "Q1",
          quoted_sender_jid: OTHER,
        }),
        [`${GROUP}/Q1`]: row({
          ChatJID: GROUP,
          MsgID: "Q1",
          FromMe: false,
          SenderJID: OTHER,
          Text: "see you at 5",
        }),
      };
      const { talk } = yield* transportFor({ messages });
      const request = yield* talk.message(GROUP, "M1", true, true);
      if (!request) return expect.fail("missing request");
      yield* Effect.flip(talk.quote(request));
      expect(yield* talk.quote(request, true)).toEqual({ text: "see you at 5" });
    }),
  );

  it.effect("answer in any person's chat or group, quoting the original, without a roster", () =>
    Effect.gen(function* () {
      const { talk, sends, sent, calls } = yield* transportFor({});
      expect(yield* talk.sendChat(GROUP, "Scient · the answer", "M1")).toBe("SENT1");
      expect(yield* talk.sendChat(DM, "Scient · the answer", "M2")).toBe("SENT2");
      expect(yield* talk.sendChat(OWN, "Scient · the answer")).toBe("SENT3");
      expect(sends).toEqual([
        { to: GROUP, text: "Scient · the answer", replyTo: "M1" },
        { to: DM, text: "Scient · the answer", replyTo: "M2" },
        { to: OWN, text: "Scient · the answer", replyTo: undefined },
      ]);
      expect(sent).toEqual(["SENT1", "SENT2", "SENT3"]);
      expect(calls.some((call) => call.startsWith("groups"))).toBe(false);
      for (const [chat, text, replyTo] of [
        ["status@broadcast", "hi", undefined],
        ["123@newsletter", "hi", undefined],
        [GROUP, "  ", undefined],
        [GROUP, "@Scient do more", undefined],
        [GROUP, "x".repeat(4097), undefined],
        [GROUP, "hi", "not an id!"],
      ] as const) {
        expect((yield* failure(talk.sendChat(chat, text, replyTo))).code).toBe("invalid-input");
      }
      // The legacy reply still goes only to the user's own chat.
      yield* failure(talk.send(GROUP, "hi"));
      expect(sends).toHaveLength(3);
    }),
  );

  it.effect("send a file through the service, remembered as Scient's own", () =>
    Effect.gen(function* () {
      const { talk, files, sent } = yield* transportFor({});
      expect(yield* talk.sendFile(GROUP, "/work/report.pdf", "Scient · the report", "M1")).toBe(
        "FILE1",
      );
      expect(yield* talk.sendFile(OWN, "/work/plot.png", "")).toBe("FILE2");
      expect(files).toEqual([
        { to: GROUP, path: "/work/report.pdf", caption: "Scient · the report", replyTo: "M1" },
        { to: OWN, path: "/work/plot.png", caption: "", replyTo: undefined },
      ]);
      expect(sent).toEqual(["FILE1", "FILE2"]);
      for (const [chat, path, caption] of [
        ["status@broadcast", "/work/a.pdf", ""],
        [GROUP, " ", ""],
        [GROUP, "/work/a\0.pdf", ""],
        [GROUP, "/work/a.pdf", "@scient again"],
      ] as const) {
        expect((yield* failure(talk.sendFile(chat, path, caption))).code).toBe("invalid-input");
      }
      expect(files).toHaveLength(2);
    }),
  );

  it.effect("tell a group that is gone from one that couldn't be read", () =>
    Effect.gen(function* () {
      const LEFT = "120363000000000002@g.us";
      const NEVER = "120363000000000003@g.us";
      const { talk } = yield* transportFor({
        groups: [groupRow()],
        chats: {
          [LEFT]: { jid: LEFT, kind: "group", name: "Old project" },
          [DM]: { jid: DM, kind: "dm", name: "Dana" },
          [OTHER]: { jid: OTHER, kind: "dm", name: OTHER },
        },
      });
      expect(yield* talk.chatInfo(GROUP)).toEqual({ name: "Scient", unavailable: false });
      expect(yield* talk.chatInfo(LEFT)).toEqual({ name: "Old project", unavailable: true });
      expect(yield* talk.chatInfo(NEVER)).toEqual({ name: "", unavailable: true });
      expect(yield* talk.chatInfo(DM)).toEqual({ name: "Dana", unavailable: false });
      expect(yield* talk.chatInfo(OTHER)).toEqual({ name: "", unavailable: false });
      expect(yield* talk.chatInfo("15555550199@s.whatsapp.net")).toEqual({
        name: "",
        unavailable: false,
      });
      expect((yield* failure(talk.chatInfo("status@broadcast"))).code).toBe("invalid-input");
      for (const unreadable of [["groups list"], ["chats show"]]) {
        const broken = yield* transportFor({ groups: [], unreadable });
        expect((yield* failure(broken.talk.chatInfo(LEFT))).code).toBe("failed");
      }
    }),
  );

  it.effect("changes keep the owner's unprefixed messages in other chats", () =>
    Effect.gen(function* () {
      const changes = ok({
        store_id: "one",
        next_checkpoint: "CP2",
        has_more: false,
        changes: [
          { operation: "upsert", chat_jid: DM, msg_id: "plain", message_time: iso(NOW) },
          { operation: "upsert", chat_jid: DM, msg_id: "theirs", message_time: iso(NOW) },
        ],
      });
      const { talk } = yield* transportFor({
        changes,
        ownerPage: ok({
          page: { has_more: false },
          messages: [row({ MsgID: "plain", ChatJID: DM, Text: "and the second figure?" })],
        }),
      });
      const page = yield* talk.changes("CP1", { chat: GROUP, self: OWN, since: NOW - 3000 });
      expect(page.changes.map((c) => c.id)).toEqual(["plain"]);
    }),
  );
});

it.effect(
  "keeps a direct approval quote only on the owner path and ignores uncertain agent sends",
  () =>
    Effect.gen(function* () {
      const Text = "/approve 12345678";
      const approval = row({ Text, quoted_msg_id: "S2" });
      const messages = { [OWN + "/M1"]: approval };
      const { talk } = yield* transportFor({ messages });
      expect(yield* talk.message(OWN, "M1", false, true)).toMatchObject({
        text: Text,
        quotedId: "S2",
      });
      const uncertain = yield* transportFor({ messages, unconfirmed: [Text] });
      expect(yield* uncertain.talk.message(OWN, "M1", false, true)).toBeUndefined();
      const agent = readMessages({
        messages: [
          approval,
          row({ Text: "", DisplayText: Text }),
          row({ Text: "✦ *Scient*\n" + invitationText + "\nhttps://example.invalid/finish#token" }),
          row({ Text: "normal" }),
        ],
      });
      expect(agent.map((m) => m.text)).toEqual(["normal"]);
    }),
);

it.effect("reads the conversation before a request and the groups a person writes in", () =>
  Effect.gen(function* () {
    const DANA = "15555550100@s.whatsapp.net";
    const fake = yield* transportFor({
      ownerPage: ok({
        messages: [
          // wacli lists newest first and compares whole seconds.
          row({ MsgID: "late", ChatJID: DANA, Timestamp: iso(NOW + 1_000), Text: "After" }),
          row({ MsgID: "timeless", ChatJID: DANA, Timestamp: "", Text: "No time" }),
          row({ MsgID: "same", ChatJID: DANA, Timestamp: iso(NOW + 300), Text: "Same second" }),
          row({ MsgID: "gone", ChatJID: DANA, Revoked: true, Text: "Deleted for everyone" }),
          row({ MsgID: "mine", ChatJID: DANA, DeletedForMe: true, Text: "Deleted for me" }),
          row({ MsgID: "fwd", ChatJID: DANA, IsForwarded: true, Text: "Passed on" }),
          row({ MsgID: "n2", ChatJID: DANA, FromMe: false, SenderName: "Dana", Text: "Tuesday?" }),
          row({ MsgID: "n1", ChatJID: DANA, Text: "Hi Dana" }),
          row({ MsgID: "x", ChatJID: GROUP, ChatName: "Lab", FromMe: false }),
          row({ MsgID: "y", ChatJID: GROUP, ChatName: "Lab", FromMe: false }),
        ],
      }),
    });
    const rows = yield* fake.talk.conversation(DANA, NOW + 500, 25);
    expect(rows.map((m) => [m.id, m.senderName, m.forwarded ?? false])).toEqual([
      ["n1", "me", false],
      ["n2", "Dana", false],
      ["fwd", "me", true],
      ["same", "me", false],
    ]);
    expect(fake.calls.at(-1)).toBe(
      `messages list --chat=${DANA} --before=${iso(NOW + 1_000)} --limit=25`,
    );
    expect(yield* fake.talk.groupsOf(DANA)).toEqual([{ jid: GROUP, name: "Lab" }]);
    expect(fake.calls.at(-1)).toBe(`messages list --sender=${DANA} --limit=500`);
    // Only a real chat or person is read.
    expect((yield* failure(fake.talk.conversation("status@broadcast", NOW, 25))).code).toBe(
      "invalid-input",
    );
    expect(yield* fake.talk.groupsOf(GROUP)).toEqual([]);
  }),
);
