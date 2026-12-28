import type { AnalysisRunSnapshot } from "@t3tools/contracts/scientAnalysis";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { MessageResolver } from "~/i18n/messages";
import { analysisEnvironment } from "~/state/analysis";
import { useAtomCommand } from "~/state/use-atom-command";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import {
  analysisOperationReason,
  isTerminalAnalysisRunStatus,
} from "../analysis/analysisRunUiState";

export interface ComputeBatchCancelInput {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly runId: AnalysisRunSnapshot["receipt"]["runId"];
  readonly waitForExit?: boolean;
}

/**
 * Tab-close cancellation stays available without mounting result renderers. Compute's own
 * surfaces pass the English resolver; a chat closing their tabs reports in the app language.
 */
export function useCancelComputeBatchRun(resolve: MessageResolver) {
  const cancelRun = useAtomCommand(analysisEnvironment.cancelRun, { reportFailure: false });
  return async ({
    environmentId,
    cwd,
    runId,
    waitForExit,
  }: ComputeBatchCancelInput): Promise<boolean> => {
    const result = await cancelRun({
      environmentId,
      input: { cwd, runId, ...(waitForExit ? { waitForExit: true } : {}) },
    });
    if (result._tag === "Success")
      return (
        !waitForExit ||
        (result.value.receipt.runId === runId &&
          isTerminalAnalysisRunStatus(result.value.receipt.status))
      );
    if (!isAtomCommandInterrupted(result)) {
      // A run the server never admitted has nothing to stop, so it cannot hold a tab open.
      const reason = analysisOperationReason(result);
      if (reason === "run-not-found" || reason === "project-not-initialized") return true;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: resolve(msg("Unable to stop batch run")),
          description:
            error instanceof Error
              ? error.message
              : resolve(msg("Shutdown could not be confirmed.")),
        }),
      );
    }
    return false;
  };
}
