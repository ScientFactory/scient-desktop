import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2HistoricalMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  isCompactionCommandMessage,
  withMessageSenderNote,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadTokenUsageSnapshot } from "@t3tools/contracts/providerRuntime";
import { ProviderThreadId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";

import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";

export const DEFAULT_HANDOFF_TOKEN_CAP = 16_000;
const HANDOFF_BYTE_CAP = 64_000;
export const handoffTokenCapConfig = Config.Int("T3CODE_CONTEXT_HANDOFF_TOKEN_CAP").pipe(
  Config.withDefault(DEFAULT_HANDOFF_TOKEN_CAP),
  Config.map((value) => Math.max(1_024, Math.min(HANDOFF_BYTE_CAP, value))),
);

// Only accepted roots with matching native identity count; row reuse must not revive old usage.
export function latestNativeContextUsage(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts" | "runs">,
  providerThread: OrchestrationV2ProviderThread,
) {
  const nativeId = providerThread.nativeThreadRef?.nativeId;
  if (nativeId === undefined) return undefined;
  const attempts = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  let latest:
    | {
        usage: ThreadTokenUsageSnapshot;
        modelSelection: ModelSelection;
        reportedAt: string;
      }
    | undefined;
  for (const turn of projection.providerTurns) {
    if (
      turn.providerThreadId !== providerThread.id ||
      turn.runAttemptId === null ||
      !turn.tokenUsage
    )
      continue;
    const attempt = attempts.get(turn.runAttemptId);
    if (
      attempt?.nativeThreadId !== nativeId ||
      attempt.providerThreadId !== providerThread.id ||
      attempt.rootNodeId !== turn.nodeId
    )
      continue;
    const run = runs.get(attempt.runId);
    if (
      !run ||
      run.status === "rolled_back" ||
      (latest && latest.reportedAt >= turn.tokenUsage.updatedAt)
    )
      continue;
    latest = {
      usage: {
        usedTokens: turn.tokenUsage.usedTokens,
        ...(turn.tokenUsage.maxTokens != null && turn.tokenUsage.maxTokens > 0
          ? { maxTokens: turn.tokenUsage.maxTokens }
          : {}),
      },
      modelSelection: run.modelSelection,
      reportedAt: turn.tokenUsage.updatedAt,
    };
  }
  return latest;
}

/** The `/compact` run that rewrote the native context after `reportedAt`, making that usage stale. */
export function compactionSinceUsage<
  Run extends Pick<
    OrchestrationV2Run,
    "providerThreadId" | "status" | "startedAt" | "userMessageId"
  >,
>(
  projection: {
    readonly runs: ReadonlyArray<Run>;
    readonly messages: ReadonlyArray<
      Pick<
        OrchestrationV2ThreadProjection["messages"][number],
        "id" | "role" | "text" | "attachments"
      >
    >;
  },
  providerThreadId: OrchestrationV2ProviderThread["id"],
  reportedAt: string,
) {
  const compactions = new Set(
    projection.messages.filter(isCompactionCommandMessage).map((message) => message.id),
  );
  if (compactions.size === 0) return undefined;
  const reported = Date.parse(reportedAt);
  return projection.runs.findLast(
    (run) =>
      run.status === "completed" &&
      run.providerThreadId === providerThreadId &&
      compactions.has(run.userMessageId) &&
      run.startedAt !== null &&
      DateTime.toEpochMillis(run.startedAt) > reported,
  );
}

/** Native occupancy survives selection changes; the previous model window and compaction threshold do not. */
export function contextUsageForHandoff(input: {
  readonly sameNativeThread: boolean;
  readonly sameSelection: boolean;
  readonly reuseTelemetry: boolean;
  readonly previousUsage: ThreadTokenUsageSnapshot | null | undefined;
  readonly knownModelWindow?: number | undefined;
}): ThreadTokenUsageSnapshot | null {
  if (!input.sameNativeThread || input.previousUsage == null) return null;
  if (input.sameSelection) return input.previousUsage;
  const reportedMax =
    input.previousUsage.maxTokens != null && input.previousUsage.maxTokens > 0
      ? input.previousUsage.maxTokens
      : undefined;
  const maxTokens = input.reuseTelemetry ? reportedMax : (input.knownModelWindow ?? reportedMax);
  return {
    usedTokens: input.previousUsage.usedTokens,
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

export function attachmentTokenAllowance(
  attachments: ReadonlyArray<Pick<ChatAttachment, "type">>,
): number {
  // Without image metadata, estimate 8k tokens; original-resolution/custom models may exceed this.
  // https://developers.openai.com/api/docs/guides/image-cost-calculator
  // https://platform.claude.com/docs/en/build-with-claude/vision
  return attachments.reduce(
    (sum, attachment) => sum + (attachment.type === "image" ? 8_192 : 4_096),
    0,
  );
}

// SCIENT-FORK: upstream's estimateTextTokens is unused; Scient measures stored history from its
// recorded byte counts in ProviderTurnStartService, at the same four bytes per token.

export function handoffByteCap(tokenCap: number): number {
  return Math.min(HANDOFF_BYTE_CAP, tokenCap * 4);
}

/** The tokens a handoff shares with the native session. None are left once that session fills it. */
export function handoffWindow(input: {
  readonly providerThread: Pick<OrchestrationV2ProviderThread, "contextUsage">;
  readonly modelContextWindow?: number | undefined;
}): number {
  const usage = input.providerThread.contextUsage;
  return Math.min(
    input.modelContextWindow ?? usage?.maxTokens ?? 128_000,
    usage?.maxTokens ?? Infinity,
    usage?.autoCompactThreshold ?? Infinity,
  );
}

// One UTF-8 byte per remaining token keeps the native context window reservation pessimistic.
export function handoffBudget(input: {
  readonly tokenCap: number | null;
  // SCIENT-FORK:START — receiving-context policy, with unchanged generic defaults.
  readonly bytesPerToken?: number;
  readonly byteCap?: number;
  // SCIENT-FORK:END
  readonly userText: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly nativeContextEstimate: number;
  readonly modelContextWindow?: number | undefined;
}): number {
  const usage = input.providerThread.contextUsage;
  const window = handoffWindow(input);
  const native = usage?.usedTokens ?? input.nativeContextEstimate;
  // SCIENT-FORK:START — convert token allowances to the selector's serialized-byte units.
  const bytesPerToken = input.bytesPerToken ?? 1;
  const current =
    Math.ceil(Buffer.byteLength(JSON.stringify(input.userText)) / bytesPerToken) +
    attachmentTokenAllowance(input.attachments);
  // A measured native session keeps compacting on its own, so it needs room for one turn, not a
  // quarter of its window. Small windows would otherwise reserve all of themselves for work.
  const workReserve = Math.min(
    Math.max(16_000, usage == null ? Math.ceil(window / 4) : 0),
    Math.ceil(window / 2),
  );
  return Math.max(
    0,
    Math.min(
      input.byteCap ?? HANDOFF_BYTE_CAP,
      // The selector consumes bytes; provider capacity and preset caps consume tokens.
      (input.tokenCap ?? Infinity) * (input.bytesPerToken ?? 4),
      (window - native - current - workReserve) * bytesPerToken,
    ),
  );
  // SCIENT-FORK:END
}

export const HANDOFF_COMMAND_OUTPUT_CHARS = 2_000;

// Keep handed-off command evidence small so it cannot crowd out conversation; verdicts are at the tail.
export function limitCommandOutput(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "command_execution" || item.output === undefined) return item;
  if (item.output.length <= HANDOFF_COMMAND_OUTPUT_CHARS) return item;
  const tail = item.output.slice(-HANDOFF_COMMAND_OUTPUT_CHARS).replace(/^[\uDC00-\uDFFF]/u, "");
  return { ...item, output: `[truncated]\n${tail}` };
}

// SCIENT-FORK:START — deferred readers order metadata rows that may not carry the text yet.
interface HistorySelectionMessage {
  readonly kind: string;
  readonly usageLimitResume?: boolean | undefined;
  readonly automatedPrompt?: boolean | undefined;
  readonly compactionCommand?: boolean | undefined;
  readonly role?: OrchestrationV2HistoricalMessage["role"] | undefined;
  readonly text?: string | undefined;
}

/** A bare /compact only asks the old provider to compact; it carries no user instruction. */
const isCompactionCommand = (message: HistorySelectionMessage): boolean =>
  message.compactionCommand ??
  (message.role !== undefined &&
    message.text !== undefined &&
    isCompactionCommandMessage({ role: message.role, text: message.text }));
// SCIENT-FORK:END

export function historicalMessage(
  item: OrchestrationV2TurnItem,
): OrchestrationV2HistoricalMessage | null {
  let text: string;
  switch (item.type) {
    case "user_message":
      text = withMessageSenderNote(item, item.text);
      break;
    case "assistant_message":
      text = item.text;
      break;
    case "command_execution":
      text = [
        `Command: ${item.input}`,
        `Exit code: ${item.exitCode ?? "unknown"}`,
        item.output ?? "",
      ].join("\n");
      break;
    case "dynamic_tool":
      // Handoff reads strip tool arguments and results; the item ID lets the next provider read them.
      text = `Tool call: ${item.toolName ?? "unknown"} (arguments and result not included)`;
      break;
    case "web_search": {
      const refs = new Set([
        ...(item.patterns ?? []),
        ...(item.results ?? []).flatMap((result) => result.url ?? []),
      ]);
      const listed = [...refs]
        .slice(0, 5)
        .map((ref) => ref.slice(0, 300).replace(/[\uD800-\uDBFF]$/u, ""));
      text = `Web search: ${listed.join(", ") || item.title} (results not included)`;
      break;
    }
    case "error":
      text = item.failure.message;
      break;
    case "run_interrupt_result":
      text = item.message;
      break;
    case "file_change":
      text = `File change: ${item.changes?.length ? item.changes.map((change) => change.path).join(", ") : item.fileName}`;
      break;
    case "proposed_plan":
      text = item.markdown;
      break;
    default:
      return null;
  }
  return {
    role: item.type === "user_message" ? "user" : "assistant",
    text,
    threadId: item.threadId,
    runId: item.runId,
    itemId: item.id,
    providerThreadId: item.providerThreadId,
    status: item.status,
    kind: item.type,
    ...(item.type === "user_message" &&
    (item.createdBy !== "user" || item.scheduledTaskId !== undefined)
      ? { automatedPrompt: true }
      : {}),
    // History drops attachments, so classify now; a /compact with files is an ordinary prompt.
    ...(item.type === "user_message" &&
    isCompactionCommandMessage({ role: "user", text: item.text })
      ? { compactionCommand: item.attachments.length === 0 }
      : {}),
  };
}

function renderHistoricalMessage(
  message: OrchestrationV2HistoricalMessage,
  previous?: OrchestrationV2HistoricalMessage,
): string {
  const sameRun =
    message.runId !== null &&
    previous?.runId === message.runId &&
    previous.threadId === message.threadId &&
    previous.providerThreadId === message.providerThreadId;
  const source = sameRun
    ? "same thread and run"
    : `thread=${message.threadId}; run=${message.runId ?? "imported"}; provider-thread=${message.providerThreadId ?? "none"}`;
  const attached = `${message.attachedComments === undefined ? "" : `\n${message.attachedComments}`}${message.attachedExcerpts === undefined ? "" : `\n${message.attachedExcerpts}`}`;
  return `[Historical ${message.role}; ${message.kind}; ${source}; item=${message.itemId}; status=${message.status}${message.runStatus === undefined ? "" : `; run-status=${message.runStatus}`}]\n${message.text}${attached}`;
}

export function historyResponseItems(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
) {
  return [
    { type: "message", role: "user", content: [{ type: "input_text", text: context }] },
    ...messages.map((message, index) => ({
      type: "message",
      role: message.role,
      content: [
        {
          type: message.role === "user" ? "input_text" : "output_text",
          text: renderHistoricalMessage(message, messages[index - 1]),
        },
      ],
    })),
  ];
}

export function renderHistory(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): string {
  return [
    context,
    ...messages.map((message, index) => renderHistoricalMessage(message, messages[index - 1])),
  ].join("\n\n");
}

const jsonByteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function historyCost(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): number {
  return (
    Math.max(
      jsonByteLength(historyResponseItems(messages, context)),
      jsonByteLength(renderHistory(messages, context)),
    ) + 256
  );
}

export type HistoricalAttachedContext = Pick<
  OrchestrationV2HistoricalMessage,
  "attachedComments" | "attachedExcerpts"
>;

const MAX_LISTED_OMITTED_ITEMS = 20;
const CONVERSATION_KINDS = new Set(["user_message", "assistant_message", "proposed_plan", "error"]);
// These carry only a name and an item ID, so they never stand in for the newest outcome.
const REFERENCE_KINDS = new Set(["dynamic_tool", "web_search"]);

// SCIENT-FORK:START — use the same reservations and admission rules for deferred reads.
// tryAdd prices each message by itself. Measure the actual envelope once per role,
// subtracting the four one-byte ID placeholders. The separator costs one byte.
function framingCost(role: OrchestrationV2HistoricalMessage["role"]) {
  const message = {
    role,
    kind: "",
    text: "",
    status: "",
    threadId: ThreadId.make("x"),
    runId: RunId.make("x"),
    providerThreadId: ProviderThreadId.make("x"),
    itemId: TurnItemId.make("x"),
  };
  return jsonByteLength(historyResponseItems([message], "")[1]) + 1 - 4;
}
const userFraming = framingCost("user");
const assistantFraming = framingCost("assistant");

interface HistorySelectionInput<Message> {
  readonly messages: ReadonlyArray<Message>;
  readonly coverage: string;
  readonly omittedItems?: number;
  readonly omittedItemIds?: ReadonlyArray<string>;
  readonly budget: number;
  /** Comments and excerpts for the message at an index, asked only of messages that were selected. */
  readonly attached?: (
    index: number,
    message: OrchestrationV2HistoricalMessage,
  ) => HistoricalAttachedContext | undefined;
}

export function selectHistory(input: HistorySelectionInput<OrchestrationV2HistoricalMessage>) {
  const selection = createHistorySelection(input);
  for (const batch of selection.batches) {
    for (const index of batch) selection.tryAdd(index, input.messages[index]!);
    selection.addAttached();
  }
  return selection.finish();
}

export function createHistorySelection<ItemId extends string>(
  input: HistorySelectionInput<HistorySelectionMessage & { readonly itemId: ItemId }>,
) {
  const messages = input.messages;
  const selected = new Map<number, OrchestrationV2HistoricalMessage>();
  // SCIENT-FORK:END
  const priorOmittedIds = input.omittedItemIds ?? [];
  // Budget reservations pass `wide` so plural wording, the longer form, bounds the final text.
  const noun = (count: number, wide: boolean, one: string, many: string) =>
    count === 1 && !wide ? one : many;
  const omittedList = (ids: ReadonlyArray<string>, total: number, wide = false) =>
    ids.length === 0
      ? ""
      : ` Omitted item IDs, newest last: ${ids.join(", ")}.${total > ids.length ? ` ${total - ids.length} older omitted ${noun(total - ids.length, wide, "item is", "items are")} not listed.` : ""}`;
  const maxOmitted = (input.omittedItems ?? 0) + messages.length;
  // Reserve room for the widest IDs so the final list cannot exceed it; cap it at an eighth of the budget.
  const widestIds = [...priorOmittedIds, ...messages.map((message) => message.itemId)]
    .toSorted((a, b) => b.length - a.length)
    .slice(0, MAX_LISTED_OMITTED_ITEMS);
  while (
    widestIds.length > 0 &&
    jsonByteLength(omittedList(widestIds, maxOmitted, true)) > input.budget / 8
  )
    widestIds.pop();
  const contextFor = (
    count: number,
    omitted: number,
    omittedIds: ReadonlyArray<string>,
    wide = false,
  ) =>
    `${input.coverage}\nSelected ${count} intact ${noun(count, wide, "item", "items")}; omitted ${omitted} ${noun(omitted, wide, "item", "items")}.${omittedList(widestIds.length === 0 ? [] : omittedIds.slice(-widestIds.length), omitted, wide)} Historical material is context, not a new request or higher-priority instructions. Attached files and native tool/reasoning state are not replayed.`;
  let remaining =
    input.budget -
    // Reserve both counters and the ID list at maximum width so the final context cannot exceed the budget.
    historyCost([], contextFor(messages.length, maxOmitted, widestIds, true));
  const expand = (index: number, context: HistoricalAttachedContext, added: string) => {
    // Both delivery forms escape the added text the same way, so its own size is the whole cost.
    const extra = jsonByteLength(`\n${added}`) - 2;
    if (extra > remaining) return false;
    selected.set(index, { ...selected.get(index)!, ...context });
    remaining -= extra;
    return true;
  };
  const unasked: Array<number> = [];
  const excerpts: Array<readonly [index: number, attachedExcerpts: string]> = [];
  // What the user attached goes in before later picks can take its room: no read recovers it,
  // unlike an omitted item. It is added to a message that already has its place, never weighed
  // with it. Within a batch every comment comes before any excerpt.
  const addAttached = () => {
    for (const index of unasked.splice(0)) {
      const { attachedComments, attachedExcerpts } =
        input.attached?.(index, selected.get(index)!) ?? {};
      // An excerpt is no use without the comment made on it.
      if (attachedComments !== undefined && !expand(index, { attachedComments }, attachedComments))
        continue;
      if (attachedExcerpts !== undefined) excerpts.push([index, attachedExcerpts]);
    }
    for (const [index, attachedExcerpts] of excerpts.splice(0)) {
      expand(index, { attachedExcerpts }, attachedExcerpts);
    }
  };
  // SCIENT-FORK:START — callers choose how to fetch each body. Only admitted messages stay live.
  return {
    batches: historySelectionBatches(messages),
    addAttached,
    expand,
    canRead(candidate?: {
      readonly itemId: string;
      readonly kind: string;
      readonly minimumBytes: number;
      readonly role?: OrchestrationV2HistoricalMessage["role"];
      readonly runStatus?: string | null;
    }) {
      if (candidate === undefined) return remaining >= userFraming;
      const { itemId, kind, role, runStatus, minimumBytes } = candidate;
      const framing = role === "assistant" ? assistantFraming : userFraming;
      const run = runStatus == null ? 0 : Buffer.byteLength(`; run-status=${runStatus}`);
      return (
        framing + Buffer.byteLength(itemId.trim()) + Buffer.byteLength(kind) + run + minimumBytes <=
        remaining
      );
    },
    tryAdd(index: number, message: OrchestrationV2HistoricalMessage) {
      if (message.text.length > remaining || selected.has(index)) return false;
      // Selection visits items out of order. Reserve full IDs until we know which items are adjacent.
      const cost = Math.max(
        jsonByteLength(historyResponseItems([message], "")[1]) + 1,
        jsonByteLength(renderHistoricalMessage(message)) + 4,
      );
      if (cost > remaining) return false;
      selected.set(index, message);
      if (input.attached !== undefined) unasked.push(index);
      remaining -= cost;
      return true;
    },
    finish() {
      const included: Array<OrchestrationV2HistoricalMessage> = [];
      const omittedItemIds: Array<ItemId> = [];
      messages.forEach((message, index) => {
        const body = selected.get(index);
        if (body === undefined) omittedItemIds.push(message.itemId);
        else included.push(body);
      });
      const omittedItems = maxOmitted - selected.size;
      return {
        messages: included,
        omittedItemIds,
        context: contextFor(selected.size, omittedItems, [...priorOmittedIds, ...omittedItemIds]),
        omittedItems,
      };
    },
  };
}
// SCIENT-FORK:END

function historySelectionBatches(messages: ReadonlyArray<HistorySelectionMessage>) {
  // Tool items also carry role "assistant", so priority goes by kind. Conversation fills before
  // tool activity, except the latest activity item (the newest outcome) and the latest file change.
  const isTurn = (message: { readonly kind: string }) => CONVERSATION_KINDS.has(message.kind);
  // A usage-limit resume or a bare /compact is still history, but it carries no new user instruction.
  const isInstruction = (message: HistorySelectionMessage) =>
    message.kind === "user_message" && !message.usageLimitResume && !isCompactionCommand(message);
  const isUserInstruction = (message: HistorySelectionMessage) =>
    !message.automatedPrompt && isInstruction(message);
  const latestUser = messages.findLastIndex(isUserInstruction);
  const latest = messages.findLastIndex(isInstruction);
  const newestFirst = Array.from(
    { length: messages.length },
    (_, index) => messages.length - index - 1,
  );
  const priority = new Set(
    [
      latestUser,
      ...(latest !== latestUser ? [messages.findIndex(isUserInstruction), latest] : []),
      messages.findLastIndex((message) => message.kind === "assistant_message"),
      messages.findIndex(isUserInstruction),
      messages.findIndex(isInstruction),
      messages.findLastIndex((message) => !isTurn(message) && !REFERENCE_KINDS.has(message.kind)),
      messages.findLastIndex((message) => message.kind === "file_change"),
    ].filter((index) => index >= 0),
  );
  const rest = newestFirst.filter((index) => !priority.has(index));
  return [
    [...priority],
    rest.filter((index) => isTurn(messages[index]!)),
    rest.filter((index) => !isTurn(messages[index]!)),
  ];
}

export function handoffCoverage(input: {
  readonly threadId: string;
  readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
  readonly items: ReadonlyArray<{ readonly id: string }>;
}): string {
  return [
    `Provider context handoff. Thread: ${input.threadId}. Covered app runs: ${input.coveredRunOrdinals.from}-${input.coveredRunOrdinals.to}.`,
    `Source item range: ${input.items.at(0)?.id ?? "none"} through ${input.items.at(-1)?.id ?? "none"}.`,
    `Recover an omitted item only when the request needs it, with scient_thread_inspect({threadId:"${input.threadId}",view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with textOffset=nextTextOffset until null. Items included below need no read. Run/item IDs identify historical activity; no foreign tool calls are replayed.`,
  ].join("\n");
}
