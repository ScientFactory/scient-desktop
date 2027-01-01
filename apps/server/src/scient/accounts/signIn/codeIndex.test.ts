// oxlint-disable effecttsgo/node-builtin-import -- Synthetic local indexes only.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { checkCodeIndex } from "./codeIndex.ts";
import { mailStatus } from "./mailCodes.ts";
import { messagesStatus } from "./messageCodes.ts";

it.each([
  ["ENOENT", "missing"],
  ["EPERM", "denied"],
  ["EACCES", "denied"],
  ["EIO", "unknown"],
])("classifies %s during index discovery", (code, state) => {
  expect(
    checkCodeIndex(() => {
      throw Object.assign(new Error("private"), { code });
    }, "message"),
  ).toBe(state);
});
it("distinguishes absent, malformed and empty Messages and Mail databases", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "code-index-"));
  try {
    const folder = NodePath.join(root, "V10", "MailData");
    NodeFS.mkdirSync(folder, { recursive: true });
    const sms = NodePath.join(root, "chat.db");
    const mail = NodePath.join(folder, "Envelope Index");
    const statuses = () => [messagesStatus(sms), mailStatus(root)];
    expect(statuses()).toEqual(["missing", "missing"]);
    for (const db of [sms, mail]) NodeFS.writeFileSync(db, "invalid");
    expect(statuses()).toEqual(["unknown", "unknown"]);
    for (const [file, table] of [
      [sms, "message"],
      [mail, "messages"],
    ] as const) {
      NodeFS.unlinkSync(file);
      const db = new NodeSqlite.DatabaseSync(file);
      db.exec("CREATE TABLE " + table + "(text TEXT)");
      db.close();
    }
    expect(statuses()).toEqual(["ready", "ready"]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
