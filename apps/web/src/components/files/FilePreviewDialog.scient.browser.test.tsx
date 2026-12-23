import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { useWindowPreference, writeWindowPreference } from "~/scient/multiWindow/windowPreferences";
import { act, render } from "../../../test/render";
import { FilePreviewDialogHost, openFileLinkFromChat } from "./FilePreviewDialog";
import {
  RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY,
  RENDER_MARKDOWN_STORAGE_KEY,
} from "./filePreviewMode";

const environmentId = EnvironmentId.make("file-dialog");

function PanelView() {
  const [rendered] = useWindowPreference(RENDER_MARKDOWN_STORAGE_KEY, true, Schema.Boolean);
  return <div data-testid="panel-view">{rendered ? "Rich" : "Source"}</div>;
}

async function openDialog(threadId: string, relativePath: string) {
  const threadRef = { environmentId, threadId: ThreadId.make(threadId) };
  const settings = getClientSettings();
  __setClientSettingsForTests({ ...settings, fileLinkOpenTarget: "dialog" });
  const screen = await render(
    <AppAtomRegistryProvider>
      <PanelView />
      <FilePreviewDialogHost
        threadRef={threadRef}
        panelOnThreadPage={false}
        workspaceRoot="/workspace"
        projectName="Project"
        projectId={undefined}
        composerDraftTarget={threadRef}
        keybindings={[]}
        availableEditors={[]}
        pendingSurfaceIds={new Set()}
        onPendingChange={() => undefined}
        workspaceMutationId={null}
        onOpenFileSource={() => undefined}
      />
    </AppAtomRegistryProvider>,
  );
  return {
    open: () => act(() => openFileLinkFromChat(threadRef, relativePath, undefined)),
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      __setClientSettingsForTests(settings);
      useRightPanelStore.getState().removeThread(threadRef);
    },
  };
}

it("carries the dialog's Markdown view to the panel in a desktop window", async () => {
  vi.stubGlobal("desktopBridge", {
    additionalAppWindow: false,
    getLocalEnvironmentBootstraps: () => [],
  });
  try {
    writeWindowPreference(RENDER_MARKDOWN_STORAGE_KEY, false, true, Schema.Boolean);
    writeWindowPreference(RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY, true, true, Schema.Boolean);
    await using dialog = await openDialog("view", "notes.md");
    await expect.element(page.getByTestId("panel-view")).toHaveTextContent("Source");
    await dialog.open();
    await expect.element(page.getByRole("button", { name: "Open in panel" })).toBeVisible();
    await act(() =>
      (page.getByRole("button", { name: "Open in panel" }).element() as HTMLElement).click(),
    );
    await expect.element(page.getByTestId("panel-view")).toHaveTextContent("Rich");
  } finally {
    vi.unstubAllGlobals();
    localStorage.removeItem(RENDER_MARKDOWN_STORAGE_KEY);
    localStorage.removeItem(RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY);
  }
});
