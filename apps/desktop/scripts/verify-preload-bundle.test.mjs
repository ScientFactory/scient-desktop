import { assert, describe, it } from "vite-plus/test";

// SCIENT-FORK:START scient-preload-actions
import { verifyPreloadBundle, verifyConversationReviewPreload } from "./verify-preload-bundle.mjs";

const validReview = `
const {ipcRenderer} = require("electron");
window.addEventListener("DOMContentLoaded", () => {
  for (const action of ["cancel", "continue"]) document.getElementById(action).addEventListener("click", () => ipcRenderer.send("scient:conversation-review-action", action));
  const read = document.getElementById("read");
  read.addEventListener("toggle", () => ipcRenderer.send("scient:conversation-review-action", read instanceof HTMLDetailsElement && read.open ? "expand" : "collapse"));
  document.addEventListener("keydown", event => { if(event.key === "Escape") ipcRenderer.send("scient:conversation-review-action", "cancel"); });
});`;

describe("conversation review preload verifier", () => {
  it("checks executable actions in the built isolated preload", () =>
    assert.doesNotThrow(() => verifyConversationReviewPreload(validReview)));
  it("rejects file access and bridge exposure", () => {
    assert.throws(
      () => verifyConversationReviewPreload('require("node:fs");'),
      /only Electron IPC/,
    );
    assert.throws(
      () =>
        verifyConversationReviewPreload(
          'require("electron").contextBridge.exposeInMainWorld("desktopBridge", {});',
        ),
      /exposed a bridge/,
    );
  });
  it("rejects an unexpected action channel", () =>
    assert.throws(
      () =>
        verifyConversationReviewPreload(
          validReview.replaceAll("scient:conversation-review-action", "unrelated"),
        ),
      /unexpected actions/,
    ));
});
// SCIENT-FORK:END scient-preload-actions

const validPreload = `
  const electron = require("electron");
  const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
  electron.contextBridge.exposeInMainWorld("__clerk_internal_electron_passkeys", {});
  electron.contextBridge.exposeInMainWorld("desktopBridge", {
    getClientPlatform: () => process.platform,
    getLocalEnvironmentBootstraps: () => [],
    getPathForFile: () => "",
    pickFolder: (options) => electron.ipcRenderer.invoke(PICK_FOLDER_CHANNEL, options),
  });
`;

describe("desktop preload bundle verifier", () => {
  it("rejects a required API whose exposed value is not callable", () => {
    assert.throws(
      () =>
        verifyPreloadBundle(
          validPreload.replace(
            "getClientPlatform: () => process.platform,",
            "getClientPlatform: undefined,",
          ),
        ),
      /missing executable APIs: getClientPlatform/,
    );
  });

  it("rejects dynamic imports with comments before the opening parenthesis", () => {
    assert.throws(
      () =>
        verifyPreloadBundle(`${validPreload}\nimport /* @vite-ignore */("unsupported-module");`),
      /dynamic import\(\)/,
    );
  });

  it("rejects unsupported require calls with comments before the opening parenthesis", () => {
    assert.throws(
      () => verifyPreloadBundle(`${validPreload}\nrequire /* @__PURE__ */ ("node:fs");`),
      /unsupported sandbox imports: node:fs/,
    );
  });
});
