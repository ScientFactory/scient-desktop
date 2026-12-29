import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopFeedbackBridge, FeedbackAppDetails } from "@t3tools/contracts/scient/feedback";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { FeedbackDialogHost } from "./FeedbackDialog";
import { requestFeedback, useFeedbackDraft } from "./feedbackStore";

const { toastAdd, exportConversation } = vi.hoisted(() => ({
  toastAdd: vi.fn(),
  exportConversation: vi.fn(),
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: toastAdd } }));
vi.mock("../conversationExport/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../conversationExport/client")>()),
  exportConversation,
}));

const DETAILS: FeedbackAppDetails = {
  version: "0.6.29",
  channel: "stable",
  platform: "darwin",
  osVersion: "26.1",
  arch: "arm64",
  locale: "en-US",
  rendererCrashes24h: 0,
  recentFailures: [{ name: "provider.turn", at: "2026-11-17T11:58:00.000Z", traceId: "abc123" }],
};

function installBridge(includeInstallationId = false) {
  const bridge = {
    prepare: vi.fn(async () => ({
      includeInstallationId,
      details: DETAILS,
      lastContactEmail: null,
      canSend: true,
      pendingReports: 0,
    })),
    captureScreenshot: vi.fn(async () => null),
    readRecentLogs: vi.fn(async () => "== End of the server log ==\nturn failed"),
    submit: vi.fn(async () => ({
      _tag: "sent" as const,
      id: "0f6c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f",
    })),
    takeFixedNotices: vi.fn(async () => []),
  } satisfies DesktopFeedbackBridge;
  (window as { desktopBridge?: unknown }).desktopBridge = { feedback: bridge };
  return {
    bridge,
    [Symbol.dispose]: () => {
      delete (window as { desktopBridge?: unknown }).desktopBridge;
      useFeedbackDraft.setState({ open: false, message: "", email: "", error: null, logs: null });
      toastAdd.mockReset();
    },
  };
}

/** Base UI marks the page behind a modal inert, which blocks pointer-driven locator clicks. */
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );
const press = (name: string) =>
  act(async () => {
    const target = button(name);
    if (target === undefined) throw new Error(`No ${name} button`);
    target.click();
  });

