/**
 * `wacli --json` output read into Scient's WhatsApp schemas, and wacli's failures into
 * {@link WhatsAppToolError} codes. See docs/internals/scient-whatsapp.md.
 */
import {
  type WhatsAppChat,
  type WhatsAppChatKind,
  type WhatsAppContact,
  type WhatsAppGroup,
  type WhatsAppMessage,
  WhatsAppToolError,
} from "@t3tools/contracts/scient/whatsapp";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { privateSignInMessage } from "./signInMessage.ts";

// wacli prints the envelope on stdout on success and on stderr on failure, after any warnings.
const Envelope = Schema.fromJsonString(
  Schema.Struct({
    success: Schema.Boolean,
    data: Schema.optional(Schema.Unknown),
    error: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
export type WacliEnvelope = typeof Envelope.Type;
const decodeEnvelope = Schema.decodeUnknownOption(Envelope);

/** The last JSON envelope in a command's output. */
export function readEnvelope(output: string): WacliEnvelope | undefined {
  const lines = output.split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? "";
    if (!line.startsWith("{")) continue;
    const envelope = decodeEnvelope(line);
    if (Option.isSome(envelope)) return envelope.value;
  }
  return undefined;
}

const Doctor = Schema.Struct({
  authenticated: Schema.Boolean,
  session_revoked: Schema.optional(Schema.Boolean),
  linked_jid: Schema.optional(Schema.NullOr(Schema.String)),
});
export type WacliDoctor = typeof Doctor.Type;
const decodeDoctor = Schema.decodeUnknownOption(Doctor);
export const readDoctor = (data: unknown): WacliDoctor | undefined =>
  Option.getOrUndefined(decodeDoctor(data));

/** `972501234567:12@s.whatsapp.net` → `+972501234567`. */
export function accountFromJid(jid: string | null | undefined): string | undefined {
  const digits = /^(\d+)[:@]/u.exec(jid ?? "")?.[1];
  return digits === undefined ? undefined : `+${digits}`;
}

const Rows = Schema.NullOr(Schema.Array(Schema.Unknown));
const decodeRows = Schema.decodeUnknownOption(Rows);
const MessagesData = Schema.Struct({ messages: Rows });
const decodeMessagesData = Schema.decodeUnknownOption(MessagesData);

function mapRows<A>(
  rows: ReadonlyArray<unknown> | null | undefined,
  map: (row: unknown) => A | undefined,
): Array<A> {
  const out: Array<A> = [];
  for (const row of rows ?? []) {
    const mapped = map(row);
    if (mapped !== undefined) out.push(mapped);
  }
  return out;
}

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));

const ChatRow = Schema.Struct({
  jid: Schema.String,
  kind: OptionalText,
  name: OptionalText,
  last_message_ts: OptionalText,
  archived: Schema.optional(Schema.Boolean),
  pinned: Schema.optional(Schema.Boolean),
  muted_until: Schema.optional(Schema.Finite),
  unread_count: Schema.optional(Schema.Finite),
});
const decodeChatRow = Schema.decodeUnknownOption(ChatRow);

