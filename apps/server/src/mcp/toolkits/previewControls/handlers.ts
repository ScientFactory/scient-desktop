import { scientInvocationForMcp } from "../../ScientMcpInvocation.ts";
import * as Effect from "effect/Effect";
import * as Preview from "../../../preview/Manager.ts";
import { requireThreadMcpCapability } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { PreviewControlsToolkit } from "./tools.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
// SCIENT-FORK:START — agent-asked closes
import { AGENT_CLOSE_INPUT } from "../../../scient/browser/agentClose.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Accounts: hide and protect tabs in profiles this session may not see.
import {
  persistentOpen,
  type PersistentOpen,
} from "../../../scient/accounts/agent/persistentOpen.ts";
import {
  authorizePreviewTab,
  hiddenSessionRefusal,
  profileUnavailable,
  visiblePreviewSessions,
  withPreviewAccounts,
} from "../../../scient/accounts/agent/previewProfileAccess.ts";
import type { AccountsError } from "@t3tools/contracts/scient/accounts";
import type {
  PreviewAutomationError,
  PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";

/** The sessions this agent session may see (its profiles, no sign-in under way); all without Accounts. */
const visibleSessions = (sessions: ReadonlyArray<PreviewSessionSnapshot>) =>
  withPreviewAccounts(Effect.succeed(sessions), (scope) => visiblePreviewSessions(scope, sessions));
// SCIENT-FORK:END

const access = Effect.gen(function* () {
  const scope = yield* requireThreadMcpCapability("preview");
  return { scope, manager: yield* Preview.PreviewManager };
});
export const layer = McpToolAccess.toLayer(PreviewControlsToolkit, {
  scient_preview_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, manager } = yield* access;
      const result = yield* manager.list({ threadId: scope.thread.threadId });
      // SCIENT-FORK:START — Scient Accounts: list only tabs in profiles this session may see.
      const sessions = yield* visibleSessions(result.sessions);
      // SCIENT-FORK:END
      const start = input.cursor ?? 0;
      const end = start + (input.limit ?? 20);
      return {
        ...result,
        sessions: sessions.slice(start, end),
        nextCursor: end < sessions.length ? end : null,
      };
    }),
  ),
  scient_preview_close: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, manager } = yield* access;
      // SCIENT-FORK:START — Chrome loans live outside the manager. Check access before closing.
      if (input.tabId.startsWith("chrome:")) {
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        const request = { scope: scientInvocationForMcp(scope), tabId: input.tabId, input: {} };
        const denied: Effect.Effect<void, AccountsError | PreviewAutomationError> =
          Effect.fail(profileUnavailable());
        yield* withPreviewAccounts(denied, (accountScope) =>
          Effect.gen(function* () {
            const status = yield* broker.invoke<PreviewAutomationStatus>({
              ...request,
              operation: "status",
            });
            yield* authorizePreviewTab(accountScope, status, input.tabId);
            yield* broker.invoke({ ...request, operation: "close" });
          }),
        );
        return {};
      }
      // SCIENT-FORK:END
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      // SCIENT-FORK:START — Scient Accounts: refuse closing a tab in a profile this session may not see.
      const target = sessions.find((session) => session.tabId === input.tabId);
      const persistent = yield* withPreviewAccounts(Effect.succeed<PersistentOpen>({}), (session) =>
        Effect.gen(function* () {
          if (!target) return {};
          if ((yield* visiblePreviewSessions(session, [target])).length === 0)
            return yield* yield* hiddenSessionRefusal(session, target);
          const binding = yield* persistentOpen(session, target.profileId);
          if (binding.scientPersistentKey && target.runtime !== "server")
            return yield* profileUnavailable();
          return binding;
        }),
      );
      // SCIENT-FORK:END
      if (target?.runtime === "server") {
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        yield* broker.invoke({
          scope: scientInvocationForMcp(scope),
          operation: "close",
          // SCIENT-FORK:START — Check that a background task owns this exact profile store. The
          // agent asked, so it may close a tab of the thread that isn't its own.
          input: { ...persistent, ...AGENT_CLOSE_INPUT },
          // SCIENT-FORK:END
          tabId: input.tabId,
        });
        return {};
      }
      yield* manager
        .close({ threadId: scope.thread.threadId, tabId: input.tabId })
        .pipe(Effect.mapError(unavailable));
      return {};
    }),
  ),
});
