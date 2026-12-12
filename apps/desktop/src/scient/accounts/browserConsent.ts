import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

interface ImportScope {
  readonly browser: string;
  readonly directory: string;
  readonly kind: "sign-ins" | "saved passwords";
}
let asking = false;
// This approval belongs to the suspended main-process call only. No transferable
// token, persistent grant or reusable browser permission goes to the renderer.
async function confirmOnce({ browser, directory, kind }: ImportScope) {
  if (asking) return false;
  asking = true;
  try {
    const { BrowserWindow, dialog } = await import("electron");
    const owner = BrowserWindow.getFocusedWindow();
    if (!owner?.isVisible() || !owner.isFocused()) return false;
    const page = owner.webContents;
    const frame = page.mainFrame;
    const answer = await dialog.showMessageBox(owner, {
      type: "question",
      buttons: ["Cancel", "Import once"],
      defaultId: 0,
      cancelId: 0,
      message: "Import " + kind + " from " + browser + "?",
      detail:
        "Profile folder: " +
        directory +
        "\nThis imports " +
        kind +
        " from this profile into Scient. macOS may ask for " +
        browser +
        " Safe Storage separately. Choose Allow for this import only.",
    });
    return (
      answer.response === 1 &&
      !owner.isDestroyed() &&
      owner.isVisible() &&
      owner.isFocused() &&
      !page.isDestroyed() &&
      frame === page.mainFrame
    );
  } catch {
    return false;
  } finally {
    asking = false;
  }
}
export const ConfirmBrowserImport = Context.Reference<typeof confirmOnce>(
  "Scient/ConfirmBrowserImport",
  { defaultValue: () => confirmOnce },
);
export const authorizeBrowserImport = Effect.fn("DesktopAccounts.authorizeBrowserImport")(
  function* (scope: ImportScope, automatic: boolean) {
    if (
      automatic ||
      !scope.directory ||
      scope.directory === "." ||
      scope.directory === ".." ||
      /[/\\\p{Cc}\p{Cf}]/u.test(scope.directory)
    )
      return false;
    const confirm = yield* ConfirmBrowserImport;
    return yield* Effect.promise(() => confirm(scope).catch(() => false));
  },
);