function chatKind(kind: string | null | undefined, jid: string): WhatsAppChatKind {
  switch (kind) {
    case "dm":
    case "group":
    case "broadcast":
      return kind;
    case "newsletter":
      return "channel";
  }
  if (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid")) return "dm";
  if (jid.endsWith("@g.us")) return "group";
  if (jid.endsWith("@newsletter")) return "channel";
  return "unknown";
}

// Go's zero time (`0001-01-01T00:00:00Z`) means "never".
function isoTimestamp(value: string | null | undefined): string | undefined {
  const time = value ? Option.getOrUndefined(DateTime.make(value)) : undefined;
  return time === undefined || DateTime.toEpochMillis(time) <= 0
    ? undefined
    : DateTime.formatIso(time);
}

function isoTimestampFromSeconds(seconds: number) {
  return Option.getOrUndefined(Option.map(DateTime.make(seconds * 1000), DateTime.formatIso));
}

export function readChats(data: unknown, now: number): Array<WhatsAppChat> {
  return mapRows(Option.getOrUndefined(decodeRows(data)), (row) => {
    const chat = Option.getOrUndefined(decodeChatRow(row));
    if (chat === undefined || chat.jid.trim() === "") return undefined;
    const lastMessageAt = isoTimestamp(chat.last_message_ts);
    return {
      jid: chat.jid,
      name: chat.name ?? "",
      kind: chatKind(chat.kind, chat.jid),
      ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
      unreadCount: chat.unread_count ?? 0,
      archived: chat.archived ?? false,
      pinned: chat.pinned ?? false,
      ...(chat.muted_until === -1
        ? { mutedUntil: "forever" }
        : chat.muted_until && chat.muted_until * 1000 > now
          ? { mutedUntil: isoTimestampFromSeconds(chat.muted_until) }
          : {}),
    };
  });
}

const MessageRow = Schema.Struct({
  ChatJID: Schema.String,
  ChatName: OptionalText,
  MsgID: Schema.String,
  SenderJID: OptionalText,
  SenderName: OptionalText,
  FromMe: Schema.optional(Schema.Boolean),
  Timestamp: OptionalText,
  Text: OptionalText,
  DisplayText: OptionalText,
  MediaType: OptionalText,
  MediaCaption: OptionalText,
  Filename: OptionalText,
  quoted_msg_id: OptionalText,
  quoted_sender_jid: OptionalText,
  Edited: Schema.optional(Schema.Boolean),
  ReactionToID: OptionalText,
  ReactionEmoji: OptionalText,
  deleted_at: OptionalText,
  payload_purged_at: OptionalText,
  IsForwarded: Schema.optional(Schema.NullOr(Schema.Boolean)),
  ForwardingScore: Schema.optional(Schema.NullOr(Schema.Finite)),
  Revoked: Schema.optional(Schema.NullOr(Schema.Boolean)),
  DeletedForMe: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
const decodeMessageRow = Schema.decodeUnknownOption(MessageRow);
const decodeOwnerPage = Schema.decodeUnknownOption(
  Schema.Struct({
    messages: Schema.NullOr(Schema.Array(MessageRow)),
    page: Schema.Struct({ has_more: Schema.Literal(false) }),
  }),
);

const decodeMessagePage = Schema.decodeUnknownOption(
  Schema.Struct({ messages: Schema.NullOr(Schema.Array(MessageRow)) }),
);

/** The ids a `messages list` page names, in its order; never their content. */
export function readMessageIds(data: unknown) {
  const page = Option.getOrUndefined(decodeMessagePage(data));
  return page?.messages?.map((m) => ({ chat: m.ChatJID, id: m.MsgID }));
}

/** Only a complete owner page can rule out a changed row. Always recheck candidates by ID. */
export function readOwnerMessageKeys(data: unknown) {
  const page = Option.getOrUndefined(decodeOwnerPage(data));
  if (!page) return undefined;
  return new Set((page.messages ?? []).map((m) => m.ChatJID + "\n" + m.MsgID));
}

const nonEmpty = (value: string | null | undefined) =>
  value === null || value === undefined || value === "" ? undefined : value;

/**
 * `data.messages` of `messages list` and `messages search`, as the owner sees the chat:
 * deleted messages left out, forwards marked.
 */
export function readMessages(data: unknown): Array<WhatsAppMessage> {
  return readRows(data).filter((message) => !message.deleted);
}

/** Only an exact lookup can see a tombstone. Never return the stored payload. */
export function readExactMessage(data: unknown, chat: string, id: string) {
  const item = readRows({ messages: [data] })[0];
  return item?.chatJid === chat && item.id === id ? item : undefined;
}

function readRows(data: unknown) {
  const rows = Option.getOrUndefined(decodeMessagesData(data))?.messages;
  return mapRows(rows, (row) => {
    const message = Option.getOrUndefined(decodeMessageRow(row));
    if (message === undefined || message.MsgID.trim() === "" || message.ChatJID.trim() === "") {
      return undefined;
    }
    if (
      [message.Text, message.DisplayText, message.MediaCaption].some(
        (text) => text && privateSignInMessage(text),
      )
    )
      return undefined;
    const chatName = nonEmpty(message.ChatName);
    const senderJid = nonEmpty(message.SenderJID);
    const senderName = nonEmpty(message.SenderName);
    const mediaType = nonEmpty(message.MediaType);
    const deleted =
      message.Revoked || message.DeletedForMe || message.deleted_at || message.payload_purged_at;
    if (deleted) {
      const tombstone: WhatsAppMessage = {
        id: message.MsgID,
        chatJid: message.ChatJID,
        fromMe: message.FromMe ?? false,
        timestamp: isoTimestamp(message.Timestamp) ?? "",
        text: "",
        deleted: true,
      };
      return tombstone;
    }
    const shown: WhatsAppMessage = {
      id: message.MsgID,
      chatJid: message.ChatJID,
      ...(chatName === undefined ? {} : { chatName }),
      ...(senderJid === undefined ? {} : { senderJid }),
      ...(senderName === undefined ? {} : { senderName }),
      fromMe: message.FromMe ?? false,
      timestamp: isoTimestamp(message.Timestamp) ?? "",
      ...(message.quoted_msg_id ? { replyTo: message.quoted_msg_id } : {}),
      ...(message.quoted_sender_jid ? { replyToSender: message.quoted_sender_jid } : {}),
      ...(message.IsForwarded || (message.ForwardingScore ?? 0) > 0 ? { forwarded: true } : {}),
      ...(message.Edited ? { edited: true } : {}),
      ...(message.Filename ? { filename: message.Filename } : {}),
      ...(message.ReactionToID
        ? { reaction: { to: message.ReactionToID, emoji: message.ReactionEmoji ?? "" } }
        : {}),
      // Reaction display text can embed a stale preview of the original.
      text: message.ReactionToID
        ? ""
        : (nonEmpty(message.Text) ??
          nonEmpty(message.DisplayText) ??
          nonEmpty(message.MediaCaption) ??
          ""),
      ...(mediaType === undefined ? {} : { mediaType }),
    };
    return shown;
  });
}

const ContactRow = Schema.Struct({
  jid: Schema.String,
  phone: OptionalText,
  name: OptionalText,
  alias: OptionalText,
  system_name: OptionalText,
});
const decodeContactRow = Schema.decodeUnknownOption(ContactRow);

export function readContacts(data: unknown): Array<WhatsAppContact> {
  return mapRows(Option.getOrUndefined(decodeRows(data)), (row) => {
    const contact = Option.getOrUndefined(decodeContactRow(row));
    if (contact === undefined || contact.jid.trim() === "") return undefined;
    const phone = nonEmpty(contact.phone);
    return {
      jid: contact.jid,
      name:
        nonEmpty(contact.alias) ?? nonEmpty(contact.system_name) ?? nonEmpty(contact.name) ?? "",
      ...(phone === undefined ? {} : { phone }),
    };
  });
}

// ── Talk: what the talk transport reads (see talkTransport.ts) ─────────────

/** Go's time text in epoch milliseconds; Go's zero time (`0001-01-01T00:00:00Z`) is undefined. */
function epochMillis(value: string | null | undefined): number | undefined {
  const time = value ? Option.getOrUndefined(DateTime.make(value)) : undefined;
  if (time === undefined) return undefined;
  const millis = DateTime.toEpochMillis(time);
  return millis > 0 ? millis : undefined;
}

const ChangesPage = Schema.Struct({
  store_id: Schema.String,
  changes: Rows,
  has_more: Schema.Boolean,
  next_checkpoint: Schema.String,
});
const decodeChangesPage = Schema.decodeUnknownOption(ChangesPage);
const ChangeRow = Schema.Struct({
  operation: Schema.String,
  chat_jid: Schema.String,
  msg_id: Schema.String,
  message_time: OptionalText,
});
const decodeChangeRow = Schema.decodeUnknownOption(ChangeRow);

export interface WacliChangesPage {
  readonly storeId: string;
  readonly checkpoint: string;
  readonly hasMore: boolean;
  readonly skippedRows?: boolean;
  readonly changes: ReadonlyArray<{
    readonly at?: number | undefined;
    readonly operation: string;
    readonly chat: string;
    readonly id: string;
  }>;
}

/** `data` of `messages changes` (content-free): undefined when it isn't one. */
export function readChangesPage(data: unknown): WacliChangesPage | undefined {
  const page = Option.getOrUndefined(decodeChangesPage(data));
  if (page === undefined || page.store_id === "" || page.next_checkpoint === "") return undefined;
  const changes = mapRows(page.changes, (row) => {
    const change = Option.getOrUndefined(decodeChangeRow(row));
    if (!change || (change.operation === "upsert" && (!change.chat_jid || !change.msg_id)))
      return undefined;
    return {
      operation: change.operation,
      chat: change.chat_jid,
      id: change.msg_id,
      at: epochMillis(change.message_time),
    };
  });
  return {
    storeId: page.store_id,
    checkpoint: page.next_checkpoint,
    hasMore: page.has_more,
    changes,
    ...(changes.length !== (page.changes?.length ?? 0) ? { skippedRows: true } : {}),
  };
}

const OptionalFlag = Schema.optional(Schema.NullOr(Schema.Boolean));
const ShownMessage = Schema.Struct({
  ChatJID: Schema.String,
  MsgID: Schema.String,
  SenderJID: OptionalText,
  FromMe: OptionalFlag,
  Timestamp: OptionalText,
  Text: OptionalText,
  quoted_msg_id: OptionalText,
  quoted_sender_jid: OptionalText,
  mentioned_jids: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  Buttons: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  IsForwarded: OptionalFlag,
  ForwardingScore: Schema.optional(Schema.NullOr(Schema.Finite)),
  ReactionToID: OptionalText,
  ReactionEmoji: OptionalText,
  MediaType: OptionalText,
  MediaCaption: OptionalText,
  Filename: OptionalText,
  MimeType: OptionalText,
  Edited: OptionalFlag,
  Revoked: OptionalFlag,
  DeletedForMe: OptionalFlag,
  deleted_at: OptionalText,
  payload_purged_at: OptionalText,
});
const decodeShownMessage = Schema.decodeUnknownOption(ShownMessage);

/** One stored message as `messages show` prints it, with what decides whether talk may use it. */
export interface WacliShownMessage {
  readonly chat: string;
  readonly id: string;
  readonly senderJid: string;
  readonly fromMe: boolean;
  /** Epoch milliseconds; undefined when wacli stored no time. */
  readonly at: number | undefined;
  readonly text: string;
  readonly caption: string;
  readonly quotedId: string | undefined;
  readonly quotedSender: string | undefined;
  readonly mentions: ReadonlyArray<string>;
  readonly mediaType: string | undefined;
  readonly filename: string | undefined;
  readonly mimeType: string | undefined;
  readonly hasButtons: boolean;
  readonly forwarded: boolean;
  readonly reaction: boolean;
  readonly edited: boolean;
  /** Revoked, deleted for me, tombstoned or purged. */
  readonly deleted: boolean;
}

export function readShownMessage(data: unknown): WacliShownMessage | undefined {
  const row = Option.getOrUndefined(decodeShownMessage(data));
  if (row === undefined) return undefined;
  return {
    chat: row.ChatJID,
    id: row.MsgID,
    senderJid: row.SenderJID ?? "",
    fromMe: row.FromMe === true,
    at: epochMillis(row.Timestamp),
    text: row.Text ?? "",
    caption: row.MediaCaption ?? "",
    quotedId: nonEmpty(row.quoted_msg_id),
    quotedSender: nonEmpty(row.quoted_sender_jid),
    mentions: row.mentioned_jids ?? [],
    mediaType: nonEmpty(row.MediaType),
    filename: nonEmpty(row.Filename),
    mimeType: nonEmpty(row.MimeType),
    hasButtons: (row.Buttons?.length ?? 0) > 0,
    forwarded: row.IsForwarded === true || (row.ForwardingScore ?? 0) > 0,
    reaction: nonEmpty(row.ReactionToID) !== undefined || nonEmpty(row.ReactionEmoji) !== undefined,
    edited: row.Edited === true,
    deleted:
      row.Revoked === true ||
      row.DeletedForMe === true ||
      nonEmpty(row.deleted_at) !== undefined ||
      nonEmpty(row.payload_purged_at) !== undefined,
  };
}

// `groups list` prints wacli's store rows with Go's own field names.
const GroupRow = Schema.Struct({
  JID: Schema.String,
  Name: OptionalText,
  IsParent: OptionalFlag,
  LinkedParentJID: OptionalText,
  LeftAt: OptionalText,
});
const decodeGroupRow = Schema.decodeUnknownOption(GroupRow);

export interface WacliGroup {
  readonly jid: string;
  readonly name: string;
  /** A community, or a group inside one. */
  readonly community: boolean;
  readonly left: boolean;
}

export function readGroups(data: unknown): Array<WacliGroup> {
  return mapRows(Option.getOrUndefined(decodeRows(data)), (row) => {
    const group = Option.getOrUndefined(decodeGroupRow(row));
    if (group === undefined || group.JID.trim() === "") return undefined;
    return {
      jid: group.JID,
      name: group.Name ?? "",
      community: group.IsParent === true || nonEmpty(group.LinkedParentJID) !== undefined,
      left: epochMillis(group.LeftAt) !== undefined,
    };
  });
}

const ParticipantRow = Schema.Struct({
  group_jid: Schema.String,
  user_jid: Schema.String,
  role: OptionalText,
  updated_at: OptionalText,
});
const decodeParticipantRow = Schema.decodeUnknownOption(ParticipantRow);

export interface WacliGroupParticipant {
  readonly jid: string;
  readonly role: WhatsAppGroup["members"][number]["role"];
  /** When wacli last wrote the group's member list from a live answer, in epoch milliseconds. */
  readonly updatedAt: number | undefined;
}

/** `groups participants list`: the member list wacli last saved, never a live answer. */
export function readGroupParticipants(
  data: unknown,
  chat: string,
): Array<WacliGroupParticipant> | undefined {
  const rows = Option.getOrUndefined(decodeRows(data));
  if (rows === undefined) return undefined;
  const out: Array<WacliGroupParticipant> = [];
  for (const row of rows ?? []) {
    const participant = Option.getOrUndefined(decodeParticipantRow(row));
    // One row it can't read makes the whole list unreadable: membership is all or nothing.
    if (participant === undefined || participant.group_jid !== chat) return undefined;
    out.push({
      jid: participant.user_jid,
      role:
        participant.role === "superadmin"
          ? "creator"
          : participant.role === "admin"
            ? "admin"
            : "member",
      updatedAt: epochMillis(participant.updated_at),
    });
  }
  return out;
}

// The running sync's `group_info` reply carries whatsmeow's own group, with Go's field names.
const LiveGroup = Schema.Struct({
  ok: Schema.Literal(true),
  group: Schema.Struct({
    JID: Schema.String,
    Name: OptionalText,
    Topic: OptionalText,
    IsAnnounce: OptionalFlag,
    Participants: Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          JID: Schema.String,
          PhoneNumber: OptionalText,
          IsAdmin: OptionalFlag,
          IsSuperAdmin: OptionalFlag,
          DisplayName: OptionalText,
        }),
      ),
    ),
  }),
});
const decodeLiveGroup = Schema.decodeUnknownOption(LiveGroup);

