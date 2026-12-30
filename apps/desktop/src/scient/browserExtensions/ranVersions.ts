// oxlint-disable effecttsgo/node-builtin-import -- A small file beside the session's own data.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as Electron from "electron";

/** What Chrome tells a worker's `chrome.runtime.onInstalled`, which Electron never does. */
export type Installed =
  | { readonly reason: "install" }
  | { readonly reason: "update"; readonly previousVersion: string };

type Place = Pick<Electron.Session, "storagePath">;
const fileOf = ({ storagePath }: Place) =>
  storagePath ? NodePath.join(storagePath, "scient-extensions-ran.json") : undefined;

/** The version of each extension that last ran in a session. It goes with the session's data. */
const read = (session: Place): Record<string, string> => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(fileOf(session) ?? "", "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, string>) : {};
  } catch {
    // None yet.
    return {};
  }
};
const write = (session: Place, versions: Record<string, string>) => {
  const file = fileOf(session);
  if (!file) return;
  NodeFS.writeFileSync(`${file}.new`, JSON.stringify(versions), { mode: 0o600 });
  NodeFS.renameSync(`${file}.new`, file);
};

/** Whether this version is new to the session: added now, or put in place of another. */
export function newlyInstalled(session: Place, id: string, version: string): Installed | undefined {
  const previousVersion = read(session)[id];
  if (previousVersion === version) return undefined;
  return previousVersion === undefined
    ? { reason: "install" }
    : { reason: "update", previousVersion };
}
/** Once its worker has been told: one stopped before that hears it at the next start. */
export const noteRan = (session: Place, id: string, version: string) =>
  write(session, { ...read(session), [id]: version });
/** It was removed: adding it again installs it. */
export function forgetRan(session: Place, id: string) {
  const { [id]: ran, ...others } = read(session);
  if (ran !== undefined) write(session, others);
}
