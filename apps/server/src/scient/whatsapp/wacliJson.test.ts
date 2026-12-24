import { expect, it } from "@effect/vitest";
import { readExactMessage, readMessages, readChats, sendFailure } from "./wacliJson.ts";

const chat = "123456789@s.whatsapp.net";
const row = {
  ChatJID: chat,
  MsgID: "A",
  Text: "draft",
  Filename: "draft.pdf",
  MediaType: "document",
};

it("shows replies, edits, files, reaction changes and removals without stale previews", () => {
  const reaction = { ChatJID: chat, ReactionToID: "A", DisplayText: "reacted to a stale preview" };
  expect(
    readMessages({
      messages: [
        { ...row, Edited: true, quoted_msg_id: "B", quoted_sender_jid: "123@lid" },
        { ...reaction, MsgID: "C", ReactionEmoji: "👍" },
        { ...reaction, MsgID: "D", ReactionEmoji: "" },
      ],
    }),
  ).toMatchObject([
    {
      id: "A",
      replyTo: "B",
      replyToSender: "123@lid",
      edited: true,
      filename: "draft.pdf",
      text: "draft",
    },
    { id: "C", reaction: { to: "A", emoji: "👍" }, text: "" },
    { id: "D", reaction: { to: "A", emoji: "" }, text: "" },
  ]);
});

it("exposes only the deletion marker by exact id and never a private sign-in", () => {
  for (const deletion of [
    { Revoked: true },
    { DeletedForMe: true },
    { deleted_at: "2026-01-01" },
    { payload_purged_at: "2026-01-01" },
  ]) {
    const hidden = { ...row, ...deletion };
    expect(readMessages({ messages: [hidden] })).toEqual([]);
    expect(readExactMessage(hidden, chat, "A")).toEqual({
      id: "A",
      chatJid: chat,
      fromMe: false,
      timestamp: "",
      text: "",
      deleted: true,
    });
  }
  expect(readExactMessage({ ...row, DisplayText: "/approve 12345678" }, chat, "A")).toBeUndefined();
  expect(readExactMessage(row, chat, "B")).toBeUndefined();
  expect(readExactMessage(row, "123@lid", "A")).toBeUndefined();
});

it("omits expired mutes and distinguishes indefinite mutes", () => {
  const chats = readChats(
    [1, 2, 3, -1].map((muted_until) => ({ jid: chat, muted_until })),
    2000,
  );
  expect(chats.map((c) => c.mutedUntil)).toEqual([
    undefined,
    undefined,
    "1970-01-01T00:00:03.000Z",
    "forever",
  ]);
});
it("never suggests retrying an edit of another person's message", () => {
  expect(sendFailure("message was not sent by me", chat).code).toBe("invalid-input");
});