/** A group as WhatsApp describes it now, its members still without the owner's names for them. */
export function readLiveGroup(reply: unknown, chat: string) {
  const group = Option.getOrUndefined(decodeLiveGroup(reply))?.group;
  if (group === undefined || group.JID !== chat) return undefined;
  return {
    name: group.Name ?? "",
    description: nonEmpty(group.Topic),
    adminsOnly: group.IsAnnounce === true,
    members: (group.Participants ?? []).map((member) => ({
      // The phone address when WhatsApp gives one: the same person as in every other chat.
      jid: nonEmpty(member.PhoneNumber) ?? member.JID,
      role: member.IsSuperAdmin
        ? ("creator" as const)
        : member.IsAdmin
          ? ("admin" as const)
          : ("member" as const),
      name: nonEmpty(member.DisplayName),
    })),
  };
}

const ResolvedContacts = Schema.Array(
  Schema.Struct({
    input: Schema.String,
    jid: OptionalText,
    phone: OptionalText,
    lid: OptionalText,
    name: OptionalText,
  }),
);
const decodeResolvedContacts = Schema.decodeUnknownOption(ResolvedContacts);

/** `contacts resolve`: each address given, with the phone address, number and name known for it. */
export function readResolvedContacts(data: unknown) {
  return new Map(
    (Option.getOrUndefined(decodeResolvedContacts(data)) ?? []).map((row) => [
      row.input,
      {
        jid: nonEmpty(row.jid),
        phone: nonEmpty(row.phone),
        lid: nonEmpty(row.lid),
        name: nonEmpty(row.name),
      },
    ]),
  );
}

