/// <reference lib="dom" />
import { expect } from "e2e";
import * as FileSystem from "effect/FileSystem";

import { runPromise, test, WEB } from "./t3.ts";

test(
  "Text dropped with Reload from disk during a slow save stays dropped after the file is closed",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo", { "notes.txt": "Original notes" });
    const thread = await t3.thread({ project, title: "Edit notes", messages: ["Start"] });
    const file = `${project}/notes.txt`;
    const onDisk = () => runPromise(FileSystem.FileSystem.use((fs) => fs.readFileString(file)));

    // Holds the first save until the page is told to send it, and records every save's reply.
    await browser.addInitScript(() => {
      const send = WebSocket.prototype.send;
      let writes = 0;
      WebSocket.prototype.send = function (data) {
        const request = typeof data === "string" ? JSON.parse(data) : null;
        if (
          request?._tag !== "Request" ||
          request.tag !== "projects.writeFile" ||
          request.payload?.relativePath !== "notes.txt"
        ) {
          return send.call(this, data);
        }
        writes += 1;
        this.addEventListener("message", (event) => {
          if (typeof event.data !== "string") return;
          for (const reply of [JSON.parse(event.data)].flat()) {
            if (reply?._tag === "Exit" && String(reply.requestId) === String(request.id))
              document.documentElement.dataset.notesSaved = request.payload.contents;
          }
        });
        if (writes > 1) return send.call(this, data);
        document.addEventListener("release-save", () => send.call(this, data), { once: true });
        document.documentElement.dataset.heldNotesSave = request.payload.contents;
      };
    });
    const saved = (contents: string) =>
      browser.locator(`html[data-notes-saved="${contents}"]`).waitFor({ state: "attached" });
    const editor = browser.locator('[data-content][contenteditable="true"]');
    const openNotes = async () => {
      await browser.keyboard.press("Control+p");
      await screen.getByPlaceholder("Search files…").fill("notes.txt");
      await screen.getByRole("option", "notes.txt", { exact: false }).tap();
      await editor.waitFor({ state: "visible", timeout: 30_000 });
    };

    await t3.open(thread);
    await screen
      .getByRole("button", "Fork from this response", { exact: true })
      .waitFor({ state: "attached" });
    await openNotes();
    await editor.tap();
    await browser.keyboard.press("ControlOrMeta+a");
    await browser.keyboard.type("Saved draft");
    await browser
      .locator('html[data-held-notes-save="Saved draft"]')
      .waitFor({ state: "attached" });

    // The save is still out. More typing is dropped with Reload from disk, and the file closed.
    await browser.keyboard.type(" dropped");
    await screen.getByRole("button", "Reload file from disk", { exact: true }).tap();
    await screen.getByRole("button", "Reload from disk", { exact: true }).tap();
    const close = screen.getByRole("button", "Close notes.txt", { exact: true });
    await close.tap();
    await close.waitFor({ state: "hidden" });
    await browser.evaluate(() => document.dispatchEvent(new Event("release-save")));
    await saved("Saved draft");
    await runPromise(FileSystem.FileSystem.use((fs) => fs.writeFileString(file, "Outside change")));

    await openNotes();
    await editor.getByText(/Outside change|dropped/).waitFor();
    await app.screenshot("reopened-notes");
    await editor.tap();
    await browser.keyboard.press("ControlOrMeta+a");
    await browser.keyboard.press("ArrowRight");
    await browser.keyboard.type(" edited");
    await browser.locator('html[data-notes-saved$=" edited"]').waitFor({ state: "attached" });
    await app.screenshot("edited-after-reopening");
    expect(await onDisk()).toBe("Outside change edited");
  },
);
