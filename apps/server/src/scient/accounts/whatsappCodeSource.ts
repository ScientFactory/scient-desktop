import type { WhatsAppMessage } from "@t3tools/contracts/scient/whatsapp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { WhatsAppService } from "../whatsapp/WhatsAppService.ts";
import { AccountsService } from "./AccountsService.ts";
import type { CodeLook } from "./signIn/codeSourcesHelper.ts";
import { connectedCodeKey, type ConnectedCodeReader } from "./signIn/connectedCodeSources.ts";
import { namedCodeInText, namesService, type CodeCandidate } from "./signIn/messageCodes.ts";

/** Chats with something new since the sign-in asked, and messages in each, looked at per read. */
const CHATS = 20;
const CHATS_READ = 5;
const MESSAGES = 10;

/**
 * The codes in WhatsApp messages for this login, under the texts' rules, stricter in one way: a
 * message must name the service (its sender's name or its text). A code from a chat that names
 * nothing is a person's, never offered. Only one-to-one chats count: a business writes there.
 */
function whatsappCandidates(
  messages: ReadonlyArray<WhatsAppMessage>,
  look: CodeLook,
  chatName: string,
): ReadonlyArray<CodeCandidate> {
  return messages.flatMap((message) => {
    const at = Date.parse(message.timestamp);
    if (message.fromMe || !Number.isFinite(at) || at <= look.sinceMs) return [];
    // The chat's name is the person's own name for the contact; the sender's is one they chose.
    const from = message.chatName?.trim() || chatName.trim() || message.senderName?.trim() || "";
    const named = namedCodeInText(message.text, look.service, from, look.shared === true);
    if (named === undefined) return [];
    return [
      {
        key: connectedCodeKey("whatsapp", message.id),
        code: named.code,
        source: "whatsapp" as const,
        sourceId: "whatsapp",
        at,
        sender: (message.senderJid || message.chatJid).toLowerCase(),
        ...(from ? { senderName: from } : {}),
        toAccount: undefined,
        ...(named.shared ? { named: "shared" as const } : {}),
        ...(named.ambiguous ? { ambiguous: true as const } : {}),
      },
    ];
  });
}

/** Linked WhatsApp as a code source: recent one-to-one chats only, only candidates kept. */
export const whatsappCodeReader = (
  whatsapp: Pick<WhatsAppService["Service"], "status" | "listChats" | "listMessages">,
): ConnectedCodeReader => ({
  kind: "whatsapp",
  sources: whatsapp.status.pipe(
    Effect.map((status) =>
      status.platformSupported
        ? [
            {
              id: "whatsapp",
              kind: "whatsapp" as const,
              name: "WhatsApp",
              state: status.state._tag === "Linked" ? ("ready" as const) : ("not-linked" as const),
            },
          ]
        : [],
    ),
  ),
  read: Effect.fn("Accounts.readWhatsAppCodes")(
    function* (sourceId, look) {
      if (sourceId !== "whatsapp") return [];
      const { state } = yield* whatsapp.status;
      if (state._tag !== "Linked") return undefined;
      const after = DateTime.formatIso(DateTime.makeUnsafe(look.sinceMs));
      const chats = (yield* whatsapp.listChats({ limit: CHATS }))
        .filter(
          (chat) =>
            chat.kind === "dm" &&
            chat.lastMessageAt !== undefined &&
            Date.parse(chat.lastMessageAt) > look.sinceMs,
        )
        // Busy or pinned chats can otherwise crowd the service out of the five we open.
        .map((chat) => ({
          chat,
          named: namesService("", look.service, chat.name, look.shared),
        }))
        .sort(
          (a, b) =>
            Number(b.named) - Number(a.named) ||
            Date.parse(b.chat.lastMessageAt!) - Date.parse(a.chat.lastMessageAt!),
        )
        .slice(0, CHATS_READ);
      const messages = yield* Effect.forEach(
        chats,
        ({ chat }) =>
          whatsapp.listMessages({ chat: chat.jid, limit: MESSAGES, after }).pipe(
            Effect.map((rows) =>
              whatsappCandidates(
                rows.filter((row) => row.chatJid === chat.jid),
                look,
                chat.name,
              ),
            ),
            Effect.orElseSucceed(() => undefined),
          ),
        { concurrency: 2 },
      );
      const found = messages.flatMap((items) => items ?? []);
      // A single failed chat should not discard another chat's match. A disconnected
      // store can still have the code, but cannot establish that no code has arrived.
      if (!found.length && (state.connection !== "connected" || messages.includes(undefined)))
        return undefined;
      return found;
    },
    // Not linked, not connected, or wacli failed: unknown this look, earlier codes stand.
    Effect.orElseSucceed(() => undefined),
  ),
});

/** Offers linked WhatsApp to Accounts, where the person turns it on for sign-in codes. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const accounts = yield* Effect.serviceOption(AccountsService);
    const whatsapp = yield* Effect.serviceOption(WhatsAppService);
    if (Option.isNone(accounts) || Option.isNone(whatsapp)) return;
    yield* accounts.value.registerCodeReader(whatsappCodeReader(whatsapp.value));
  }),
);
