import { type WhatsAppStatus, WhatsAppToolError } from "@t3tools/contracts/scient/whatsapp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { WhatsAppService } from "../../../scient/whatsapp/WhatsAppService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { LIMITS, WhatsAppToolkit, type WhatsAppToolStatus } from "./tools.ts";

const LINK_IN_SETTINGS =
  "Ask the user to link WhatsApp in Settings → Extensions → WhatsApp; never try to link it yourself.";

/** Never returns the QR code: only the user's phone may scan it. */
export function summarizeStatus({ state, platformSupported }: WhatsAppStatus): WhatsAppToolStatus {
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

const requireWhatsApp = McpInvocationContext.requireMcpCapability("whatsapp").pipe(
  Effect.andThen(WhatsAppService),
);

// A call for a linked machine's WhatsApp needs the grant here too; the link's own grant is checked there.
const reads = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) =>
  McpToolAccess.requiringGrantHere("whatsapp", McpToolAccess.reads(handle));

const writes = <P, A>(
  handle: (wa: WhatsAppService["Service"], input: P) => Effect.Effect<A, WhatsAppToolError>,
) =>
  McpToolAccess.requiringGrantHere(
    "whatsapp",
    McpToolAccess.writesWithCapability((input: P) =>
      requireWhatsApp.pipe(
        Effect.flatMap((wa) => handle(wa, input).pipe(Effect.mapError(withCode))),
      ),
    ),
  );

export const layer = McpToolAccess.toLayer(WhatsAppToolkit, {
  whatsapp_status: reads(() =>
    requireWhatsApp.pipe(
      Effect.flatMap((whatsapp) => whatsapp.status),
      Effect.map(summarizeStatus),
    ),
  ),
  whatsapp_chats: reads(({ query, unreadOnly, limit }) =>
    requireWhatsApp.pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .listChats({ query, unreadOnly, limit: clamp(limit, LIMITS.chats) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((chats) => ({ chats })),
    ),
  ),
  whatsapp_messages: reads(({ limit, ...input }) =>
    requireWhatsApp.pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .listMessages({ ...input, limit: clamp(limit, LIMITS.messages) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((messages) => ({ messages })),
    ),
  ),
  whatsapp_poll: reads((input) =>
    requireWhatsApp.pipe(Effect.flatMap((wa) => wa.poll(input).pipe(Effect.mapError(withCode)))),
  ),
  whatsapp_history: writes((wa, { chat }) => wa.history(chat)),
  whatsapp_attachment: reads((input) =>
    requireWhatsApp.pipe(
      Effect.flatMap((wa) => wa.attachment(input).pipe(Effect.mapError(withCode))),
    ),
  ),
  whatsapp_search: reads(({ limit, ...input }) =>
    requireWhatsApp.pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .searchMessages({ ...input, limit: clamp(limit, LIMITS.search) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((messages) => ({ messages })),
    ),
  ),
  whatsapp_contacts: reads(({ query, limit }) =>
    requireWhatsApp.pipe(
      Effect.flatMap((whatsapp) =>
        whatsapp
          .searchContacts({ query, limit: clamp(limit, LIMITS.contacts) })
          .pipe(Effect.mapError(withCode)),
      ),
      Effect.map((contacts) => ({ contacts })),
    ),
  ),
  whatsapp_react: writes((wa, input) => wa.act({ ...input, kind: "react" })),
  whatsapp_create_poll: writes((wa, input) => wa.act({ ...input, kind: "poll" })),
  whatsapp_vote: writes((wa, input) => wa.act({ ...input, kind: "vote" })),
  whatsapp_edit: writes((wa, input) => wa.act({ ...input, kind: "edit" })),
  whatsapp_chat_state: writes((wa, input) => wa.changeChat(input)),
  whatsapp_forward: writes((wa, input) => wa.forward(input)),
  whatsapp_delete: writes((wa, input) => wa.deleteForEveryone(input)),
  whatsapp_send: McpToolAccess.requiringGrantHere(
    "whatsapp",
    McpToolAccess.writesWithCapability(
      (input) =>
        requireWhatsApp.pipe(
          Effect.flatMap((whatsapp) =>
            (input.file !== undefined
              ? whatsapp.sendFile({
                  to: input.to,
                  path: input.file,
                  caption: input.text,
                  replyTo: input.replyTo,
                  asDocument: input.asDocument,
                  ...(input.voiceNote ? { voiceNote: true } : {}),
                })
              : input.text !== undefined && !input.voiceNote
                ? whatsapp.sendText({ to: input.to, text: input.text, replyTo: input.replyTo })
                : Effect.fail(
                    new WhatsAppToolError({
                      code: "invalid-input",
                      message: input.voiceNote
                        ? "Give an Ogg Opus file for a voice note."
                        : "Give the text to send, a file, or both.",
                    }),
                  )
            ).pipe(Effect.mapError(withCode)),
          ),
        ),
      {
        // A file path reaches past a restricted thread's own sandbox.
        fullAccessFor: (input) =>
          input.file === undefined
            ? undefined
            : "Only a conversation with full access can send a file from this computer. Ask the user to send it, or to raise this conversation's access.",
      },
    ),
  ),
});
