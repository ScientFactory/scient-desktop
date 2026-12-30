import {
  type WhatsAppTalkCommand,
  type WhatsAppTalkStatus,
  type WhatsAppSendResult,
  type WhatsAppStatus,
  WhatsAppToolError,
} from "@t3tools/contracts/scient/whatsapp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { type WhatsAppAccount, WhatsAppService } from "../../../scient/whatsapp/WhatsAppService.ts";
import { WhatsAppTalk } from "../../../scient/whatsapp/WhatsAppTalk.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { LIMITS, WhatsAppToolkit, type WhatsAppToolStatus } from "./tools.ts";

const LINK_IN_SETTINGS =
  "Ask the user to link WhatsApp in Settings → Extensions → WhatsApp; never try to link it yourself.";

/** Never returns the QR code: only the user's phone may scan it. */
export function summarizeStatus({
  state,
  platformSupported,
}: WhatsAppStatus): Omit<WhatsAppToolStatus, "scient"> {
  switch (state._tag) {
    case "Unlinked":
      return {
        linked: false,
        state: "unlinked",
        next: platformSupported
          ? `WhatsApp is not linked. ${LINK_IN_SETTINGS}`
          : "Scient cannot link WhatsApp on this computer.",
      };
    case "Installing":
    case "AwaitingScan":
    case "Syncing":
      return {
        linked: false,
        state: (
          { Installing: "installing", AwaitingScan: "awaiting-scan", Syncing: "syncing" } as const
        )[state._tag],
        next: "The user is linking WhatsApp now. Try again in a minute.",
      };
    case "Linked":
      return {
        linked: true,
        state: "linked",
        account: state.account,
        connection: state.connection,
        ...(state.connection === "connected"
          ? {}
          : {
              next: "Linked but not connected right now: reads may be out of date and sends fail until it reconnects.",
            }),
      };
    case "Restricted":
      return {
        linked: true,
        state: "restricted",
        ...(state.account === undefined ? {} : { account: state.account }),
        ...(state.until === undefined
          ? {}
          : { restrictedUntil: DateTime.formatIso(DateTime.makeUnsafe(state.until)) }),
        next: "WhatsApp temporarily restricted this account. Do not use WhatsApp until the restriction ends.",
      };
    case "RemovedByPhone":
      return {
        linked: false,
        state: "removed-by-phone",
        next: `The phone removed Scient's link. ${LINK_IN_SETTINGS}`,
      };
    case "Failed":
      return {
        linked: false,
        state: "failed",
        next: `Linking failed: ${state.message} ${LINK_IN_SETTINGS}`,
      };
  }
}

const clamp = (
  limit: number | undefined,
  { fallback, maximum }: (typeof LIMITS)[keyof typeof LIMITS],
) => Math.min(limit ?? fallback, maximum);

// An MCP tool error carries only the message; the descriptions tell agents what to do per code.
const withCode = (error: WhatsAppToolError) =>
  new WhatsAppToolError({ code: error.code, message: `${error.code}: ${error.message}` });

type Account = "own" | "scient" | undefined;
/** The account a call names, else the user's own; Scient's number when only that one is linked. */
const requireWhatsApp = Effect.fn("WhatsAppTools.account")(function* (account: Account) {
  yield* McpInvocationContext.requireMcpCapability("whatsapp");
  const whatsapp = yield* WhatsAppService;
  const { scient } = whatsapp;
  if (account === "own" || !scient) {
    if (account !== "scient") return whatsapp;
    return yield* new WhatsAppToolError({
      code: "not-linked",
      message: "Scient has no number of its own here.",
    });
  }
  if (account === "scient") return scient;
  const linked = (status: WhatsAppStatus) => status.state._tag === "Linked";
  return linked(yield* whatsapp.status) || !linked(yield* scient.status) ? whatsapp : scient;
});

