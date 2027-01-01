// oxlint-disable effecttsgo/node-builtin-import -- Only the short-lived reader opens these local indexes.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import type { CodeSourceAvailability } from "@t3tools/contracts/scient/accounts";

export function checkCodeIndex(
  locate: () => string | undefined,
  table: "message" | "messages",
): CodeSourceAvailability["messages"] {
  try {
    const path = locate();
    if (!path) return "missing";
    // SQLite can collapse both missing and denied into SQLITE_CANTOPEN. Check
    // the OS error first. An empty but readable table is a working source.
    NodeFS.closeSync(NodeFS.openSync(path, "r"));
    const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
    try {
      db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get();
      return "ready";
    } finally {
      db.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return "missing";
    if (code === "EPERM" || code === "EACCES") return "denied";
    return "unknown";
  }
}
