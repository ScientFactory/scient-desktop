import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";

import { ComposerBanner } from "../../components/chat/ComposerBanner";
import { Button } from "../../components/ui/button";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

// The quiet structure: queue rules read no streamed text.
type Projection = ThreadStructure;

/** Most admissions settle well before this, so their row never says "Queuing…". */
const QUEUE_ADMISSION_STATUS_DELAY_MS = 700;

const FAILED_START_NOTICE =
  "The queued message could not start. Retry it, or edit or delete the message.";

/**
 * Scient's additions to upstream's queue control: the failed-start Retry and readable command
 * failures.
 */
export function useScientQueueParts(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projection: Projection | undefined;
  readonly workflow: ThreadQueueWorkflowState | null;
  readonly error: string | null | undefined;
  readonly threadKey: string;
  readonly isBusy: () => boolean;
  readonly setBusyRunId: (runId: RunId | null) => void;
}) {
  const { projection, workflow } = input;
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const m = useMessages();
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const setActionError = (message: string | null) => {
    setErrors((previous) => {
      if (message === null && !previous.has(input.threadKey)) return previous;
      const next = new Map(previous);
      if (message === null) next.delete(input.threadKey);
      else next.set(input.threadKey, message);
      return next;
    });
  };
  const queued = workflow?.queuedRuns ?? [];
  const head = queued[0];

  const held = workflow?.isHeld === true && projection !== undefined ? projection : null;
  const failedHead =
    held !== null &&
    head !== undefined &&
    held.turnItems.some(
      (item) =>
        item.type === "error" &&
        item.runId === head.run.id &&
        item.failure.code === "queued_start_failed",
    );

  // One queue command at a time; a failed command says why instead of failing silently.
  const perform = async (
    runId: RunId,
    action: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    if (input.isBusy()) return;
    input.setBusyRunId(runId);
    setActionError(null);
    const settled = await settlePromise(action);
    const result = settled._tag === "Success" ? settled.value : settled;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setActionError(
        cause instanceof Error
          ? cause.message
          : m(msg("The queued message action failed. Try again.")),
      );
    }
    input.setBusyRunId(null);
  };

  const retry =
    failedHead && workflow?.activeRun === null
      ? () =>
          void perform(head.run.id, () =>
            resume({
              environmentId: input.environmentId,
              input: { threadId: input.threadId, runId: head.run.id },
            }),
          )
      : null;

  return {
    perform,
    setActionError,
    notice: errors.get(input.threadKey) ?? input.error ?? (failedHead ? FAILED_START_NOTICE : null),
    retry,
  };
}

/** The notice row shown above the queued messages. */
export function ScientQueueNotices(props: {
  readonly parts: ReturnType<typeof useScientQueueParts>;
  readonly busy: boolean;
}) {
  const { notice, retry } = props.parts;
  return notice === null ? null : (
    <ComposerBanner.Row role="alert">
      <ComposerBanner.Icon className="text-destructive">
        <CircleAlertIcon />
      </ComposerBanner.Icon>
      <ComposerBanner.Content className="block text-destructive wrap-anywhere">
        {notice}
      </ComposerBanner.Content>
      {retry === null ? null : (
        <ComposerBanner.Actions>
          <Button size="xs" variant="outline" disabled={props.busy} onClick={retry}>
            <T>Retry</T>
          </Button>
        </ComposerBanner.Actions>
      )}
    </ComposerBanner.Row>
  );
}

/** A follow-up the server has not accepted yet says "Queuing…", only if admission is slow. */
export function QueueAdmissionStatus(props: {
  readonly messageId: string;
  readonly accepted: boolean;
}) {
  const status = useDelayedStatus(
    props.messageId,
    props.accepted ? null : "Queuing…",
    QUEUE_ADMISSION_STATUS_DELAY_MS,
  );
  return status === null ? null : (
    <span role="status" className="shrink-0 text-muted-foreground">
      {status}
    </span>
  );
}