const MediaDownload = Schema.Struct({
  chat: Schema.String,
  id: Schema.String,
  path: Schema.String,
  mime_type: OptionalText,
});
const decodeMediaDownload = Schema.decodeUnknownOption(MediaDownload);

/** `media download`: the exact message's file, already checked against its hash by wacli. */
export const readMediaDownload = (data: unknown) =>
  Option.getOrUndefined(decodeMediaDownload(data));

const ShownChat = Schema.Struct({ jid: Schema.String, kind: OptionalText, name: OptionalText });
const decodeShownChat = Schema.decodeUnknownOption(ShownChat);

/** `chats show`: one stored chat. Its name is empty when wacli knows only the JID. */
export function readShownChat(data: unknown): { readonly name: string } | undefined {
  const chat = Option.getOrUndefined(decodeShownChat(data));
  if (chat === undefined || chat.jid === "") return undefined;
  const name = (chat.name ?? "").trim();
  return { name: name === chat.jid || name.includes("@") ? "" : name };
}

/** The running sync's reply to a delegated send. */
const DelegateReply = Schema.Struct({
  ok: Schema.Boolean,
  error: OptionalText,
  id: OptionalText,
  to: OptionalText,
  chat: OptionalText,
  action: OptionalText,
  target: OptionalText,
  sent: Schema.optional(Schema.Boolean),
  deleted_for_me: Schema.optional(Schema.Boolean),
  group: Schema.optional(Schema.NullOr(Schema.Struct({ JID: Schema.String }))),
});
const decodeDelegateReply = Schema.decodeUnknownOption(DelegateReply);
export const readDelegateReply = (reply: unknown) =>
  Option.getOrUndefined(decodeDelegateReply(reply));

