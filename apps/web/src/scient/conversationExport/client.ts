import {
  exportEnvironmentConversation,
  prepareEnvironmentConversationExport,
  prepareEnvironmentConversationWordDiagrams,
} from "@t3tools/client-runtime/state/scient-conversation-export";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScientConversationExportRequest } from "@t3tools/contracts/scientConversationExport";

import { runtime } from "../../lib/runtime";
import { readPreparedConnection } from "../../state/session";

function prepared(environmentId: EnvironmentId) {
  const connection = readPreparedConnection(environmentId);
  if (connection === null) throw new Error("The conversation's environment is not connected.");
  return connection;
}

// Async so a disconnected environment rejects the promise instead of throwing
// synchronously past the caller's rejection handler.
export async function prepareConversationExport(environmentId: EnvironmentId, threadId: ThreadId) {
  return runtime.runPromise(
    prepareEnvironmentConversationExport({ prepared: prepared(environmentId), threadId }),
  );
}

export async function exportConversation(
  environmentId: EnvironmentId,
  request: ScientConversationExportRequest,
) {
  return runtime.runPromise(
    exportEnvironmentConversation({ prepared: prepared(environmentId), request }),
  );
}

export async function prepareConversationWordDiagrams(
  environmentId: EnvironmentId,
  request: ScientConversationExportRequest,
) {
  return runtime.runPromise(
    prepareEnvironmentConversationWordDiagrams({ prepared: prepared(environmentId), request }),
  );
}

/** The absolute URL of a produced export file on its environment. */
export function exportFileUrl(environmentId: EnvironmentId, relativeUrl: string): string | null {
  return resolveAssetUrl(prepared(environmentId).httpBaseUrl, relativeUrl);
}
