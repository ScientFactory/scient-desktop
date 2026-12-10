import "../../index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { forgetPodcastRender, reportPodcastRender } from "~/scient/podcast/podcastActivity";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";

import { EnvironmentId, type ThreadIssueLink } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarThreadRow } from "./SidebarThreadRow";
import { DEFAULT_SIDEBAR_ROW_LAYOUT } from "./sidebarRowLayout";

const state = vi.hoisted(() => ({ computers: 1 }));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentIdentities: (() =>
    Array.from({ length: state.computers }, (_, index) => ({
      environmentId: EnvironmentId.make(`computer-${index}`),
      label: `Computer ${index}`,
    }))) as never,
}));

function setup({ computers }: { computers: number }) {
  state.computers = computers;
}

const noop = () => {};

type Variant = "card" | "folder-multiline";

function Card({
  variant = "card",
  issues = [],
  thread = makeThreadFixture({ title: "Spectra fit" }),
  onThreadClick = noop,
  onThreadActivate = noop,
}: {
  variant?: Variant;
  issues?: ReadonlyArray<ThreadIssueLink>;
  thread?: ReturnType<typeof makeThreadFixture>;
  onThreadClick?: () => void;
  onThreadActivate?: () => void;
}) {
  return (
    <div data-slot="scroll-area-viewport" style={{ height: 400, width: 320, overflow: "auto" }}>
      <ul>
        <SidebarThreadRow
          thread={{ ...thread, issues: [...issues] }}
          variant={variant}
          layout={DEFAULT_SIDEBAR_ROW_LAYOUT}
          variantAction="settle"
          settlementSupported
          multiplePullRequestsSupported={false}
          snoozeSupported
          pinningSupported
          isPinned={false}
          dropVerb={null}
          dragOverPinned={false}
          sweepAction={null}
          snoozeWakeLabelText={null}
          wokeAt={null}
          // An active row always renders in full, so the card is there to read.
          isActive
          isRouteThread={false}
          readOpensPullRequestsInRightPanel={() => false}
          jumpLabel={null}
          environmentLabel="Lab server"
          environmentMachine="server"
          project={null}
          projectDisplayName={null}
          providerEntryByInstanceId={new Map()}
          timestampFormat="locale"
          onThreadClick={onThreadClick}
          onThreadActivate={onThreadActivate}
          onStartRename={noop}
          onRenameTitleChange={noop}
          onCommitRename={noop}
          onCancelRename={noop}
          isRenaming={false}
          renamingTitle=""
          onContextMenu={noop}
          onSettle={noop}
          onActionSweepStart={noop}
          onUnsettle={noop}
          onSnooze={noop}
          onUnsnooze={noop}
          onUnpin={noop}
          onAcknowledgeWoke={noop}
        />
      </ul>
    </div>
  );
}

it("keeps chat approval visible and opens a podcast only from its own action", async () => {
  setup({ computers: 1 });
  const thread = makeThreadFixture({ title: "Approve analysis", hasPendingApprovals: true });
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const stem = "sidebar-approval-podcast";
  const onThreadClick = vi.fn();
  const onThreadActivate = vi.fn();
  reportPodcastRender(ref, { key: stem, stem, number: 1, status: "ready" });
  using _cleanup = {
    [Symbol.dispose]: () => {
      useRightPanelStore.getState().closeSurface(ref, "scient:podcast");
      forgetPodcastRender(ref, stem);
    },
  };
  const activeSurface = () =>
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref);
  await using screen = await render(<Card {...{ thread, onThreadClick, onThreadActivate }} />);
  await expect.element(screen.getByText("Approval", { exact: true })).toBeVisible();
  await screen.getByText("Approve analysis").click();
  expect(onThreadClick).toHaveBeenCalledOnce();
  expect(activeSurface()?.id).not.toBe("scient:podcast");

  await screen.getByRole("button", { name: "Audio ready \u00b7 v1" }).click();
  expect(onThreadActivate).toHaveBeenCalledOnce();
  expect(onThreadClick).toHaveBeenCalledOnce();
  expect(activeSurface()?.id).toBe("scient:podcast");
});
