import {
  idleCompactionOf,
  isCompactionCommandMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { ANALYTICS_EFFORTS } from "@scientfactory/analytics";
import { rememberBounded } from "./BoundedMap.ts";

export function selectedEffort(selection: OrchestrationV2Run["modelSelection"]) {
  // OpenCode also allows arbitrary, user-defined variants.
  const effort =
    getModelSelectionStringOptionValue(selection, "reasoningEffort") ??
    getModelSelectionStringOptionValue(selection, "effort") ??
    getModelSelectionStringOptionValue(selection, "thinking") ??
    getModelSelectionStringOptionValue(selection, "reasoning") ??
    getModelSelectionStringOptionValue(selection, "reasoning_effort") ??
    getModelSelectionStringOptionValue(selection, "thinkingLevel") ??
    getModelSelectionStringOptionValue(selection, "thinking_level") ??
    getModelSelectionStringOptionValue(selection, "thought_level") ??
    getModelSelectionStringOptionValue(selection, "variant");
  return effort !== undefined && ANALYTICS_EFFORTS.includes(effort) ? effort : undefined;
}

function fill(
  usage: { usedTokens: number; maxTokens?: number | null | undefined } | null | undefined,
) {
  if (!usage?.maxTokens) return undefined;
  const ratio = usage.usedTokens / usage.maxTokens;
  return ratio < 0.5
    ? "under-half"
    : ratio < 0.8
      ? "50-79"
      : ratio < 0.9
        ? "80-89"
        : ratio < 1
          ? "90-99"
          : "full";
}

type Prompt = { actor: "user" | "automated"; command?: "manual" | "idle" | "automated" };
type Handoff = { strategy: string; delivery: string };
type Facts = {
  transfers: Map<string, Handoff>;
  compactions: Map<
    string,
    { status: string; node: string | null; root: string | null | undefined; owned: boolean }
  >;
  native?: boolean;
  transferFailed?: boolean;
  sourceProvider?: string;
  forkAt?: number;
  startedRoot?: string | null;
  contextBefore?: string;
  contextLast?: string;
  effort?: string;
};
const single = (values: string[]) => (new Set(values).size > 1 ? "multiple" : values[0]);

// No message, summary, error text, provider identifiers or history buffers in this ledger.
// A handoff can be prepared before run.created, then offered to a later run on retry.
export function conversationAnalytics() {
  const prompts = new Map<string, Prompt>();
  const facts = new Map<string, Facts>();
  const usage = new Map<string, { instance: string; level: string }>();
  // Some adapters commit a distinct item node before the item, others right after it.
  const owners = new Map<string, string>();
  function forRun(id: string): Facts {
    const known = facts.get(id);
    if (known) return known;
    const value: Facts = { transfers: new Map(), compactions: new Map() };
    rememberBounded(facts, id, value, 1000);
    return value;
  }
  function observe(
    entry: OrchestrationV2DomainEvent,
    root: string | null | undefined,
    sourceProvider?: string,
    forkAt?: number,
  ) {
    switch (entry.type) {
      case "message.updated": {
        const message = entry.payload;
        if (message.role !== "user") return;
        const actor =
          message.createdBy === "user" &&
          !message.scheduledTaskId &&
          !message.delegatedCompletion &&
          !message.idleCompaction
            ? "user"
            : "automated";
        const command = !isCompactionCommandMessage(message)
          ? undefined
          : idleCompactionOf(message)
            ? "idle"
            : actor === "user"
              ? "manual"
              : "automated";
        rememberBounded(prompts, message.id, { actor, ...(command ? { command } : {}) }, 2000);
        break;
      }
      case "provider-thread.updated": {
        const current = fill(entry.payload.contextUsage);
        if (current)
          rememberBounded(
            usage,
            entry.payload.id,
            { instance: entry.payload.providerInstanceId, level: current },
            1000,
          );
        else usage.delete(entry.payload.id);
        break;
      }
      case "run.created":
      case "run.updated": {
        const run = entry.payload;
        if (run.status === "running" && forRun(run.id).startedRoot !== run.rootNodeId) {
          const state = forRun(run.id);
          state.startedRoot = run.rootNodeId;
          delete state.contextBefore;
          delete state.contextLast;
          delete state.effort;
          const before = run.providerThreadId && usage.get(run.providerThreadId);
          if (before && before.instance === run.providerInstanceId)
            state.contextBefore = before.level;
        }
        break;
      }
      case "provider-turn.updated": {
        const turn = entry.payload;
        if (!entry.runId || !root || turn.nodeId !== root) return;
        const state = forRun(entry.runId);
        const current = fill(turn.tokenUsage);
        if (current) state.contextLast = current;
        if (
          turn.observedEffort &&
          (turn.observedEffort === "persistent" || ANALYTICS_EFFORTS.includes(turn.observedEffort))
        )
          state.effort = single([...(state.effort ? [state.effort] : []), turn.observedEffort])!;
        break;
      }
      case "node.updated": {
        const node = entry.payload;
        if (node.runId && node.kind !== "subagent" && node.parentNodeId === node.rootNodeId) {
          rememberBounded(owners, node.id, node.rootNodeId, 4096);
          const state = facts.get(node.runId);
          if (state)
            for (const item of state.compactions.values()) {
              if (item.node === node.id && item.root === node.rootNodeId) item.owned = true;
            }
        }
        break;
      }
      case "turn-item.updated": {
        const item = entry.payload;
        if (item.type !== "compaction" || !item.runId) return;
        const owned =
          item.nodeId === null ||
          item.nodeId === root ||
          (!!root && owners.get(item.nodeId) === root);
        rememberBounded(
          forRun(item.runId).compactions,
          item.id,
          { status: item.status, node: item.nodeId, root, owned },
          64,
        );
        break;
      }
      case "context-transfer.created":
      case "context-transfer.updated": {
        const t = entry.payload;
        if (
          !t.targetRunId ||
          t.targetThreadId !== entry.threadId ||
          (t.type !== "fork" && t.type !== "provider_handoff" && t.type !== "merge_back")
        )
          return;
        const state = forRun(t.targetRunId);
        if (sourceProvider && t.type !== "merge_back") state.sourceProvider = sourceProvider;
        if (t.type === "fork" && forkAt !== undefined) state.forkAt = forkAt;
        if (t.status === "consumed" && t.resolution?.strategy === "native_fork")
          state.native = true;
        if (t.status === "failed") state.transferFailed = true;
        break;
      }
      case "context-handoff.updated": {
        const h = entry.payload;
        const id = entry.runId ?? h.targetRunId;
        if (h.threadId !== entry.threadId) return;
        // A copy or restored record may carry delivery from a different run.
        if (h.delivery && h.delivery.runId !== id) return;
        const state = forRun(id);
        if (!h.delivery && (h.status === "superseded" || h.targetRunId !== id)) {
          state.transfers.delete(h.id);
          return;
        }
        const delivery =
          h.status === "failed"
            ? "failed"
            : (h.delivery?.status ?? (h.status === "ready" ? "ready" : "planned"));
        rememberBounded(state.transfers, h.id, { strategy: h.strategy, delivery }, 32);
        break;
      }
    }
  }
  function finish(run: OrchestrationV2Run) {
    const state = facts.get(run.id);
    facts.delete(run.id);
    const prompt = prompts.get(run.userMessageId);
    prompts.delete(run.userMessageId);
    const initiator = run.restartContinuationOfRunId ? "automated" : prompt?.actor;
    const transfers = [...(state?.transfers.values() ?? [])];
    if (state?.native) transfers.push({ strategy: "native_fork", delivery: "native" });
    const strategy = single(transfers.map((t) => t.strategy));
    const delivery =
      single(transfers.map((t) => t.delivery)) ?? (state?.transferFailed ? "failed" : undefined);
    const items = [...(state?.compactions.values() ?? [])]
      .filter((item) => item.owned)
      .map((item) => item.status);
    const mode = prompt?.command ?? (items.length ? (prompt ? "provider" : "unknown") : undefined);
    const status = single(items) ?? (mode ? "unobserved" : undefined);
    const effort = selectedEffort(run.modelSelection);
    return {
      ...(initiator && { initiator }),
      ...(mode && { compactMode: mode, compactStatus: status, compactItems: items.length }),
      ...(strategy && { handoffStrategy: strategy }),
      ...(delivery && { handoffDelivery: delivery }),
      ...(state?.sourceProvider && { sourceProvider: state.sourceProvider }),
      ...(state?.forkAt && { forkAt: state.forkAt }),
      ...(state?.contextBefore && { contextBefore: state.contextBefore }),
      ...(state?.contextLast && { contextLast: state.contextLast }),
      ...(effort && { selectedEffort: effort }),
      ...(state?.effort && { observedEffort: state.effort }),
    };
  }
  return {
    observe,
    finish,
    clear() {
      prompts.clear();
      facts.clear();
      usage.clear();
      owners.clear();
    },
  };
}

export function contextFailure(code: string | undefined, message: string | undefined) {
  if (code === "context-overflow" || code === "contextWindowExceeded" || code === "prompt_too_long")
    return "code";
  // Some adapters return a generic status for context exhaustion. Keep this weaker evidence separate.
  if (
    message &&
    /\b(?:context_length_exceeded|maximum context length is [0-9,]+ tokens|context (?:window|length|limit) (?:is (?:full|exceeded)|exceeded|has been exceeded)|(?:exceeds?|exceeded) (?:the )?(?:model's |maximum |available )?context (?:length|window|limit)|(?:prompt|conversation) (?:is )?too long|input token count.{0,64}exceeds the maximum number of tokens allowed)\b/i.test(
      message.slice(0, 2048),
    )
  )
    return "message";
  return undefined;
}
