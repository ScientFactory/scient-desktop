import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type PreviewSessionSnapshot, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { resetPreviewStateForTests, updatePreviewServerSnapshot } from "~/previewStateStore";
import { type RightPanelSurface, useRightPanelStore } from "~/rightPanelStore";

import { duplicatePanelSurface } from "./panelTabDuplication";

const openPreviewSession = vi.hoisted(() => vi.fn());
vi.mock("~/components/preview/openPreviewSession", () => ({ openPreviewSession }));
const addToast = vi.hoisted(() => vi.fn());
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: addToast } }));

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("duplicate"));
const panelTabs = () =>
  useRightPanelStore.getState().byThreadKey[scopedThreadKey(ref)]?.surfaces.map((s) => s.id) ?? [];
// Only the fields the copy reads matter here.
const previewTab = { id: "preview:page-1", kind: "preview", resourceId: "page-1" };
const session = {
  tabId: "page-1",
  navStatus: { _tag: "Success", url: "https://example.com/docs" },
  profileId: "work",
  viewport: { _tag: "fill" },
  runtime: "desktop",
} as unknown as PreviewSessionSnapshot;

afterEach(() => {
  vi.clearAllMocks();
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {} });
});

describe("duplicatePanelSurface", () => {
  it("opens the same page, profile and viewport beside its source", async () => {
    updatePreviewServerSnapshot(ref, session);
    useRightPanelStore.getState().openBrowser(ref, "page-1");
    useRightPanelStore.getState().openBrowser(ref, "page-3");
    openPreviewSession.mockResolvedValue({ _tag: "Success", value: { tabId: "page-2" } });
    duplicatePanelSurface({
      surface: previewTab as unknown as RightPanelSurface,
      threadRef: ref,
      openPreview: vi.fn(),
      addTerminal: vi.fn(),
    });
    expect(openPreviewSession).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://example.com/docs",
        profileId: "work",
        viewport: { _tag: "fill" },
        runtime: "desktop",
      }),
    );
    await vi.waitFor(() =>
      expect(panelTabs()).toEqual(["browser:page-1", "browser:page-2", "browser:page-3"]),
    );
    expect(addToast).not.toHaveBeenCalled();
  });

  it("says so when the copy could not open", async () => {
    updatePreviewServerSnapshot(ref, session);
    openPreviewSession.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("closed")),
    });
    duplicatePanelSurface({
      surface: previewTab as unknown as RightPanelSurface,
      threadRef: ref,
      openPreview: vi.fn(),
      addTerminal: vi.fn(),
    });
    await vi.waitFor(() => expect(addToast).toHaveBeenCalledTimes(1));
    expect(panelTabs()).toEqual([]);
  });
});
