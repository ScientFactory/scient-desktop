// oxlint-disable effecttsgo/node-builtin-import -- Three small files in the state folder.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";

import type { RequestRule } from "../../preview/sessionRequestRules.ts";

/**
 * Scient's own extension in a session that runs extensions. It holds Scient's request rules there,
 * where Electron's listeners would switch every extension's rules off (`sessionWebRequest.ts`).
 * It has no code of its own: the rules are set from here, in a page of it that nobody sees.
 */
const MANIFEST = {
  manifest_version: 3,
  name: "Scient",
  version: "1",
  permissions: ["declarativeNetRequestWithHostAccess"],
  host_permissions: ["<all_urls>"],
};
const PAGE = "rules.html";

export async function writeRulesExtension(stateDir: string): Promise<string> {
  const folder = NodePath.join(stateDir, "browser-extension-rules");
  await NodeFSP.mkdir(folder, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(folder, "manifest.json"), JSON.stringify(MANIFEST));
  await NodeFSP.writeFile(NodePath.join(folder, PAGE), '<!doctype html><meta charset="utf-8">');
  return folder;
}

/** Runs `code` in a hidden page of a loaded extension, and answers with its result. */
export async function inExtensionPage(
  session: Electron.Session,
  id: string,
  page: string,
  code: string,
): Promise<unknown> {
  const window = new Electron.BrowserWindow({
    show: false,
    webPreferences: { session, sandbox: true, contextIsolation: true },
  });
  try {
    await window.loadURL(`chrome-extension://${id}/${page}`);
    return await window.webContents.executeJavaScript(code);
  } finally {
    window.destroy();
  }
}

/** Replaces the rules the session's Scient extension holds. They last while it stays loaded. */
export const setRequestRules = (
  session: Electron.Session,
  id: string,
  rules: ReadonlyArray<RequestRule>,
) =>
  inExtensionPage(
    session,
    id,
    PAGE,
    `(async () => {
      const rules = chrome.declarativeNetRequest;
      const removeRuleIds = (await rules.getSessionRules()).map(({ id }) => id);
      const addRules = ${JSON.stringify(rules.map((rule, index) => ({ id: index + 1, priority: 1, ...rule })))};
      await rules.updateSessionRules({ removeRuleIds, addRules });
      return true;
    })()`,
  );