describe("Send feedback to Scient", () => {
  it("sends a reported error in two clicks with nothing the person did not add", async () => {
    using fixture = installBridge();
    const { bridge } = fixture;
    await using _screen = await render(<FeedbackDialogHost />);
    await act(() => requestFeedback({ source: "turn-error", error: { message: "Codex exited" } }));

    await vi.waitFor(() => expect(button("Send")?.disabled).toBe(false));
    await press("Send");

    await vi.waitFor(() => expect(bridge.submit).toHaveBeenCalledTimes(1));
    expect(bridge.submit).toHaveBeenCalledWith({
      message: "",
      source: "turn-error",
      screen: "other",
      contactEmail: null,
      includeInstallationId: false,
      details: DETAILS,
      error: { message: "Codex exited" },
      screenshot: null,
      logs: null,
      conversation: null,
    });
    await vi.waitFor(() =>
      expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ title: "Feedback sent" })),
    );
  });

  it("lists the installation ID only in the report preview, even without a reply email", async () => {
    using fixture = installBridge(true);
    await using _screen = await render(<FeedbackDialogHost />);
    await act(async () => requestFeedback({ source: "turn-error", error: { message: "Stopped" } }));
    await vi.waitFor(() => expect(button("Send")?.disabled).toBe(false));
    expect(document.body.textContent).not.toContain("Your installation ID");
    expect(document.body.textContent).not.toContain("Installation ID");
    await press("What's sent");
    await expect.element(page.getByText("Installation ID", { exact: true })).toBeVisible();
    const label = [...document.querySelectorAll("dt")].find(
      (term) => term.textContent === "Installation",
    );
    expect(label?.nextElementSibling?.textContent).toBe("Installation ID");
    await press("Send");
    expect(fixture.bridge.submit).toHaveBeenCalledWith(
      expect.objectContaining({ includeInstallationId: true, contactEmail: null }),
    );
  });

  it.each([true, false])(
    "discloses and forwards the failed turn only with installation sharing (%s)",
    async (enabled) => {
      using fixture = installBridge(enabled);
      await using _screen = await render(<FeedbackDialogHost />);
      await act(async () =>
        requestFeedback({
          source: "turn-error",
          error: { message: "Stopped" },
          failedRunId: "private-failed-run",
        }),
      );
      await vi.waitFor(() => expect(button("Send")?.disabled).toBe(false));
      await press("What's sent");
      expect(document.body.textContent?.includes("reference to this failed turn")).toBe(enabled);
      expect(document.body.textContent).not.toContain("private-failed-run");
      await press("Send");
      expect(fixture.bridge.submit).toHaveBeenCalledWith(
        enabled
          ? expect.objectContaining({ failedRunId: "private-failed-run" })
          : expect.not.objectContaining({ failedRunId: expect.anything() }),
      );
    },
  );

  it("removing the error also removes the reference from the preview and submission", async () => {
    using fixture = installBridge(true);
    await using _screen = await render(<FeedbackDialogHost />);
    await act(async () =>
      requestFeedback({
        source: "turn-error",
        error: { message: "Stopped" },
        failedRunId: "private-failed-run",
        message: "Test report",
      }),
    );
    await vi.waitFor(() => expect(button("Send")?.disabled).toBe(false));
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Remove error"]')!.click(),
    );
    await press("What's sent");
    expect(document.body.textContent).not.toContain("reference to this failed turn");
    await press("Send");
    expect(fixture.bridge.submit).toHaveBeenCalledWith(expect.objectContaining({ error: null }));
    expect(fixture.bridge.submit).not.toHaveBeenCalledWith(
      expect.objectContaining({ failedRunId: expect.anything() }),
    );
  });

  it("keeps the words when the report could not be saved", async () => {
    using fixture = installBridge();
    const { bridge } = fixture;
    bridge.submit.mockResolvedValueOnce({ _tag: "failed", message: "Disk full." } as never);
    await using _screen = await render(<FeedbackDialogHost />);
    await act(() => requestFeedback({ source: "sidebar" }));
    const box = page.getByRole("textbox", { name: "Your feedback" });
    await userEvent.fill(box, "Keep me");
    await vi.waitFor(() => expect(button("Send")?.disabled).toBe(false));
    await press("Send");

    await expect.element(page.getByRole("alert")).toHaveTextContent("Disk full.");
    await expect.element(box).toHaveValue("Keep me");
    expect(toastAdd).not.toHaveBeenCalled();
  });

  it("drops a conversation that finishes exporting after its report was closed", async () => {
    using _fixture = installBridge();
    let finishExport: (value: unknown) => void = () => undefined;
    exportConversation.mockReturnValueOnce(
      new Promise((resolve) => {
        finishExport = resolve;
      }),
    );
    await using _screen = await render(<FeedbackDialogHost />);
    await act(() =>
      requestFeedback({
        source: "turn-error",
        error: { message: "Codex exited" },
        threadRef: {
          environmentId: EnvironmentId.make("4b1b7c1e-8d1f-4a5e-9b0e-0c9f5f1d2a3b"),
          threadId: ThreadId.make("9f0e1d2c-3b4a-4596-8778-695a4b3c2d1e"),
        },
      }),
    );
    await press("Add this conversation");
    await press("Cancel");
    await act(() => requestFeedback({ source: "sidebar" }));

    await act(async () =>
      finishExport({ text: "# Thread A\n\nprivate words", messageCount: 1, warnings: [] }),
    );
    expect(useFeedbackDraft.getState().conversation).toBeNull();
    expect(document.body.textContent).not.toContain("This conversation");
  });
});
