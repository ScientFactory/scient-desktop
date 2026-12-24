// oxlint-disable effecttsgo/node-builtin-import -- one read-only lookup in the local analytics worker's SQLite outbox.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { FeedbackInstallationId } from "@t3tools/contracts/scient/feedback";
import * as Schema from "effect/Schema";

const isInstallationId = Schema.is(FeedbackInstallationId);

/** Only the analytics worker creates this ID. Feedback must also work before it starts. */
export function feedbackInstallationId(stateDir: string, enabled: boolean): string | undefined {
  if (!enabled) return undefined;
  try {
    const db = new NodeSqlite.DatabaseSync(NodePath.join(stateDir, "analytics", "outbox.sqlite"), {
      readOnly: true,
    });
    try {
      const id = db
        .prepare("SELECT value FROM analytics_meta WHERE key = 'installation_id'")
        .get()?.value;
      return isInstallationId(id) ? id : undefined;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}
