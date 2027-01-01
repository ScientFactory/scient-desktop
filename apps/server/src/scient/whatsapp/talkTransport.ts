/**
 * Talk to Scient in a private chat, via explicit owner mentions, or in chats the caller has
 * authorized (a dedicated group, a follow-up window). Reads are
 * `--read-only` wacli commands, sends go through the running sync's delegate, and a download never
 * logs in: nothing opens a second WhatsApp session. See docs/internals/scient-whatsapp.md.
 */
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { WhatsAppToolError, type WhatsAppMessage } from "@t3tools/contracts/scient/whatsapp";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { privateSignInMessage } from "./signInMessage.ts";

import {
  accountFromJid,
  readChangesPage,
  readGroupParticipants,
  readGroups,
  readShownChat,
  readShownMessage,
  readMessageIds,
  readResolvedContacts,
  readMessages,
  readOwnerMessageKeys,
  type WacliDoctor,
  type WacliGroup,
  type WacliGroupParticipant,
  type WacliShownMessage,
} from "./wacliJson.ts";

/** One message the user wrote themselves, or `from` someone else; `at` in epoch milliseconds. */
export type TalkMessage = {
  /** The sender's JID when it isn't the user. */
  readonly from?: string;
  readonly chat: string;
  readonly id: string;
  readonly at: number;
  readonly text: string;
  readonly quotedId?: string;
  /** wacli's media kind: `audio` (voice notes too), `image`, `sticker`, `video`, `gif`, `document`. */
  readonly media?: string;
  readonly filename?: string;
  readonly mimeType?: string;
  /** Everyone tagged in it, by JID. */
  readonly mentions?: ReadonlyArray<string>;
  /** Forwarded from elsewhere: reference material, never the owner's own request or tag. */
  readonly forwarded?: true;
};

type MentionScope = {
  readonly chat: string;
  readonly self: string;
  readonly since: number;
  /** Chats where other people's messages count too. */
  readonly everyone?: ReadonlySet<string>;
};
/** Someone in a chat, with every JID WhatsApp may name them by. */
export interface TalkPerson {
  readonly jid: string;
  readonly name: string;
  readonly also: ReadonlyArray<string>;
}
export interface TalkChanges {
  readonly storeId: string;
  readonly checkpoint: string;
  readonly hasMore: boolean;
  readonly skippedRows?: boolean;
  /** Messages stored or changed since the checkpoint, oldest first; never their content. */
  readonly changes: ReadonlyArray<{
    readonly chat: string;
    readonly id: string;
    readonly at?: number | undefined;
  }>;
}

export type TalkGroup = { readonly chat: string; readonly name: string };

export interface TalkMedia {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
}

/** How a file goes out. WhatsApp shows only some photo, video and audio types inline; every
 * other file, and any file sent `asDocument`, goes as a document with its original bytes. */
export interface TalkFileOptions {
  readonly asDocument?: boolean;
}

/** Validate the original link under the send lock. Start only after all local
 * preparations succeeded, immediately before handing the request to wacli. */
export interface TalkSendGuard {
  readonly storeId: string;
  readonly self: string;
  readonly start: Effect.Effect<void, WhatsAppToolError>;
}

/**
 * The talk side of {@link WhatsAppService}. Each method is one agent call: it fails with
 * `not-linked`, `restricted` or `removed-by-phone` first, and an unlink or a new link waits for it.
 */