const JID = /^\d+(?::\d+)?@(?:s\.whatsapp\.net|lid)$|^[\d-]+@g\.us$/u;
const PHONE = /^\+?[\d\s().-]+$/u;

/**
 * What `whatsapp_send` may address: one person or group, as a JID or a phone number. Status
 * (`status@broadcast`), broadcast lists and channels are refused: an ordinary text sent there
 * reaches an audience, not a chat. A phone number becomes its user JID, so wacli never resolves
 * the digits by name (a group named with them would match).
 */
export function recipientFor(to: string): string | undefined {
  const value = to.trim();
  if (JID.test(value)) return value;
  if (!PHONE.test(value)) return undefined;
  const digits = value.replace(/\D/gu, "");
  return digits.length >= 7 && digits.length <= 15 ? `${digits}@s.whatsapp.net` : undefined;
}

const NOT_FOUND = /no local exact name match|no contacts, groups, or chats match|not found/iu;
const AMBIGUOUS = /ambiguous|matches \d+ recipients|multiple/iu;

/** A failed read, from wacli's error text. */
export function readFailure(error: string): WhatsAppToolError {
  if (AMBIGUOUS.test(error)) {
    return new WhatsAppToolError({
      code: "recipient-ambiguous",
      message: "More than one chat or contact matches that name. Use a phone number or JID.",
    });
  }
  if (NOT_FOUND.test(error)) {
    return new WhatsAppToolError({
      code: "recipient-not-found",
      message: "No chat or contact matches that name. Use a phone number or JID.",
    });
  }
  return new WhatsAppToolError({ code: "failed", message: "WhatsApp couldn't read the chats." });
}

