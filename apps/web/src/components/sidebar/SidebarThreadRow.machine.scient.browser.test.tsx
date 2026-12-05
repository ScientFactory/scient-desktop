import "../../index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { forgetPodcastRender, reportPodcastRender } from "~/scient/podcast/podcastActivity";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";

import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  type ThreadIssueLink,
} from "@t3tools/contracts";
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

const issue: ThreadIssueLink = {
  projectId: ProjectId.make("project-test"),
  tracker: IssueTrackerKind.make("linear"),
  host: "linear.app",
  scope: "WEB",
  key: "WEB-123",
  url: "https://linear.app/example/issue/WEB-123/fit-spectra",
  source: "manual",
  linkedAt: "2026-01-01T00:00:00.000Z",
  displayKey: "#123",
  title: "Fit spectra",
};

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
          snoozeNow="2026-11-25T12:00:00.000Z"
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
          onPin={noop}
          onUnpin={noop}
          onAcknowledgeWoke={noop}
        />
      </ul>
    </div>
  );
}

// A folder row's body promises a height to rows scrolled out of view
// (contain-intrinsic-size), so a row that renders shorter throws off revealing the open thread.
function folderRowHeights(container: HTMLElement) {
  let body = container.querySelector<HTMLElement>('[data-testid="sidebar-row-folder"]');
  while (body && getComputedStyle(body).containIntrinsicHeight === "none") {
    body = body.parentElement;
  }
  if (!body) return null;
  return {
    promised: Number.parseFloat(getComputedStyle(body).containIntrinsicHeight.replace("auto ", "")),
    rendered: body.getBoundingClientRect().height,
  };
}

const rowTestId = { card: "sidebar-row-card", "folder-multiline": "sidebar-row-folder" };

it.for<Variant>(["card", "folder-multiline"])(
  "marks a %s row's computer with its icon alone when there are several computers",
  async (variant) => {
    setup({ computers: 2 });
    await using screen = await render(<Card variant={variant} />);
    await expect.element(screen.getByText("Spectra fit")).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Lab server" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Lab server");
    // A screen reader hears the computer from the row itself, whose label replaces its contents.
    await expect
      .element(screen.getByTestId(rowTestId[variant]))
      .toHaveAccessibleDescription("Lab server");
    // The line keeps a text line's height without the name.
    const line = screen.getByRole("img", { name: "Lab server" }).element().parentElement;
    expect(line?.getBoundingClientRect().height).toBe(16);
    if (variant === "folder-multiline") {
      expect(folderRowHeights(screen.container)).toEqual({ promised: 54, rendered: 54 });
    }
  },
);

it("keeps a folder row with only a marker at its promised height", async () => {
  setup({ computers: 1 });
  await using screen = await render(<Card variant="folder-multiline" issues={[issue]} />);
  await expect.element(screen.getByText("Spectra fit")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Issue #123: Fit spectra" }))
    .toBeVisible();
  expect(screen.container.querySelector('[aria-label="Lab server"]')).toBeNull();
  expect(folderRowHeights(screen.container)).toEqual({ promised: 54, rendered: 54 });
});

it("leaves a card's computer out when there is only one", async () => {
  setup({ computers: 1 });
  await using screen = await render(<Card />);
  await expect.element(screen.getByText("Spectra fit")).toBeVisible();
  expect(screen.container.querySelector('[aria-label="Lab server"]')).toBeNull();
  expect(screen.container.textContent).not.toContain("Lab server");
  await expect.element(screen.getByTestId("sidebar-row-card")).not.toHaveAccessibleDescription();
});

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
