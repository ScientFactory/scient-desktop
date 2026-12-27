import type { OrchestrationV2ProviderLoop } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Loop mode (Oh My Pi 19.8.14): the agent sends itself a prompt again after each reply, inside
 * the turn that started the loop. A loop left without a prompt takes the next message of any kind,
 * Scient's own included, so here a loop runs or is off; see docs/internals/scient-providers.md.
 */

const Count = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const AgentLoop = Schema.Struct({
  state: Schema.Literals(["waiting", "running", "paused"]),
  limit: Schema.optional(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("iterations"), remaining: Count }),
      Schema.Struct({ kind: Schema.Literal("duration"), deadlineMs: Schema.Finite }),
    ]),
  ),
  condition: Schema.optional(Schema.Struct({ command: Schema.String, until: Schema.Boolean })),
});
type AgentLoop = typeof AgentLoop.Type;
// The client does not know this frame, so it arrives whole under `raw`.
const LoopUpdated = Schema.Struct({
  type: Schema.Literal("loop_updated"),
  raw: Schema.Struct({ loop: Schema.NullOr(AgentLoop) }),
});
const decodeLoopUpdated = Schema.decodeUnknownOption(LoopUpdated);

const providerLoop = (loop: AgentLoop): OrchestrationV2ProviderLoop => {
  // A deadline outside the range of dates is left out; the loop still shows.
  const endsAt =
    loop.limit?.kind === "duration"
      ? Option.getOrUndefined(Option.map(DateTime.make(loop.limit.deadlineMs), DateTime.formatIso))
      : undefined;
  return {
    ...(loop.limit?.kind === "iterations" ? { remaining: Math.trunc(loop.limit.remaining) } : {}),
    ...(endsAt === undefined ? {} : { endsAt }),
    ...(loop.condition === undefined ? {} : { condition: loop.condition }),
  };
};

/** The command that ends a loop whatever its state; it never turns one on. */
export const OMP_LOOP_OFF_COMMAND = "/loop off";

/** Told to the user when a loop ended because it had no prompt to repeat. */
export const OMP_LOOP_NEEDS_PROMPT =
  "The loop had no prompt to repeat, so it ended. Give the prompt on the same line, as in /loop 5 run the tests and fix what fails.";

/**
 * The agent's answer to a loop turning on or off. The chip shows a running loop, and Scient says
 * itself why it ended one, so these lines would only repeat or contradict that.
 */
export const isOmpLoopSwitchOutput = (output: string): boolean =>
  /^Loop mode (?:enabled|disabled)\.$/u.test(output.trim());

/**
 * Whether the agent's own state (`get_state.loop`) has a loop on without a prompt. Any loop that is
 * not running counts, so a state Scient does not know cannot take a message either.
 */
export const ompLoopNeedsPrompt = (loop: unknown): boolean =>
  typeof loop === "object" && loop !== null && (loop as { state?: unknown }).state !== "running";

/** How long the agent has to end a loop and confirm it before a message is held back. */
export const OMP_LOOP_END_WAIT = "10 seconds";

/** Whether a `loop_updated` frame leaves a loop running: its prompt will be sent again. */
export const ompLoopRuns = (event: unknown): boolean =>
  Option.getOrUndefined(decodeLoopUpdated(event))?.raw.loop?.state === "running";

/** What to show when the agent sends the loop prompt again. */
const ompLoopRepeatNotice = (loop: OrchestrationV2ProviderLoop): string => {
  if (loop.remaining === undefined) return "Loop: sent the prompt again.";
  if (loop.remaining === 0) return "Loop: sent the prompt again, for the last time.";
  return `Loop: sent the prompt again, ${loop.remaining} more to go.`;
};

/** The agent's own closing words, which name its terminal mode. */
const AGENT_ENDINGS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Loop limit reached\. Loop mode disabled\.$/u, "Loop ended: it reached its limit."],
  [/^Loop time limit reached\. Loop mode disabled\.$/u, "Loop ended: it reached its time limit."],
  [/^Loop mode disabled: the session changed\.$/u, "Loop ended: the conversation changed."],
];
/** Any other reason the agent gives for ending a loop: "Loop mode disabled: <reason>". */
const AGENT_ENDING_REASON = /^Loop mode disabled: /u;

/** A loop notice in Scient's words; any other text stays as the agent wrote it. */
export const ompLoopNotice = (message: string): string => {
  const text = message.trim();
  for (const [pattern, own] of AGENT_ENDINGS) if (pattern.test(text)) return own;
  if (AGENT_ENDING_REASON.test(text)) return text.replace(AGENT_ENDING_REASON, "Loop ended: ");
  return text.replace(/\s*Loop mode disabled\.$/u, " The loop ended.");
};

export interface OmpLoopStep {
  /** The loop the thread shows from now on; absent when that does not change. */
  readonly loop?: OrchestrationV2ProviderLoop | null;
  /** The agent sent the loop prompt again; the text to show for it. */
  readonly repeated?: string;
  /** The loop cannot go on by itself: end it, and tell the user this when it is set. */
  readonly end?: { readonly notice?: string };
}

/** Follows one agent process's loop from its `loop_updated` frames. */
export class OmpLoopTracker {
  #state: "off" | AgentLoop["state"] = "off";
  #shown: OrchestrationV2ProviderLoop | null = null;

  /** The loop the thread should show. */
  get shown(): OrchestrationV2ProviderLoop | null {
    return this.#shown;
  }

  /** What a frame changes, or undefined when it is not a loop frame. */
  observe(event: unknown): OmpLoopStep | undefined {
    const update = Option.getOrUndefined(decodeLoopUpdated(event));
    if (update === undefined) return undefined;
    const loop = update.raw.loop;
    const previous = this.#state;
    this.#state = loop?.state ?? "off";
    if (loop === null) return this.#show(null);
    switch (loop.state) {
      // Between `/loop` and its prompt reaching the agent; a turn that ends here ends the loop.
      case "waiting":
        return {};
      case "running": {
        const shown = providerLoop(loop);
        return {
          ...this.#show(shown),
          ...(previous === "running" ? { repeated: ompLoopRepeatNotice(shown) } : {}),
        };
      }
      case "paused":
        return { ...this.#show(null), end: {} };
    }
  }

  /** A loop is on without a prompt: it would take the next message of any kind as its own. */
  get armed(): boolean {
    return this.#state === "waiting" || this.#state === "paused";
  }

  /** The agent confirmed the loop is off. */
  ended(): void {
    this.#state = "off";
    this.#shown = null;
  }

  /** A turn ended: a loop still waiting for its prompt would take the next message of any kind. */
  turnEnded(): OmpLoopStep | undefined {
    return this.#state === "waiting" ? { end: { notice: OMP_LOOP_NEEDS_PROMPT } } : undefined;
  }

  #show(loop: OrchestrationV2ProviderLoop | null): OmpLoopStep {
    this.#shown = loop;
    return { loop };
  }
}
