import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { type ThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import { revealThreadTerminal } from "./revealThreadTerminal";
// SCIENT-FORK:START — pending file saves hold the reveal.
import { registerActiveSurfaceDeparture } from "../scient/fileSurfaces/activeSurfaceDeparture";
// SCIENT-FORK:END

const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("settled-thread"));

beforeEach(() => {
  useTerminalUiStateStore.setState({
    terminalUiStateByThreadKey: {},
    suppressedTerminalIdsByThreadKey: {},
  });
  useRightPanelStore.setState({ byThreadKey: {} });
  useThreadPopoutStore.setState({ popouts: [] });
});

const panelState = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
const drawerState = () =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  );

it("reopens the existing panel and selects a running terminal in its split", () => {
  const panels = useRightPanelStore.getState();
  panels.openTerminal(threadRef, "terminal-1");
  const surfaceId = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  ).activeSurfaceId!;
  panels.splitTerminal(threadRef, surfaceId, "setup-install");
  panels.activateTerminal(threadRef, surfaceId, "terminal-1");
  panels.close(threadRef);

  revealThreadTerminal(threadRef, "setup-install", { sheetLayout: false });
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
  ).toMatchObject({
    isOpen: true,
    activeSurfaceId: surfaceId,
    surfaces: [
      {
        terminalIds: ["terminal-1", "setup-install"],
        activeTerminalId: "setup-install",
      },
    ],
  });
  expect(
    selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    ).terminalIds,
  ).toEqual([]);
});

it("restores a maximized panel that hides the drawer terminal it reveals", () => {
  const panels = useRightPanelStore.getState();
  panels.open(threadRef, "diff");
  panels.setMaximized(threadRef, true);

  revealThreadTerminal(threadRef, "drawer-terminal", { sheetLayout: false });

  expect(panelState()).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
  expect(panelState().maximized).toBeUndefined();
  expect(drawerState()).toMatchObject({ terminalOpen: true, activeTerminalId: "drawer-terminal" });
});

it("keeps the panel maximized when the terminal it reveals is in the panel", () => {
  const panels = useRightPanelStore.getState();
  panels.openTerminal(threadRef, "panel-terminal");
  panels.setMaximized(threadRef, true);

  revealThreadTerminal(threadRef, "panel-terminal", { sheetLayout: true });

  expect(panelState()).toMatchObject({ isOpen: true, maximized: true });
  expect(drawerState().terminalIds).toEqual([]);
});

it("closes a sheet panel that covers the drawer terminal it reveals", () => {
  useRightPanelStore.getState().open(threadRef, "diff");

  revealThreadTerminal(threadRef, "drawer-terminal", { sheetLayout: true });

  expect(panelState().isOpen).toBe(false);
  expect(drawerState()).toMatchObject({ terminalOpen: true, activeTerminalId: "drawer-terminal" });
});

it("leaves alone a panel that the thread's own window does not draw", () => {
  const panels = useRightPanelStore.getState();
  panels.openThread(threadRef, ThreadId.make("side-chat"));
  panels.setMaximized(threadRef, true);
  const stored = panelState();
  const popout = { key: scopedThreadKey(threadRef), threadRef, window: {} } as ThreadPopout;
  useThreadPopoutStore.setState({ popouts: [popout] });

  revealThreadTerminal(threadRef, "drawer-terminal", { sheetLayout: true });

  expect(panelState()).toBe(stored);
  expect(drawerState()).toMatchObject({ terminalOpen: true, activeTerminalId: "drawer-terminal" });
});

// SCIENT-FORK:START — a pending file save holds the reveal; a failed save keeps the editor open.
let releaseDeparture: (() => void) | null = null;
let unregisterDeparture: (() => void) | null = null;
const departureTargets: Array<string | null> = [];

function holdDepartures() {
  unregisterDeparture = registerActiveSurfaceDeparture({
    threadRef,
    isCurrent: () => true,
    run: (targetSurfaceId, run) => {
      departureTargets.push(targetSurfaceId);
      releaseDeparture = run;
      return false;
    },
  });
}

afterEach(() => {
  unregisterDeparture?.();
  unregisterDeparture = null;
  releaseDeparture = null;
  departureTargets.length = 0;
});

it("closes the sheet only after the active surface's pending save settles", () => {
  useRightPanelStore.getState().open(threadRef, "diff");
  holdDepartures();

  revealThreadTerminal(threadRef, "drawer-terminal", { sheetLayout: true });

  expect(departureTargets).toEqual([null]);
  expect(panelState().isOpen).toBe(true);
  expect(drawerState().terminalIds).toEqual([]);

  releaseDeparture!();

  expect(panelState().isOpen).toBe(false);
  expect(drawerState()).toMatchObject({ terminalOpen: true, activeTerminalId: "drawer-terminal" });
});

it("keeps the sheet and its surface when the pending save never settles", () => {
  useRightPanelStore.getState().open(threadRef, "diff");
  holdDepartures();

  revealThreadTerminal(threadRef, "drawer-terminal", { sheetLayout: true });

  expect(panelState()).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
  expect(drawerState().terminalIds).toEqual([]);
});

it("switches to a panel terminal only after the active surface's pending save settles", () => {
  const panels = useRightPanelStore.getState();
  panels.openTerminal(threadRef, "panel-terminal");
  const terminalSurfaceId = panelState().activeSurfaceId!;
  panels.open(threadRef, "diff");
  holdDepartures();

  revealThreadTerminal(threadRef, "panel-terminal", { sheetLayout: false });

  expect(departureTargets).toEqual([terminalSurfaceId]);
  expect(panelState().activeSurfaceId).toBe("diff");

  releaseDeparture!();

  expect(panelState().activeSurfaceId).toBe(terminalSurfaceId);
});

it("restores a maximized non-sheet panel without waiting on a departure", () => {
  const panels = useRightPanelStore.getState();
  panels.open(threadRef, "diff");
  panels.setMaximized(threadRef, true);
  holdDepartures();

  revealThreadTerminal(threadRef, "drawer-terminal", { sheetLayout: false });

  expect(departureTargets).toEqual([]);
  expect(panelState()).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
  expect(drawerState()).toMatchObject({ terminalOpen: true, activeTerminalId: "drawer-terminal" });
});
// SCIENT-FORK:END
