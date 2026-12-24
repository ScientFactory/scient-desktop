import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadHandoff } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { resolveConversationOnlyMove } from "./conversationOnlyMove";

const environmentId = EnvironmentId.make("environment-box");
const option = { environmentId, label: "Box", projectId: null, reason: null };
const echoed = { options: [option], conversationOnly: false };

const failedMove = (conversationOnly: boolean): OrchestrationV2ThreadHandoff => ({
  state: "failed",
  handoffId: "move-1",
  environmentId,
  label: "Box",
  lastError: "Tracked repository lib has uncommitted changes.",
  ...(conversationOnly ? { conversationOnly: true as const } : {}),
});

describe("resolveConversationOnlyMove", () => {
  it("never offers or sends the choice to a server that does not echo it", () => {
    const older = { options: [option] };
    expect(
      resolveConversationOnlyMove({ withCode: older, chosen: true, handoff: failedMove(true) }),
    ).toMatchObject({ offered: false, active: false });
    expect(
      resolveConversationOnlyMove({ withCode: null, chosen: true, handoff: undefined }).active,
    ).toBe(false);
  });

  it("moves the code unless the user ticks it", () => {
    expect(
      resolveConversationOnlyMove({ withCode: echoed, chosen: null, handoff: undefined }),
    ).toEqual({ offered: true, checked: false, active: false });
    expect(
      resolveConversationOnlyMove({ withCode: echoed, chosen: null, handoff: failedMove(false) })
        .active,
    ).toBe(false);
    expect(
      resolveConversationOnlyMove({ withCode: echoed, chosen: true, handoff: undefined }).active,
    ).toBe(true);
  });

  it("starts Try again from the failed move's choice, which the user can change", () => {
    expect(
      resolveConversationOnlyMove({ withCode: echoed, chosen: null, handoff: failedMove(true) })
        .active,
    ).toBe(true);
    expect(
      resolveConversationOnlyMove({ withCode: echoed, chosen: false, handoff: failedMove(true) })
        .active,
    ).toBe(false);
  });
});