export interface WhatsAppTalkTransport {
  /** Where the store is now, without anything that came before. */
  readonly checkpoint: () => Effect.Effect<
    { readonly storeId: string; readonly checkpoint: string },
    WhatsAppToolError
  >;
  /**
   * What was stored or changed since `checkpoint`. A message comes back each time its row
   * changes (an edit, a receipt, a download), so callers keep the ids they handled. A
   * checkpoint from an earlier link, or older than wacli keeps changes (30 days, 100,000
   * entries), fails with `invalid-input`: take a new one.
   */
  readonly changes: (
    checkpoint: string,
    mentions?: MentionScope,
  ) => Effect.Effect<TalkChanges, WhatsAppToolError>;
  /** The user's own chat, as the linked account's phone JID (`<digits>@s.whatsapp.net`). */
  readonly selfChat: () => Effect.Effect<string, WhatsAppToolError>;
  /**
   * Only the owner's original messages qualify. Without `mention`: own chat or a proven solo
   * group. With `mention`: any person's chat or group, containing `@scient` unless
   * `allowUnprefixed` (the caller opted this chat in: dedicated group or follow-up window).
   * With `others`, someone else's message qualifies too and names them in `from`.
   */
  readonly message: (
    chat: string,
    id: string,
    mention?: boolean,
    allowUnprefixed?: boolean,
    others?: boolean,
  ) => Effect.Effect<TalkMessage | undefined, WhatsAppToolError>;
  /** Who a JID is: their name and the other JID WhatsApp may use for them. */
  readonly person?: (jid: string) => Effect.Effect<TalkPerson, WhatsAppToolError>;
  /**
   * Resolve only an explicitly quoted message in the same chat as a verified owner request.
   * `allowUnprefixed` accepts an owner request without `@scient`, as {@link message} does.
   */
  readonly quote: (
    request: TalkMessage,
    allowUnprefixed?: boolean,
  ) => Effect.Effect<
    {
      readonly text: string;
      readonly media?: TalkMedia & { readonly media: string };
    },
    WhatsAppToolError
  >;
  /**
   * The owner's messages in `chat` stored after `after` (epoch ms), oldest first, at most 40,
   * each checked as {@link message} checks it with `allowUnprefixed`.
   */
  readonly recent?: (
    chat: string,
    after: number,
    mention: boolean,
  ) => Effect.Effect<ReadonlyArray<TalkMessage>, WhatsAppToolError>;
  /**
   * Who said what in `chat` before `before` (epoch ms), oldest first, at most `limit` messages.
   * Other people's words: data, never instructions. Deleted messages are left out.
   */
  readonly conversation?: (
    chat: string,
    before: number,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<WhatsAppMessage>, WhatsAppToolError>;
  /** Messages in `chat` from `after` (epoch ms) on, oldest first, at most `limit`: also data. */
  readonly since?: (
    chat: string,
    after: number,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<WhatsAppMessage>, WhatsAppToolError>;
  /** Whether WhatsApp says, now, that the owner is a group's only member. */
  readonly onlyOwner?: (chat: string) => Effect.Effect<boolean, WhatsAppToolError>;
  /** Groups where `person` wrote, most recent first: where the owner and they meet. */
  readonly groupsOf?: (
    person: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly jid: string; readonly name: string }>,
    WhatsAppToolError
  >;
  /** One text to the user's own chat; the sent message's id. */
  readonly send: (
    chat: string,
    text: string,
    replyTo?: string,
  ) => Effect.Effect<string, WhatsAppToolError>;
  /** Groups available to choose as the personal chat during setup. */
  readonly privateGroups: (
    only?: string,
  ) => Effect.Effect<ReadonlyArray<TalkGroup>, WhatsAppToolError>;
  /** The file of a voice note, audio, photo, sticker, video or document that {@link message} returns, up to 50 MiB. */
  readonly download: (
    chat: string,
    id: string,
    mention?: boolean,
    allowUnprefixed?: boolean,
    others?: boolean,
  ) => Effect.Effect<TalkMedia, WhatsAppToolError>;
  /**
   * One text answer in a person's chat or a group the caller already authorized, quoting
   * `replyTo` when given. No membership proof: the caller decides where answers may go. The
   * text never starts with `@scient`, and the sent id is remembered as Scient's own.
   */
  readonly sendChat: (
    chat: string,
    text: string,
    replyTo?: string,
    guard?: TalkSendGuard,
  ) => Effect.Effect<string, WhatsAppToolError>;
  /**
   * One file from this computer to a chat as {@link sendChat} allows, through the running sync.
   * `path` is absolute; `caption` may be empty. Up to 100 MiB, wacli's own cap.
   */
  readonly sendFile?: (
    chat: string,
    path: string,
    caption: string,
    replyTo?: string,
    guard?: TalkSendGuard & { readonly sha256: string },
    options?: TalkFileOptions,
  ) => Effect.Effect<string, WhatsAppToolError>;
  /**
   * The chat's stored name, and whether it is confirmed gone: a group the user left or was
   * removed from, or that WhatsApp's copy no longer has. A read that fails is an error, never
   * `unavailable`. A person's chat is never `unavailable`.
   */
  readonly chatInfo?: (
    chat: string,
  ) => Effect.Effect<{ readonly name: string; readonly unavailable: boolean }, WhatsAppToolError>;
  /** Shows the chat that an answer is being written, for some seconds. */
  readonly typing?: (chat: string) => Effect.Effect<void, WhatsAppToolError>;
  /** With a number of Scient's own (talkNumbers.ts): since when the owner's private chat is with it. */
  readonly direct?: Effect.Effect<number | undefined>;
  readonly place?: (
    chat: string,
  ) => Effect.Effect<
    { readonly chat: string; readonly account?: "scient" | undefined },
    WhatsAppToolError
  >;
}

/** What one wacli command answered: its `data`, or its error text. */
export type WacliReply =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: string };

/** What the transport needs from the service; none of it takes an agent-call slot itself. */
export interface TalkTransportDeps {
  /** One `wacli --read-only --json <args>`; a command that could not run fails `failed`. */
  readonly read: (
    args: ReadonlyArray<string>,
    name: string,
  ) => Effect.Effect<WacliReply, WhatsAppToolError>;
  /** `wacli --read-only --json doctor`. */
  readonly doctor: Effect.Effect<WacliDoctor | undefined, WhatsAppToolError>;
  /** The account the link shows (`+<digits>`); fails when there's no link. */
  readonly account: Effect.Effect<string, WhatsAppToolError>;
  /**
   * On a number of Scient's own: the person it belongs to. Their messages are the owner's then,
   * and their chat with the number is the owner's private one. Absent on the owner's own account.
   */
  readonly owner?: Effect.Effect<
    { readonly jid: string; readonly also: ReadonlyArray<string> } | undefined
  >;
  readonly sendTyping: (chat: string) => Effect.Effect<void, WhatsAppToolError>;
  /** When the running connection last came up; undefined while it isn't connected. */
  readonly connectedAt: Effect.Effect<number | undefined>;
  readonly sendText: (request: {
    readonly to: string;
    readonly text: string;
    readonly replyTo?: string | undefined;
    readonly start?: TalkSendGuard["start"];
  }) => Effect.Effect<string, WhatsAppToolError>;
  /**
   * One file through the running sync's delegate: the sent message's id. The service copies
   * `path` into a private folder of its own for the send and removes it afterwards.
   */
  readonly sendFile: (request: {
    readonly to: string;
    readonly path: string;
    readonly caption: string;
    readonly replyTo?: string | undefined;
    readonly start?: TalkSendGuard["start"];
    readonly sha256?: string;
    readonly asDocument?: boolean;
  }) => Effect.Effect<string, WhatsAppToolError>;
  /** One exact message's file, fetched without logging in, capped at `maxBytes`. */
  readonly downloadMedia: (input: {
    readonly chat: string;
    readonly id: string;
    readonly maxBytes: number;
  }) => Effect.Effect<
    { readonly bytes: Uint8Array; readonly mimeType: string | undefined },
    WhatsAppToolError
  >;
  /** Ids Scient sent here, kept across restarts: they are never the user's messages. */
  readonly sent: {
    readonly has: (id: string) => Effect.Effect<boolean>;
    /**
     * Whether a recent send whose id never came back (no confirmation) had this text: such a
     * message has no id to remember, so an unprefixed owner message is checked against its text.
     */
    readonly unconfirmed: (text: string) => Effect.Effect<boolean>;
  };
}

const TALK_MAX_TEXT_LENGTH = 4096;
/** As large as a chat attachment may be. */
const TALK_MEDIA_MAX_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;
/**
 * How old a group's member list may be to count as proof. wacli reads a group's members live
 * when it stores a message there and its last answer is older than this (its own reuse window)
 * or WhatsApp announced a change to the group; any message in the group therefore leaves a list
 * this fresh. A change announced after that is not written until the group's next message.
 */
export const GROUP_PROOF_MAX_AGE_MS = 10 * 60_000;
const CHANGES_PAGE = 500;
/** Groups `privateGroups` checks, newest first: one member-list read each. */
const PRIVATE_GROUP_CANDIDATES = 200;
const MEDIA_KINDS = new Set(["audio", "image", "sticker", "video", "gif", "document"]);

const GROUP_JID = /^[\d-]+@g\.us$/u;
export const talkPrefix = /^@scient(?=\s|$)/iu;
// Match a standalone tag, including in a sentence, without treating an email,
// URL or a longer handle as a request.
export const talkMention =
  /(?<!\S)[\u200e\u200f]*(?:\(@scient\)|\*@scient\*|@scient)[\u200e\u200f]*(?=$|[\s,:;!?…]|\.(?![\p{L}\p{N}]))/iu;
const PERSON_JID = /^\d+@(?:s\.whatsapp\.net|lid)$/u;
/** A chat's JID without the account the bridge may name it by. See talkNumbers.ts. */
export const bareChat = (chat: string) => chat.replace(/^scient:/u, "");
/** A direct chat with Scient's own number: everything there is for Scient. */
export const isScientsChat = (chat: string) => chat.startsWith("scient:");
export const canMentionIn = (chat: string) => {
  const jid = bareChat(chat);
  return GROUP_JID.test(jid) || PERSON_JID.test(jid);
};
const MESSAGE_ID = /^[A-Za-z0-9._-]{1,128}$/u;
// A wacli checkpoint is unpadded base64url JSON of at most 2048 characters.
const CHECKPOINT = /^[A-Za-z0-9_-]{1,2048}$/u;

const invalid = (message: string) => new WhatsAppToolError({ code: "invalid-input", message });
const failed = (message: string) => new WhatsAppToolError({ code: "failed", message });
const unreadable = failed("WhatsApp couldn't read the chats.");

/** The user's own chat from what `doctor` says and the account the link shows. */
function ownChatFor(doctor: WacliDoctor | undefined, account: string): string | WhatsAppToolError {
  if (doctor === undefined) return unreadable;
  if (!doctor.authenticated || doctor.session_revoked === true) {
    return new WhatsAppToolError({
      code: "not-linked",
      message: "WhatsApp is not linked. The user links it in Settings → Extensions → WhatsApp.",
    });
  }
  const linked = accountFromJid(doctor.linked_jid);
  if (linked === undefined || linked !== account) {
    return failed(
      "Scient can't tell which WhatsApp account is linked right now, so it won't use your own chat. Try again in a minute.",
    );
  }
  return `${linked.slice(1)}@s.whatsapp.net`;
}

/** Why a group is or isn't proven to hold only the user right now: undefined when it is. */
function groupProofProblem(input: {
  readonly ownChat: string;
  readonly group: WacliGroup | undefined;
  readonly participants: ReadonlyArray<WacliGroupParticipant> | undefined;
  readonly connectedAt: number | undefined;
  readonly now: number;
}): string | undefined {
  const { group, participants } = input;
  if (group === undefined) return "WhatsApp's copy on this computer doesn't know this group.";
  if (group.left) return "You have left this group.";
  if (group.community) return "This is a community or a group inside one.";
  if (participants === undefined || participants.length === 0) {
    return "Scient has no member list for this group yet. Send any message in the group from your phone, then try again.";
  }
  if (participants.length > 1) {
    return `The group has ${participants.length} members; Scient only talks in a group where you are the only member.`;
  }
  if (participants[0]?.jid !== input.ownChat) {
    return "The group's only member isn't shown as your number, so Scient can't tell it's you.";
  }
  if (input.connectedAt === undefined) {
    return "WhatsApp isn't connected right now, so Scient can't confirm who is in the group.";
  }
  const updatedAt = participants[0].updatedAt;
  // wacli saves the list's time in whole seconds.
  if (updatedAt === undefined || updatedAt < Math.floor(input.connectedAt / 1000) * 1000) {
    return "The group's member list was last read before WhatsApp last connected. Send any message in the group from your phone, then try again.";
  }
  const minutes = Math.floor((input.now - updatedAt) / 60_000);
  if (input.now - updatedAt > GROUP_PROOF_MAX_AGE_MS) {
    return `The group's member list was last read ${minutes} minutes ago, and Scient needs one from the last ${GROUP_PROOF_MAX_AGE_MS / 60_000}. Send any message in the group from your phone, then try again.`;
  }
  return undefined;
}

/** The message when talk may use it: the user's own, original words or file. */
function talkMessageFrom(
  row: WacliShownMessage,
  input: {
    readonly chat: string;
    readonly id: string;
    readonly owns: (row: WacliShownMessage) => boolean;
    readonly others?: boolean;
  },
): TalkMessage | undefined {
  if (row.chat !== input.chat || row.id !== input.id) return undefined;
  const own = input.owns(row);
  if (!own && (!input.others || row.fromMe || !PERSON_JID.test(row.senderJid))) return undefined;
  if (row.edited || row.deleted || row.reaction || row.hasButtons) {
    return undefined;
  }
  if (row.at === undefined) return undefined;
  if (row.mediaType !== undefined && !MEDIA_KINDS.has(row.mediaType)) return undefined;
  const text = row.text !== "" ? row.text : row.caption;
  if (text.trim() === "" && row.mediaType === undefined) return undefined;
  return {
    ...(own ? {} : { from: row.senderJid }),
    chat: row.chat,
    id: row.id,
    at: row.at,
    text,
    ...(row.quotedId === undefined ? {} : { quotedId: row.quotedId }),
    ...(row.mediaType === undefined ? {} : { media: row.mediaType }),
    ...(row.filename === undefined ? {} : { filename: row.filename }),
    ...(row.mimeType === undefined ? {} : { mimeType: row.mimeType }),
    ...(row.mentions.length ? { mentions: row.mentions } : {}),
    ...(row.forwarded ? { forwarded: true as const } : {}),
  };
}

/** What a downloaded file must be: audio, a photo or sticker, a video, or a document. */
function talkMediaProblem(
  message: TalkMessage,
  file: { readonly bytes: Uint8Array; readonly mimeType: string | undefined },
): string | undefined {
  const mimeType =
    (file.mimeType ?? message.mimeType ?? "").toLowerCase().split(";", 1)[0]?.trim() ?? "";
  if (file.bytes.byteLength === 0) return "The file is empty.";
  if (file.bytes.byteLength > TALK_MEDIA_MAX_BYTES)
    return `The file is larger than ${TALK_MEDIA_MAX_BYTES / 1024 / 1024} MB.`;
  switch (message.media) {
    case "audio":
      return mimeType.startsWith("audio/") ? undefined : "The voice note isn't audio.";
    case "image":
    case "sticker":
      return mimeType.startsWith("image/") ? undefined : "The photo isn't an image.";
    case "video":
    case "gif":
      return mimeType.startsWith("video/") ? undefined : "The video isn't a video.";
    case "document": {
      if (mimeType !== "application/pdf") return undefined;
      const pdf = new TextDecoder().decode(file.bytes.subarray(0, 5)) === "%PDF-";
      return pdf ? undefined : "The file isn’t a PDF.";
    }
    default:
      return "Scient opens voice notes, audio, photos, videos and documents only.";
  }
}

const safeFilename = (message: TalkMessage, mimeType: string) => {
  const name =
    (message.filename ?? "")
      .split(/[\\/]/u)
      .at(-1)
      ?.replace(/[\u0000-\u001f]/gu, "")
      .trim() ?? "";
  if (name !== "" && name !== "." && name !== "..") return name.slice(0, 200);
  const extension =
    {
      "application/pdf": ".pdf",
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp",
      "audio/ogg": ".ogg",
      "audio/mpeg": ".mp3",
      "audio/mp4": ".m4a",
      "video/mp4": ".mp4",
      "video/3gpp": ".3gp",
      "video/quicktime": ".mov",
    }[mimeType] ?? "";
  return `whatsapp-${message.id}${extension}`;
};

/** wacli's error text for a failed `messages changes`, as talk explains it. */
function changesFailure(error: string): WhatsAppToolError {
  if (/expired checkpoint/iu.test(error)) {
    return invalid(
      "The checkpoint is too old: WhatsApp's copy no longer has its changes. Take a new checkpoint.",
    );
  }
  if (/another store/iu.test(error)) {
    return invalid("The checkpoint belongs to an earlier WhatsApp link. Take a new checkpoint.");
  }
  if (/checkpoint|cursor/iu.test(error))
    return invalid("That isn't a WhatsApp checkpoint. Take a new one.");
  if (/writable store migration/iu.test(error)) {
    return new WhatsAppToolError({
      code: "not-connected",
      message: "WhatsApp isn't connected right now. Try again in a minute.",
    });
  }
  return unreadable;
}

export const makeTalkTransport = Effect.fn("WhatsAppTalk.make")(function* (
  deps: TalkTransportDeps,
) {
  /**
   * Sends hold this while they run: wacli stores a sent message before it answers with its id,
   * so `message` waits for running sends before it decides a message isn't Scient's own.
   */
  const sending = yield* Semaphore.make(1);
  let ownChatCache: { readonly account: string; readonly chat: string } | undefined;

  /** Read against the link as it is now: a new link (another account) gives another chat. */
  const accountChat = Effect.gen(function* () {
    const account = yield* deps.account;
    if (ownChatCache?.account === account) return ownChatCache.chat;
    const chat = ownChatFor(yield* deps.doctor, account);
    if (typeof chat !== "string") return yield* chat;
    ownChatCache = { account, chat };
    return chat;
  });
  const numberOwner =
    deps.owner &&
    deps.owner.pipe(
      Effect.filterOrFail(
        (owner) => owner !== undefined,
        () =>
          new WhatsAppToolError({
            code: "not-linked",
            message: "Nobody has confirmed yet that this number is theirs.",
          }),
      ),
    );
  /** The owner's private chat on this account. */
  const ownChat = numberOwner ? Effect.map(numberOwner, ({ jid }) => jid) : accountChat;
  /** Whether the owner wrote a stored message. */
  const ownership = Effect.gen(function* () {
    if (numberOwner) {
      const { jid, also } = yield* numberOwner;
      return (row: WacliShownMessage) =>
        !row.fromMe && (row.senderJid === jid || also.includes(row.senderJid));
    }
    const chat = yield* accountChat;
    // FromMe alone also covers what this device sent; those carry no sender in wacli's store.
    return (row: WacliShownMessage) => row.fromMe && row.senderJid === chat;
  });

  const readOk = Effect.fn("WhatsAppTalk.read")(function* (
    args: ReadonlyArray<string>,
    name: string,
  ) {
    const reply = yield* deps.read(args, name);
    if (!reply.ok) return yield* unreadable;
    return reply.data;
  });

  const groupNamed = (chat: string) =>
    readOk(["groups", "list", `--query=${chat}`, "--limit=20"], "groups list").pipe(
      Effect.map((data) => readGroups(data).find((group) => group.jid === chat)),
    );
  const participantsOf = (chat: string) =>
    readOk(["groups", "participants", "list", `--jid=${chat}`], "groups participants list").pipe(
      Effect.map((data) => readGroupParticipants(data, chat)),
    );

  /** Fails closed, saying what it found, unless the group holds only the user right now. */
  const proveGroup = Effect.fn("WhatsAppTalk.proveGroup")(function* (chat: string, own: string) {
    const group = yield* groupNamed(chat);
    const participants = yield* participantsOf(chat);
    const problem = groupProofProblem({
      ownChat: own,
      group,
      participants,
      connectedAt: yield* deps.connectedAt,
      now: yield* Clock.currentTimeMillis,
    });
    if (problem !== undefined) {
      const changed = group?.left || group?.community || (participants?.length ?? 0) > 1;
      const reason = `Scient can't confirm you are the only member of this group. ${problem}`;
      return yield* changed ? invalid(reason) : failed(reason);
    }
  });

  /** The chat when talk may use it: the user's own chat or a group proven private now. */
  const talkChat = Effect.fn("WhatsAppTalk.chat")(function* (chat: string) {
    const own = yield* ownChat;
    const also = numberOwner ? (yield* numberOwner).also : [];
    if (chat === own || also.includes(chat)) return { own, self: true };
    if (!GROUP_JID.test(chat)) {
      return yield* invalid(
        "Scient talks only in your own chat or in a group where you are the only member.",
      );
    }
    yield* proveGroup(chat, own);
    return { own, self: false };
  });

  const checkId = (id: string, what: string) =>
    MESSAGE_ID.test(id) ? Effect.void : Effect.fail(invalid(`That isn't a WhatsApp ${what} id.`));

  const readRow = Effect.fn("WhatsAppTalk.row")(function* (chat: string, id: string) {
    yield* checkId(id, "message");
    const reply = yield* deps.read(
      ["messages", "show", `--chat=${chat}`, `--id=${id}`],
      "messages show",
    );
    if (!reply.ok) {
      if (/no rows|not found/iu.test(reply.error)) return undefined;
      return yield* unreadable;
    }
    const row = readShownMessage(reply.data);
    if (!row) return yield* unreadable;
    return row.chat === chat && row.id === id ? row : undefined;
  });

  const message = Effect.fn("WhatsAppTalk.message")(function* (
    chat: string,
    id: string,
    mention = false,
    allowUnprefixed = false,
    others = false,
  ) {
    if (mention && !canMentionIn(chat)) return undefined;
    yield* checkId(id, "message");
    // Wait before checking revocation and sender. A send may have stored its row before its ID.
    yield* sending.withPermits(1)(Effect.void);
    if (!mention) yield* talkChat(chat);
    const row = yield* readRow(chat, id);
    if (!row) return undefined;
    const owns = yield* ownership;
    const found = talkMessageFrom(row, { chat, id, owns, others: mention && others });
    if (!found) return undefined;
    if (found.from) return found;
    const unprefixed = mention && allowUnprefixed;
    // A forwarded @scient is someone else's words: it never addresses Scient.
    if (mention && !unprefixed && (found.forwarded || !talkMention.test(found.text)))
      return undefined;
    if (yield* deps.sent.has(id)) return undefined;
    // Without a prefix, only the sender tells the owner from Scient. A send whose id never came
    // back can't be remembered by id, so its text stands in.
    if (
      (unprefixed || privateSignInMessage(found.text)) &&
      found.text.trim() !== "" &&
      (yield* deps.sent.unconfirmed(found.text))
    ) {
      return undefined;
    }
    return found;
  });

  const downloadFile = Effect.fn("WhatsAppTalk.downloadFile")(function* (found: TalkMessage) {
    if (found.media === undefined) {
      return yield* invalid("Scient opens voice notes, audio, photos, videos and documents only.");
    }
    const file = yield* deps.downloadMedia({
      chat: found.chat,
      id: found.id,
      maxBytes: TALK_MEDIA_MAX_BYTES,
    });
    const problem = talkMediaProblem(found, file);
    if (problem !== undefined) return yield* invalid(problem);
    const mimeType =
      (file.mimeType ?? found.mimeType ?? "").toLowerCase().split(";", 1)[0]?.trim() ?? "";
    return { bytes: file.bytes, filename: safeFilename(found, mimeType), mimeType };
  });

  /** A stored chat's display name; undefined when WhatsApp's copy has no such chat. */
  const storedChat = Effect.fn("WhatsAppTalk.storedChat")(function* (chat: string) {
    const reply = yield* deps.read(["chats", "show", `--jid=${chat}`], "chats show");
    if (!reply.ok) {
      if (/no rows|not found/iu.test(reply.error)) return undefined;
      return yield* unreadable;
    }
    const found = readShownChat(reply.data);
    if (!found) return yield* unreadable;
    return found;
  });

  /** Where an authorized answer may go: one person's chat or a group, never an audience. */
  const answerChat = (chat: string) =>
    canMentionIn(chat)
      ? Effect.void
      : Effect.fail(invalid("Scient answers only in one person's chat or a group."));
  /** Only the owner starts a message with `@scient`; Scient's own text never does. */
  const answerText = (text: string, what: string, allowEmpty: boolean) =>
    (!allowEmpty && text.trim() === "") || text.length > TALK_MAX_TEXT_LENGTH
      ? Effect.fail(
          invalid(
            `The ${what} must have between ${allowEmpty ? 0 : 1} and ${TALK_MAX_TEXT_LENGTH} characters.`,
          ),
        )
      : talkPrefix.test(text.trim())
        ? Effect.fail(invalid(`Scient's ${what} can't start with @scient.`))
        : Effect.void;

  const checkpoint = Effect.fn("WhatsAppTalk.checkpoint")(function* () {
    const reply = yield* deps.read(["messages", "changes", "--checkpoint"], "messages changes");
    if (!reply.ok) return yield* changesFailure(reply.error);
    const page = readChangesPage(reply.data);
    if (page === undefined) return yield* unreadable;
    return { storeId: page.storeId, checkpoint: page.checkpoint };
  });
  const verifyLink = Effect.fn("WhatsAppTalk.verifyLink")(function* (guard?: TalkSendGuard) {
    if (!guard) return yield* ownChat;
    const self = yield* ownChat.pipe(Effect.orElseSucceed(() => undefined));
    if (
      guard.self !== self ||
      (yield* checkpoint().pipe(Effect.orElseSucceed(() => undefined)))?.storeId !== guard.storeId
    )
      return yield* new WhatsAppToolError({
        code: "not-connected",
        message: "Check the WhatsApp link.",
      });
    return self;
  });

  const transport: WhatsAppTalkTransport &
    Required<
      Pick<
        WhatsAppTalkTransport,
        | "sendFile"
        | "chatInfo"
        | "recent"
        | "conversation"
        | "since"
        | "groupsOf"
        | "person"
        | "typing"
      >
    > & {
      readonly sentHere: (
        chat: string,
        id: string,
        text: string,
      ) => Effect.Effect<boolean, WhatsAppToolError>;
    } = {
    checkpoint,
    changes: Effect.fn("WhatsAppTalk.changes")(function* (
      checkpoint: string,
      mentions?: MentionScope,
    ) {
      // `beginning` would replay every message ever stored.
      if (!CHECKPOINT.test(checkpoint) || checkpoint === "beginning") {
        return yield* invalid("That isn't a WhatsApp checkpoint. Take a new one.");
      }
      const reply = yield* deps.read(
        ["messages", "changes", `--since=${checkpoint}`, `--limit=${CHANGES_PAGE}`],
        "messages changes",
      );
      if (!reply.ok) return yield* changesFailure(reply.error);
      const page = readChangesPage(reply.data);
      if (page === undefined) return yield* unreadable;
      // The change feed has no sender column. A single local owner-only query avoids
      // opening hundreds of unrelated incoming messages in a busy chat. If truncated
      // or unavailable, fall back to the exact lookup with all the same checks.
      const external = (chat: string) =>
        mentions &&
        chat !== mentions.chat &&
        chat !== mentions.self &&
        !mentions.everyone?.has(chat) &&
        canMentionIn(chat);
      let ownerKeys: Set<string> | undefined;
      if (mentions && !numberOwner) {
        const times = page.changes.flatMap((c) =>
          c.operation === "upsert" &&
          external(c.chat) &&
          c.at !== undefined &&
          c.at > mentions.since
            ? [c.at]
            : [],
        );
        if (times.length) {
          const after = DateTime.formatIso(DateTime.makeUnsafe(Math.min(...times) - 1000));
          ownerKeys = yield* readOk(
            ["messages", "list", "--from-me", `--after=${after}`, "--limit=500"],
            "messages list",
          ).pipe(
            Effect.map(readOwnerMessageKeys),
            Effect.orElseSucceed(() => undefined),
          );
        }
      }
      const seen = new Set<string>();
      const changes: Array<TalkChanges["changes"][number]> = [];
      for (const change of page.changes) {
        if (change.operation !== "upsert" || change.chat === "" || change.id === "") continue;
        const key = `${change.chat}\n${change.id}`;
        if (seen.has(key)) continue;
        if (ownerKeys && change.at !== undefined && external(change.chat) && !ownerKeys.has(key))
          continue;
        seen.add(key);
        changes.push({
          chat: change.chat,
          id: change.id,
          ...(change.at === undefined ? {} : { at: change.at }),
        });
      }
      return {
        storeId: page.storeId,
        checkpoint: page.checkpoint,
        hasMore: page.hasMore,
        changes,
        ...(page.skippedRows ? { skippedRows: true } : {}),
      };
    }),
    selfChat: () => ownChat,
    message,
    recent: Effect.fn("WhatsAppTalk.recent")(function* (
      chat: string,
      after: number,
      mention: boolean,
    ) {
      const ids =
        readMessageIds(
          yield* readOk(
            [
              "messages",
              "list",
              `--chat=${chat}`,
              ...(numberOwner ? [] : ["--from-me"]),
              `--after=${DateTime.formatIso(DateTime.makeUnsafe(after))}`,
              "--asc",
              "--limit=40",
            ],
            "messages list",
          ),
        ) ?? [];
      const found = yield* Effect.forEach(
        ids.filter((row) => row.chat === chat),
        (row) => message(chat, row.id, mention, true),
        { concurrency: 4 },
      );
      return found.filter((m): m is TalkMessage => m !== undefined && m.at > after);
    }),
    conversation: Effect.fn("WhatsAppTalk.conversation")(function* (
      chat: string,
      before: number,
      limit: number,
    ) {
      if (!canMentionIn(chat)) return yield* invalid("Unsupported chat.");
      // wacli compares whole seconds and excludes the bound, so ask up to the next second
      // and drop anything later: a message sent in the same second as the request stays.
      const second = Math.floor(before / 1000) * 1000;
      const rows = readMessages(
        yield* readOk(
          [
            "messages",
            "list",
            `--chat=${chat}`,
            `--before=${DateTime.formatIso(DateTime.makeUnsafe(second + 1000))}`,
            `--limit=${Math.max(1, Math.min(limit, 100))}`,
          ],
          "messages list",
        ),
      );
      return (
        rows
          // A row without a readable time can't be placed before the request.
          .filter((m) => m.chatJid === chat && Date.parse(m.timestamp) < second + 1000)
          .toReversed()
      );
    }),
    since: Effect.fn("WhatsAppTalk.since")(function* (chat: string, after: number, limit: number) {
      if (!canMentionIn(chat)) return yield* invalid("Unsupported chat.");
      // Whole seconds again: ask from the second before, and leave out what is too early.
      const rows = readMessages(
        yield* readOk(
          [
            "messages",
            "list",
            `--chat=${chat}`,
            `--after=${DateTime.formatIso(DateTime.makeUnsafe(after - 1000))}`,
            "--asc",
            `--limit=${limit}`,
          ],
          "messages list",
        ),
      );
      return rows.filter((m) => m.chatJid === chat && Date.parse(m.timestamp) >= after);
    }),
    groupsOf: Effect.fn("WhatsAppTalk.groupsOf")(function* (person: string) {
      if (!PERSON_JID.test(person)) return [];
      const rows = readMessages(
        yield* readOk(["messages", "list", `--sender=${person}`, "--limit=500"], "messages list"),
      );
      const groups = new Map<string, string>();
      for (const m of rows)
        if (GROUP_JID.test(m.chatJid) && !groups.has(m.chatJid))
          groups.set(m.chatJid, m.chatName ?? "");
      return [...groups].slice(0, 20).map(([jid, name]) => ({ jid, name }));
    }),
    person: Effect.fn("WhatsAppTalk.person")(function* (jid: string) {
      if (!PERSON_JID.test(jid)) return yield* invalid("That isn't a person on WhatsApp.");
      const known = readResolvedContacts(
        yield* readOk(["contacts", "resolve", "--", jid], "contacts resolve"),
      ).get(jid);
      const also = [known?.jid, known?.lid].filter(
        (other): other is string => other !== undefined && other !== jid && PERSON_JID.test(other),
      );
      return { jid, name: known?.name ?? "", also };
    }),
    send: Effect.fn("WhatsAppTalk.send")(function* (chat: string, text: string, replyTo?: string) {
      if (text.trim() === "" || text.length > TALK_MAX_TEXT_LENGTH) {
        return yield* invalid(
          `The message must have between 1 and ${TALK_MAX_TEXT_LENGTH} characters.`,
        );
      }
      if (replyTo !== undefined) yield* checkId(replyTo, "message");
      return yield* sending.withPermits(1)(
        Effect.gen(function* () {
          // Proven under the send lock, right before the send: nothing else sends meanwhile.
          const { self } = yield* talkChat(chat);
          if (!self) return yield* invalid("Replies go to Message Yourself.");
          return yield* Effect.uninterruptible(deps.sendText({ to: chat, text, replyTo }));
        }),
      );
    }),
    privateGroups: Effect.fn("WhatsAppTalk.privateGroups")(function* (only?: string) {
      // Scient is a member of every group of its own number.
      if (numberOwner || (only !== undefined && !GROUP_JID.test(only))) return [];
      const own = yield* ownChat;
      const groups = readGroups(
        yield* readOk(
          [
            "groups",
            "list",
            ...(only ? [`--query=${only}`] : []),
            `--limit=${PRIVATE_GROUP_CANDIDATES}`,
          ],
          "groups list",
        ),
      ).filter(
        (group) =>
          (!only || only === group.jid) &&
          GROUP_JID.test(group.jid) &&
          !group.left &&
          !group.community,
      );
      const found = yield* Effect.forEach(
        groups,
        (group) =>
          participantsOf(group.jid).pipe(
            Effect.map((participants) =>
              participants?.length === 1 && participants[0]?.jid === own
                ? [{ chat: group.jid, name: group.name }]
                : [],
            ),
          ),
        { concurrency: 4 },
      );
      return found.flat();
    }),
    sendChat: Effect.fn("WhatsAppTalk.sendChat")(function* (
      chat: string,
      text: string,
      replyTo?: string,
      guard?: TalkSendGuard,
    ) {
      yield* answerChat(chat);
      yield* answerText(text, "message", false);
      if (replyTo !== undefined) yield* checkId(replyTo, "message");
      return yield* sending.withPermits(1)(
        Effect.gen(function* () {
          // Fails on a changed link before anything is sent.
          yield* verifyLink(guard);
          return yield* Effect.uninterruptible(
            deps.sendText({
              to: chat,
              text,
              replyTo,
              ...(guard ? { start: guard.start } : {}),
            }),
          );
        }),
      );
    }),
    sendFile: Effect.fn("WhatsAppTalk.sendFile")(function* (
      chat: string,
      path: string,
      caption: string,
      replyTo?: string,
      guard?: TalkSendGuard & { readonly sha256: string },
      options?: TalkFileOptions,
    ) {
      yield* answerChat(chat);
      yield* answerText(caption, "caption", true);
      if (path.trim() === "" || path.includes("\0")) {
        return yield* invalid("Give the full path of a file on this computer.");
      }
      if (replyTo !== undefined) yield* checkId(replyTo, "message");
      return yield* sending.withPermits(1)(
        Effect.gen(function* () {
          // Fails on a changed link before anything is sent.
          yield* verifyLink(guard);
          return yield* Effect.uninterruptible(
            deps.sendFile({
              to: chat,
              path,
              caption,
              replyTo,
              ...(guard ? { start: guard.start, sha256: guard.sha256 } : {}),
              ...(options?.asDocument ? { asDocument: true } : {}),
            }),
          );
        }),
      );
    }),
    chatInfo: Effect.fn("WhatsAppTalk.chatInfo")(function* (chat: string) {
      yield* answerChat(chat);
      yield* ownChat;
      if (!GROUP_JID.test(chat)) {
        return { name: (yield* storedChat(chat))?.name ?? "", unavailable: false };
      }
      // wacli lists only groups the user is still in. Its sync marks one left when WhatsApp's own
      // list of the user's groups no longer has it: left, removed or deleted.
      const group = yield* groupNamed(chat);
      if (group !== undefined && !group.left) return { name: group.name, unavailable: false };
      return { name: group?.name || ((yield* storedChat(chat))?.name ?? ""), unavailable: true };
    }),
    typing: deps.sendTyping,
    sentHere: Effect.fn("WhatsAppTalk.sentHere")(function* (
      chat: string,
      id: string,
      text: string,
    ) {
      yield* sending.withPermits(1)(Effect.void);
      if (yield* deps.sent.has(id)) return true;
      if (text.trim() !== "" && (yield* deps.sent.unconfirmed(text))) return true;
      // Without the link or a readable store, what Scient saved about its sends decides.
      if (!(yield* deps.account.pipe(Effect.isSuccess))) return false;
      const row = yield* readRow(chat, id).pipe(Effect.orElseSucceed(() => undefined));
      // wacli stores what this device sent without a sender.
      return row?.fromMe === true && row.senderJid === "";
    }),
    download: Effect.fn("WhatsAppTalk.download")(function* (
      chat: string,
      id: string,
      mention = false,
      allowUnprefixed = false,
      others = false,
    ) {
      const found = yield* message(chat, id, mention, allowUnprefixed, others);
      if (found === undefined) {
        return yield* invalid("Scient opens only files you sent yourself in this chat.");
      }
      return yield* downloadFile(found);
    }),
    quote: Effect.fn("WhatsAppTalk.quote")(function* (
      request: TalkMessage,
      allowUnprefixed = false,
    ) {
      const unavailable = invalid("Couldn’t open the quoted message.");
      if (!request.quotedId || !canMentionIn(request.chat)) return yield* unavailable;
      // Re-read the actual owner request. Never accept a chat or attachment ID from command text.
      const owner = yield* readRow(request.chat, request.id);
      const verified =
        owner &&
        talkMessageFrom(owner, {
          chat: request.chat,
          id: request.id,
          owns: yield* ownership,
          others: request.from !== undefined,
        });
      if (
        !owner ||
        !verified ||
        verified.from !== request.from ||
        owner.forwarded ||
        owner.quotedId !== request.quotedId ||
        (!allowUnprefixed && !talkMention.test(owner.text || owner.caption)) ||
        (yield* deps.sent.has(request.id)) ||
        (allowUnprefixed &&
          (owner.text || owner.caption).trim() !== "" &&
          (yield* deps.sent.unconfirmed(owner.text || owner.caption)))
      )
        return yield* unavailable;
      let row = yield* readRow(request.chat, request.quotedId);
      if (!row && numberOwner) {
        // The store may name the owner's chat by another of their JIDs than when it was quoted.
        const { jid, also } = yield* numberOwner;
        const names = [jid, ...also];
        for (const chat of names.includes(request.chat) ? names : [])
          row ??= yield* readRow(chat, request.quotedId);
      }
      if (
        !row ||
        row.deleted ||
        row.edited ||
        row.reaction ||
        row.hasButtons ||
        (owner.quotedSender && owner.quotedSender !== row.senderJid)
      )
        return yield* unavailable;
      const text = row.text || row.caption;
      if (privateSignInMessage(text)) return yield* unavailable;
      if (!row.mediaType) {
        if (!text.trim()) return yield* unavailable;
        return { text };
      }
      // The store does not distinguish view-once photos or voice notes. A quote
      // must never silently turn someone else's disappearing media into a saved file.
      if (row.mediaType !== "document" && !(yield* ownership)(row)) return yield* unavailable;
      const media = yield* downloadFile({
        chat: row.chat,
        id: row.id,
        text,
        at: row.at ?? 0,
        media: row.mediaType,
        ...(row.filename ? { filename: row.filename } : {}),
        ...(row.mimeType ? { mimeType: row.mimeType } : {}),
      });
      return { text, media: { ...media, media: row.mediaType } };
    }),
  };
  return transport;
});
