import type {
  WhatsAppChat,
  WhatsAppContact,
  WhatsAppError,
  WhatsAppGroup,
  WhatsAppMessage,
  WhatsAppSendResult,
  WhatsAppStatus,
  WhatsAppToolError,
} from "@t3tools/contracts/scient/whatsapp";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import type { ChatChange, MessageAction, Poll, Target } from "./agentActions.ts";
import type { TalkGroup, WhatsAppTalkTransport } from "./talkTransport.ts";

/**
 * The user's WhatsApp, linked as a device through Scient-managed `wacli`. One link per Scient
 * server; while linked, one supervised `wacli sync --follow` holds the WhatsApp connection and
 * commands either delegate to it or borrow the connection exclusively. See docs/internals/scient-whatsapp.md.
 */
export class WhatsAppService extends Context.Service<
  WhatsAppService,
  {
    readonly status: Effect.Effect<WhatsAppStatus>;
    /** The current status first, then every change. */
    readonly changes: Stream.Stream<WhatsAppStatus>;
    /** Install if needed and start showing QR codes; a no-op while already linking or linked. */
    readonly startLink: Effect.Effect<WhatsAppStatus, WhatsAppError>;
    /** Stop linking; fails when a finished pairing could not be logged out of WhatsApp. */
    readonly cancelLink: Effect.Effect<WhatsAppStatus, WhatsAppError>;
    /** Log this device out of WhatsApp, stop the connection and delete the local store. */
    readonly unlink: Effect.Effect<WhatsAppStatus, WhatsAppError>;

    // Agent operations. Each fails with `not-linked`, `restricted` or `removed-by-phone` first.
    readonly listChats: (input: {
      readonly query?: string | undefined;
      readonly unreadOnly?: boolean | undefined;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<WhatsAppChat>, WhatsAppToolError>;
    /** Newest first. `chat` is a JID, a phone number or an exact chat name. */
    readonly listMessages: (input: {
      readonly chat: string;
      readonly id?: string | undefined;
      readonly oldestFirst?: boolean | undefined;
      readonly limit: number;
      /** ISO 8601 or YYYY-MM-DD. */
      readonly before?: string | undefined;
      readonly after?: string | undefined;
    }) => Effect.Effect<ReadonlyArray<WhatsAppMessage>, WhatsAppToolError>;
    readonly poll: (target: Target) => Effect.Effect<Poll, WhatsAppToolError>;
    readonly act: (action: MessageAction) => Effect.Effect<WhatsAppSendResult, WhatsAppToolError>;
    readonly changeChat: (
      input: ChatChange,
    ) => Effect.Effect<{ readonly chat: string; readonly action: string }, WhatsAppToolError>;
    readonly forward: (
      input: Target & { readonly to: string },
    ) => Effect.Effect<WhatsAppSendResult, WhatsAppToolError>;
    readonly deleteForEveryone: (
      input: Target,
    ) => Effect.Effect<WhatsAppSendResult, WhatsAppToolError>;
    readonly history: (
      chat: string,
    ) => Effect.Effect<{ readonly chat: string; readonly received: boolean }, WhatsAppToolError>;
    readonly attachment: (input: { readonly chat: string; readonly id: string }) => Effect.Effect<
      {
        readonly path: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: number;
        readonly transcript?: string;
      },
      WhatsAppToolError
    >;
    readonly searchMessages: (input: {
      readonly query: string;
      readonly chat?: string | undefined;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<WhatsAppMessage>, WhatsAppToolError>;
    readonly searchContacts: (input: {
      readonly query: string;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<WhatsAppContact>, WhatsAppToolError>;
    /** One group the account is in, with its members. `chat` is the group's JID. */
    readonly group: (chat: string) => Effect.Effect<WhatsAppGroup, WhatsAppToolError>;
    /** One text message to one chat, paced by the running connection. Never a list of recipients. */
    readonly sendText: (input: {
      readonly to: string;
      readonly text: string;
      readonly replyTo?: string | undefined;
      /** People tagged in the text, which has `@` and each one's number. */
      readonly mentions?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<WhatsAppSendResult, WhatsAppToolError>;
    /**
     * One file from this computer to one chat, with an optional caption, paced like a text.
     * Photos, videos and audio WhatsApp shows inline go as such unless `asDocument`; every other
     * file goes as a document, and so does any over 100 MB. Up to 2 GB.
     */
    readonly sendFile: (input: {
      readonly to: string;
      readonly path: string;
      readonly caption?: string | undefined;
      readonly replyTo?: string | undefined;
      readonly asDocument?: boolean | undefined;
      readonly voiceNote?: boolean | undefined;
      readonly sticker?: boolean | undefined;
    }) => Effect.Effect<WhatsAppSendResult, WhatsAppToolError>;
    /**
     * Owner-initiated requests and replies through the same connection. Absent where the service can't offer it.
     */
    readonly talk?:
      | (WhatsAppTalkTransport & {
          readonly createGroup: Effect.Effect<TalkGroup, WhatsAppToolError>;
        })
      | undefined;
  }
>()("t3/scient/whatsapp/WhatsAppService") {}
