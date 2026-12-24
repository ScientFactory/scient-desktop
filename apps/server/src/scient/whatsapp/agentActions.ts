import { WhatsAppToolError, type WhatsAppMessage } from "@t3tools/contracts/scient/whatsapp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { privateSignInMessage } from "./signInMessage.ts";
import { recipientFor } from "./wacliJson.ts";

export const invalidAction = (message: string) =>
  new WhatsAppToolError({ code: "invalid-input", message });

export const ChatAction = Schema.Literals([
  "mark-read",
  "mark-unread",
  "archive",
  "unarchive",
  "pin",
  "unpin",
  "mute",
  "unmute",
]);
export interface ChatChange {
  readonly chat: string;
  readonly action: typeof ChatAction.Type;
  readonly muteHours?: number | undefined;
}

export interface Target {
  readonly chat: string;
  readonly id: string;
}

export type MessageAction =
  | (Target & { readonly kind: "react"; readonly emoji: string })
  | (Target & { readonly kind: "edit"; readonly text: string })
  | (Target & { readonly kind: "vote"; readonly options: readonly string[] })
  | {
      readonly kind: "poll";
      readonly chat: string;
      readonly question: string;
      readonly options: readonly string[];
      readonly maxChoices?: number | undefined;
    };

export const Poll = Schema.Struct({
  question: Schema.String,
  options: Schema.Array(Schema.String),
  selectable_count: Schema.Int,
  chat_jid: Schema.String,
  msg_id: Schema.String,
  voters: Schema.Array(
    Schema.Struct({
      jid: Schema.String,
      name: Schema.optional(Schema.String),
      selected: Schema.NullOr(Schema.Array(Schema.String)),
      unknown_hashes: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
  aggregates: Schema.Record(Schema.String, Schema.Int),
});
export type Poll = typeof Poll.Type;
const decodePoll = Schema.decodeUnknownOption(Poll);

export function readPoll(data: unknown, target: Target) {
  const poll = Option.getOrUndefined(decodePoll(data));
  if (
    !poll ||
    poll.chat_jid !== target.chat ||
    poll.msg_id !== target.id ||
    poll.selectable_count < 0 ||
    poll.options.length < 2 ||
    [
      poll.question,
      ...poll.options,
      ...Object.keys(poll.aggregates),
      ...poll.voters.flatMap((v) => v.selected ?? []),
    ].some(privateSignInMessage)
  )
    return undefined;
  return poll;
}

const choices = (options: readonly string[]) => options.map((o) => o.trim());
const valid = (options: readonly string[]) =>
  options.length > 0 && options.every(Boolean) && new Set(options).size === options.length;

export const prepareMessage = Effect.fn("WhatsApp.prepareMessage")(function* <R>(
  input: MessageAction,
  account: string,
  exact: (chat: string, id: string) => Effect.Effect<WhatsAppMessage, WhatsAppToolError, R>,
  pollFor: (target: Target) => Effect.Effect<Poll, WhatsAppToolError, R>,
) {
  const to = recipientFor(input.chat);
  if (!to) return yield* invalidAction("Choose one WhatsApp person or group.");
  if (input.kind === "poll") {
    const options = choices(input.options);
    const selectable = input.maxChoices ?? 1;
    if (
      !input.question.trim() ||
      !valid(options) ||
      options.length < 2 ||
      options.length > 12 ||
      !Number.isInteger(selectable) ||
      selectable < 1 ||
      selectable > options.length
    )
      return yield* invalidAction(
        "Give a question, 2–12 distinct options and a valid maximum number of choices.",
      );
    return { kind: "poll", to, question: input.question.trim(), options, selectable };
  }
  const { id } = input;
  if (input.kind === "vote") {
    const poll = yield* pollFor(input);
    const options = choices(input.options);
    if (
      !valid(options) ||
      options.some((o) => !poll.options.includes(o)) ||
      (poll.selectable_count > 0 && options.length > poll.selectable_count)
    )
      return yield* invalidAction(
        "Choose the exact poll options within its selection limit. Check whatsapp_poll.",
      );
    return { kind: "poll_vote", to, id, options };
  }
  const message = yield* exact(input.chat, id);
  if (message.deleted || message.reaction)
    return yield* invalidAction("Choose an available message, not a reaction.");
  if (input.kind === "edit") {
    if (!message.fromMe || message.mediaType || !input.text.trim() || input.text.length > 4096)
      return yield* invalidAction("Only edit your own text messages. Give up to 4096 characters.");
    return { kind: "edit", to, id, message: input.text };
  }
  if (input.emoji !== "" && !/^(?:\p{RGI_Emoji}|\p{Extended_Pictographic})$/v.test(input.emoji))
    return yield* invalidAction("Give one emoji, or an empty string to remove your reaction.");
  const sender = message.fromMe
    ? recipientFor(account)
    : message.senderJid || (to.endsWith("@g.us") ? undefined : to);
  if (!sender || !/^\d+(?::\d+)?@(?:s\.whatsapp\.net|lid)$/u.test(sender))
    return yield* invalidAction("Can't identify who sent the message.");
  return { kind: "react", to, id, sender, reaction: input.emoji };
});
