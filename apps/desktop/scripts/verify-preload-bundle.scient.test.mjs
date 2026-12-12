import { assert, describe, it } from "vite-plus/test";

import { verifyConversationReviewPreload } from "./verify-preload-bundle.mjs";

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