// A call for a linked machine's WhatsApp needs the grant here too; the link's own grant is checked there.
const reads = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) =>
  McpToolAccess.requiringGrantHere("whatsapp", McpToolAccess.reads(handle));

const writes = <P extends { readonly account?: Account }, A>(
  handle: (wa: WhatsAppAccount, input: P) => Effect.Effect<A, WhatsAppToolError>,
) =>
  McpToolAccess.requiringGrantHere(
    "whatsapp",
    McpToolAccess.writesWithCapability((input: P) =>
      requireWhatsApp(input.account).pipe(
        Effect.flatMap((wa) => handle(wa, input).pipe(Effect.mapError(withCode))),
      ),
    ),
  );

const filesOf = (file: string | ReadonlyArray<string>) =>
  typeof file === "string" ? [file] : file;

/** In order, the caption and quote on the first. What went stays reported when a later one fails. */
const sendFiles = Effect.fn("WhatsAppTools.sendFiles")(function* (
  whatsapp: WhatsAppAccount,
  input: {
    readonly to: string;
    readonly files: ReadonlyArray<string>;
    readonly text?: string | undefined;
    readonly replyTo?: string | undefined;
    readonly asDocument?: boolean | undefined;
    readonly voiceNote?: boolean | undefined;
    readonly sticker?: boolean | undefined;
  },
) {
  const sent: Array<WhatsAppSendResult> = [];
  for (const [index, path] of input.files.entries()) {
    const result = yield* whatsapp
      .sendFile({
        to: input.to,
        path,
        ...(index === 0 ? { caption: input.text, replyTo: input.replyTo } : {}),
        asDocument: input.asDocument,
        ...(input.voiceNote ? { voiceNote: true } : {}),
        ...(input.sticker ? { sticker: true } : {}),
      })
      .pipe(Effect.result);
    if (result._tag === "Success") {
      sent.push(result.success);
      continue;
    }
    const first = sent[0];
    if (first === undefined) return yield* result.failure;
    const uncertain = result.failure.code === "send-uncertain";
    return {
      ...first,
      messageIds: sent.map((s) => s.messageId),
      ...(uncertain ? { unconfirmed: path } : {}),
      notSent: {
        files: input.files.slice(uncertain ? index + 1 : index),
        reason: withCode(result.failure).message,
      },
    };
  }
  return input.files.length === 1
    ? sent[0]!
    : { ...sent[0]!, messageIds: sent.map((s) => s.messageId) };
});

const talk = Effect.fn("WhatsAppTools.talk")(function* (input: WhatsAppTalkCommand) {
  yield* McpInvocationContext.requireMcpCapability("whatsapp");
  const caller = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
  return yield* (yield* WhatsAppTalk)
    .command(input, caller)
    .pipe(
      Effect.mapError(
        (error) => new WhatsAppToolError({ code: "invalid-input", message: error.message }),
      ),
    );
});
const connections = (status: WhatsAppTalkStatus) => ({
  enabled: status.enabled,
  connections: (status.conversations ?? []).map((row) => {
    const thread = status.threads.find((t) => t.id === row.threadId);
    return {
      chat: row.chat,
      name: row.name,
      ...(row.threadId ? { threadId: row.threadId } : {}),
      ...(thread ? { thread: `${thread.title} (${thread.project})` } : {}),
      connected: row.linked === true,
      answers: row.answers ?? "mention",
      people: row.people === "everyone" ? row.people : (row.people ?? []).map(({ jid }) => jid),
      ...(row.watch ? { followedBy: row.watch } : {}),
    };
  }),
});

