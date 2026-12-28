import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { expect, it } from "@effect/vitest";

import * as PeerForwarding from "./PeerForwarding.ts";

const refusedRead = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

// Scient names the read scient_thread_inspect, so an older Scient peer's refusal must match that name.
it("recognizes only a validation refusal of beforePosition", () => {
  const cases: Array<[OrchestratorMcpFailure, boolean]> = [
    [
      refusedRead(
        `Invalid parameters for tool 'scient_thread_inspect': Unknown argument "beforePosition". Accepted arguments: limit, view.`,
      ),
      true,
    ],
    [
      refusedRead(
        `Invalid parameters for tool 'scient_thread_inspect': Unknown arguments "runLimit", "beforePosition". Accepted arguments: limit.`,
      ),
      true,
    ],
    [
      refusedRead(`Invalid parameters for tool 'scient_thread_inspect': Unknown argument "limit".`),
      false,
    ],
    // A thread id can carry the same words; only the refusal's code and prefix count.
    [
      new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: `Thread Unknown argument "beforePosition". Accepted arguments: x. is no longer available.`,
      }),
      false,
    ],
  ];
  for (const [failure, expected] of cases) {
    expect(PeerForwarding.refusesBeforePosition(failure)).toBe(expected);
  }
});
