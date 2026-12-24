import type { ServerProviderSlashCommand } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { OmpRpcClient } from "effect-omp-rpc/client";
import type { OmpRpcError } from "effect-omp-rpc/errors";

/** Scient Agent's plan mode; the agent's own `/plan` is a terminal command. */
export const OMP_PLAN_SLASH_COMMAND: ServerProviderSlashCommand = {
  name: "plan",
  description: "Have Scient Agent plan, and approve the plan before it changes anything",
  input: { hint: "What to plan, or off" },
};

export type OmpPlanCommand =
  | { readonly type: "enter"; readonly task: string }
  | { readonly type: "exit" };

/** Reads a `/plan` message: what to plan (possibly nothing yet), or `off`. */
export const parseOmpPlanCommand = (text: string): OmpPlanCommand | null => {
  const match = /^\/plan(?:\s+([\s\S]*))?$/u.exec(text.trim());
  if (match === null) return null;
  const task = (match[1] ?? "").trim();
  return /^(?:off|exit|stop)$/iu.test(task) ? { type: "exit" } : { type: "enter", task };
};

// The agent sends the plan it proposes as a top-level frame the client projects as `raw`.
const PlanProposed = Schema.Struct({
  type: Schema.Literal("plan_proposed"),
  raw: Schema.Struct({ markdown: Schema.String }),
});
const decodePlanProposed = Schema.decodeUnknownOption(PlanProposed);

/** The markdown of a plan the agent proposed, or undefined for any other event. */
export const ompProposedPlan = (event: unknown): string | undefined =>
  Option.getOrUndefined(Option.map(decodePlanProposed(event), (frame) => frame.raw.markdown));

// The agent reports each time plan mode turns on or off, including after an approval.
const PlanUpdated = Schema.Struct({
  type: Schema.Literal("plan_updated"),
  raw: Schema.Struct({ enabled: Schema.Boolean }),
});
const decodePlanUpdated = Schema.decodeUnknownOption(PlanUpdated);

/** Whether plan mode is now on, or undefined for any other event. */
export const ompPlanMode = (event: unknown): boolean | undefined =>
  Option.getOrUndefined(Option.map(decodePlanUpdated(event), (frame) => frame.raw.enabled));

const UNSUPPORTED = /unknown command/iu;

/**
 * Applies a `/plan` command and returns what to tell the user: plan mode is off, it is on with
 * nothing to plan yet, or why it could not change. No answer with a task: plan mode is on and the
 * caller sends the task as the prompt. `refused` means plan mode certainly did not change.
 */
export const applyOmpPlanCommand = (
  client: Pick<OmpRpcClient, "command">,
  command: OmpPlanCommand,
  redact: (text: string) => string,
): Effect.Effect<{ readonly answer: string | undefined; readonly refused: boolean }, OmpRpcError> =>
  client.command({ type: "plan", op: command.type }).pipe(
    Effect.as({
      refused: false,
      answer:
        command.type === "exit"
          ? "Plan mode is off."
          : command.task === ""
            ? "Plan mode is on. Describe what to plan; Scient Agent proposes a plan and waits for your approval before it changes anything."
            : undefined,
    }),
    Effect.catchTags({
      OmpRpcCommandError: (refusal) =>
        Effect.succeed({
          refused: refusal.code !== "timeout",
          answer: UNSUPPORTED.test(refusal.detail)
            ? "This Scient Agent version cannot plan. Update Scient Agent to use /plan."
            : redact(refusal.detail),
        }),
    }),
  );