export const layer = McpToolAccess.toLayer(WhatsAppToolkit, {
  whatsapp_connection: McpToolAccess.either(
    (input) => input.action === "list",
    reads(() => talk({ action: "inspect" }).pipe(Effect.map(connections))),
    McpToolAccess.requiringGrantHere(
      "whatsapp",
      McpToolAccess.writesWithCapability(
        (input) =>
          Effect.gen(function* () {
            const invalid = (message: string) =>
              new WhatsAppToolError({ code: "invalid-input", message });
            const { chat, answers, people, follow } = input;
            if (chat === undefined) return yield* invalid("Give the chat.");
            const threadId =
              input.threadId ?? (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
            if (input.action === "disconnect")
              return connections(yield* talk({ action: "disconnect", chat }));
            if (input.action === "connect") {
              if (threadId === undefined) return yield* invalid("Give the thread to connect.");
              return connections(yield* talk({ action: "connect", chat, threadId }));
            }
            if (follow && threadId === undefined)
              return yield* invalid("Give the thread that follows the chat.");
            return connections(
              yield* talk({
                action: "chat",
                chat,
                ...(answers === undefined ? {} : { answers }),
                ...(people === undefined
                  ? {}
                  : {
                      people:
                        people === "everyone" ? people : people.map((jid) => ({ jid, name: "" })),
                    }),
                ...(follow === undefined ? {} : { watch: follow ? threadId! : null }),
              }),
            );
          }),
        {
          // Whoever may ask in the chat acts with the connected thread's permissions.
          approvalFor: (input) => ({
            key: "whatsapp-connection",
            state: JSON.stringify(input),
            message:
              input.action === "connect"
                ? `Let ${input.threadId ? `thread ${input.threadId}` : "this thread"} answer in the WhatsApp chat ${input.chat}?`
                : input.action === "disconnect"
                  ? `Disconnect the WhatsApp chat ${input.chat} from its thread?`
                  : `Change these settings of the WhatsApp chat ${input.chat}?\n` +
                    [
                      input.answers && `Scient answers: ${input.answers}`,
                      input.people &&
                        `Who may ask, with the thread's permissions: ${input.people === "everyone" ? "everyone there" : input.people.join(", ") || "only you"}`,
                      input.follow !== undefined &&
                        (input.follow ? "A thread follows its messages" : "No thread follows it"),
                    ]
                      .filter(Boolean)
                      .join("\n"),
            unavailable:
              "This conversation can't change WhatsApp connections, and its agent can't ask the user here. Ask the user to change it in Settings → Extensions → WhatsApp.",
          }),
        },
      ),
    ),
  ),
  whatsapp_status: reads(
    Effect.fn("WhatsAppTools.status")(function* ({ account }) {
      const status = summarizeStatus(yield* (yield* requireWhatsApp(account)).status);
      if (account) return status;
      const scient = yield* (yield* WhatsAppService).scient?.status ?? Effect.undefined;
      return scient && scient.state._tag !== "Unlinked"
        ? { ...status, scient: summarizeStatus(scient) }
        : status;
    }),
  ),
  whatsapp_chats: reads(({ account, query, unreadOnly, limit }) =>
    requireWhatsApp(account).pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .listChats({ query, unreadOnly, limit: clamp(limit, LIMITS.chats) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((chats) => ({ chats })),
    ),
  ),
  whatsapp_messages: reads(({ account, limit, ...input }) =>
    requireWhatsApp(account).pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .listMessages({ ...input, limit: clamp(limit, LIMITS.messages) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((messages) => ({ messages })),
    ),
  ),
  whatsapp_poll: reads((input) =>
    requireWhatsApp(input.account).pipe(
      Effect.flatMap((wa) => wa.poll(input).pipe(Effect.mapError(withCode))),
    ),
  ),
  whatsapp_history: writes((wa, { chat }) => wa.history(chat)),
  whatsapp_attachment: reads((input) =>
    requireWhatsApp(input.account).pipe(
      Effect.flatMap((wa) => wa.attachment(input).pipe(Effect.mapError(withCode))),
    ),
  ),
  whatsapp_search: reads(({ account, limit, ...input }) =>
    requireWhatsApp(account).pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .searchMessages({ ...input, limit: clamp(limit, LIMITS.search) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((messages) => ({ messages })),
    ),
  ),
  whatsapp_contacts: reads(({ account, query, limit }) =>
    requireWhatsApp(account).pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .searchContacts({ query, limit: clamp(limit, LIMITS.contacts) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((contacts) => ({ contacts })),
    ),
  ),
  whatsapp_group: reads(({ account, chat }) =>
    requireWhatsApp(account).pipe(
      Effect.flatMap((wa) => wa.group(chat).pipe(Effect.mapError(withCode))),
    ),
  ),
  whatsapp_react: writes((wa, input) => wa.act({ ...input, kind: "react" })),
  whatsapp_create_poll: writes((wa, input) => wa.act({ ...input, kind: "poll" })),
  whatsapp_vote: writes((wa, input) => wa.act({ ...input, kind: "vote" })),
  whatsapp_edit: writes((wa, input) => wa.act({ ...input, kind: "edit" })),
  whatsapp_chat_state: writes((wa, input) => wa.changeChat(input)),
  whatsapp_pin: writes((wa, input) => wa.act({ ...input, kind: "pin" })),
  whatsapp_forward: writes((wa, input) => wa.forward(input)),
  whatsapp_delete: writes((wa, input) => wa.deleteForEveryone(input)),
  whatsapp_send: McpToolAccess.requiringGrantHere(
    "whatsapp",
    McpToolAccess.writesWithCapability(
      Effect.fn("WhatsAppTools.send")(
        function* (input) {
          const whatsapp = yield* requireWhatsApp(input.account);
          const { file, text, location, contact, replyTo, to } = input;
          const alone = location ?? contact;
          const invalid = (message: string) =>
            new WhatsAppToolError({ code: "invalid-input", message });
          const send = Effect.gen(function* () {
            if (alone !== undefined) {
              // WhatsApp gives a pin or a card no room for words, tags or a quote.
              if (file ?? text ?? replyTo ?? input.mentions ?? (location && contact))
                return yield* invalid("Send a location or a contact card on its own.");
              return yield* location
                ? whatsapp.act({ ...location, kind: "location", chat: to })
                : whatsapp.act({ ...contact!, kind: "contact", chat: to });
            }
            if (file !== undefined) {
              if (input.mentions?.length)
                return yield* invalid("Tag people in a text, not in a file's caption.");
              return yield* sendFiles(whatsapp, { ...input, files: filesOf(file) });
            }
            if (input.voiceNote || input.sticker)
              return yield* invalid("Give the file for a voice note or a sticker.");
            if (text === undefined)
              return yield* invalid("Give the text to send, a file, or both.");
            return yield* whatsapp.sendText({
              to,
              text,
              replyTo,
              ...(input.mentions?.length ? { mentions: input.mentions } : {}),
            });
          });
          const sent: WhatsAppSendResult = yield* send;
          if ((yield* WhatsAppService).scient !== whatsapp) return sent;
          const { state } = yield* whatsapp.status;
          return state._tag === "Linked" ? { ...sent, from: state.account } : sent;
        },
        Effect.catchTags({ WhatsAppToolError: (error) => Effect.fail(withCode(error)) }),
      ),
      {
        // A file path reaches past a restricted thread's own sandbox.
        approvalFor: (input) => {
          if (input.file === undefined) return undefined;
          const files = filesOf(input.file);
          return {
            key: "whatsapp-file",
            state: JSON.stringify([input.to, files, input.text ?? ""]),
            message: `Send ${files.length === 1 ? "this file" : `these ${files.length} files`} to ${input.to} on WhatsApp${input.account === "scient" ? ", from Scient's own number" : ""}?\n${files.join("\n")}`,
            unavailable:
              "This conversation can't send a file from this computer, and its agent can't ask the user here. Ask the user to send it, or to raise this conversation's access.",
          };
        },
      },
    ),
  ),
});
