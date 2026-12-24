import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T } from "gt-react";
import { useState } from "react";

import { Checkbox } from "~/components/ui/checkbox";
import { useThreadShell } from "~/state/entities";
import { type EnvironmentQueryView, useEnvironmentQuery } from "~/state/query";
import { threadHandoffEnvironment } from "~/state/threadHandoff";
import { type HandoffDestinations, resolveConversationOnlyMove } from "./conversationOnlyMove";

/**
 * Scient: lets the user move only a thread's conversation from the move dialog, leaving its
 * files, uncommitted edits and branches on this machine. While ticked, the dialog lists where
 * the conversation alone can go and the move sends `conversationOnly`.
 */
export function useConversationOnlyMove<WithCode extends EnvironmentQueryView<HandoffDestinations>>(
  threadRef: ScopedThreadRef,
  withCode: WithCode,
) {
  const handoff = useThreadShell(threadRef)?.handoff;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const { offered, checked, active } = resolveConversationOnlyMove({
    withCode: withCode.data,
    chosen,
    handoff,
  });
  const alone = useEnvironmentQuery(
    active
      ? threadHandoffEnvironment.options({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, conversationOnly: true },
        })
      : null,
  );
  return {
    active,
    targets: active ? alone : withCode,
    startInput: active ? ({ conversationOnly: true } as const) : {},
    choice: offered ? (
      <label className="flex items-start gap-2.5 text-sm">
        <Checkbox
          className="mt-0.5"
          checked={checked}
          onCheckedChange={(next) => setChosen(next)}
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">
            <T>Move conversation only</T>
          </span>
          <span className="text-muted-foreground text-xs">
            <T>Files, edits and branches stay on this machine.</T>
          </span>
        </span>
      </label>
    ) : null,
  };
}
