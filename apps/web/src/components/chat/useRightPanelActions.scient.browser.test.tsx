import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import {
  selectThreadDiffPanelSelection,
  selectThreadGitRepositoryPath,
  useDiffPanelStore,
} from "../../diffPanelStore";
import {
  isRightPanelOpen,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useRightPanelActions } from "./useRightPanelActions";

it("opens a pinned repository's changes after saving even when the draft folder has no diff", async () => {
  const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("plain-folder-draft"));
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    useDiffPanelStore.getState().removeThread(ref);
    useRightPanelStore.getState().removeThread(ref);
  });
  let saved: (() => void) | undefined;
  function Panel() {
    const { openChangesFromThreadPanelStable } = useRightPanelActions({
      activeThreadRef: ref,
      activeWorkspaceRoot: "/work",
      diffAvailable: false,
      activeRightPanelSurface: null,
      serverSettings: null,
      pullRequestPanelTarget: null,
      threadPanelPresentation: "inline",
      embedded: false,
      browserAvailable: false,
      canOperatePreview: false,
      diffOpen: false,
      previewPanelOpen: false,
      rightPanelOpen: false,
      canMaximizeRightPanel: false,
      rightPanelMaximized: false,
      supportsPullRequests: false,
      pullRequestsSurfaceAvailable: false,
      subagentsSurfaceAvailable: false,
      onDiffPanelOpen: undefined,
      openFileSurfaceNow: () => {},
      runAfterPendingFileSave: (_, run) => {
        saved = run;
        return true;
      },
    });
    return (
      <button onClick={() => openChangesFromThreadPanelStable("/work/tracks", "unstaged")}>
        Changes
      </button>
    );
  }
  await using screen = await render(<Panel />);
  await screen.getByRole("button", { name: "Changes" }).click();
  expect(isRightPanelOpen(ref)).toBe(false);
  expect(saved).toBeDefined();
  saved!();
  const diff = useDiffPanelStore.getState();
  expect(selectThreadGitRepositoryPath(diff, ref)).toBe("/work/tracks");
  expect(selectThreadDiffPanelSelection(diff, ref).kind).toBe("unstaged");
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).activeSurfaceId,
  ).toBe("diff");
});