export const sendUncertainError = () =>
  new WhatsAppToolError({
    code: "send-uncertain",
    message:
      "WhatsApp didn't confirm the message. It may still have been sent: check the chat before sending it again.",
  });

/** A failed send, from wacli's error text. */
export function sendFailure(error: string, to: string, retryUnsent = false): WhatsAppToolError {
  // A lost confirmation can include a nested "not connected" error.
  if (
    /may still have gone through|uncertain|store edited message text|outcome unknown/iu.test(error)
  )
    return sendUncertainError();
  if (/not deleted|nothing was deleted/iu.test(error))
    return new WhatsAppToolError({
      code: "failed",
      message: "WhatsApp didn't delete the message. Try again.",
    });
  // wacli says exactly what a sticker file must be.
  const sticker = /stickers? must be [^:]+/iu.exec(error)?.[0];
  if (sticker !== undefined)
    return new WhatsAppToolError({ code: "invalid-input", message: `WhatsApp ${sticker}.` });
  if (/not sent by me/iu.test(error))
    return new WhatsAppToolError({
      code: "invalid-input",
      message: "Only edit your own messages.",
    });
  if (/edit window/iu.test(error))
    return new WhatsAppToolError({
      code: "invalid-input",
      message: "WhatsApp's edit window has expired.",
    });
  if (/\b463\b/u.test(error)) {
    return new WhatsAppToolError({
      code: "first-message-from-phone",
      message: `WhatsApp only lets this account message ${to} after you send them a first message from your phone.`,
    });
  }
  // wacli refuses a request it never dispatched in so many words.
  if (/was not sent/iu.test(error)) {
    return new WhatsAppToolError({
      code: retryUnsent ? "not-connected" : "failed",
      message: "WhatsApp didn't send the message. Try again.",
    });
  }
  // After dispatch: the message may be with WhatsApp although no answer came back.
  if (
    /deadline exceeded|timed out|timeout|EOF|broken pipe|connection reset|disconnected/iu.test(
      error,
    )
  ) {
    return sendUncertainError();
  }
  // Before dispatch: another process holds the store, or nothing is connected.
  if (/store is locked|store lock|not connected|not authenticated/iu.test(error)) {
    return new WhatsAppToolError({
      code: "not-connected",
      message: "WhatsApp isn't connected right now. Try again in a minute.",
    });
  }
  if (AMBIGUOUS.test(error) || NOT_FOUND.test(error)) return readFailure(error);
  return new WhatsAppToolError({ code: "failed", message: "WhatsApp couldn't send the message." });
}
