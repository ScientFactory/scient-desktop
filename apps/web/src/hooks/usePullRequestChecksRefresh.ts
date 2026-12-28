import { pullRequestChecksRefreshIntervalMs } from "@t3tools/client-runtime/pull-request-checks";
import type { PullRequestCheck } from "@t3tools/contracts/pullRequest";

import { useLiveRefresh } from "./useLiveRefresh";

export function usePullRequestChecksRefresh(input: {
  refresh: (() => void) | null;
  enabled: boolean;
  key: string;
  checks: ReadonlyArray<PullRequestCheck>;
}) {
  useLiveRefresh(input.refresh, {
    key: input.key,
    enabled: input.enabled,
    intervalMs: pullRequestChecksRefreshIntervalMs(
      // SCIENT-FORK:START — Legacy wire status stays pending for terminal warnings.
      input.checks.map((check) =>
        check.outcome === "warning" ? { ...check, status: "neutral" as const } : check,
      ),
      // SCIENT-FORK:END
    ),
  });
}
