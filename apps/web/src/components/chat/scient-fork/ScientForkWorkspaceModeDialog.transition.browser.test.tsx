import "../../../index.css";
import { act, render } from "../../../../test/render";
import { type ReactNode, useLayoutEffect, useState } from "react";

import { expect, it, vi } from "vite-plus/test";

const toasts = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("../../ui/toast", () => ({ toastManager: toasts }));

import { ScientForkWorkspaceModeDialog } from "./ScientForkWorkspaceModeDialog";

function renderDialog(node: ReactNode) {
  toasts.add.mockReset();
  // Navigation is controlled by the test's handoff callback.
  return render(node, { router: false });
}

function submit() {
  return act(() => {
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it.each([false, true])(
  "waits for the real dialog exit and restores the form only on navigation failure (%s)",
  async (navigationFails) => {
    let completeSetup!: () => void;
    const setup = new Promise<void>((resolve) => {
      completeSetup = resolve;
    });
    const handoff = vi.fn();
    function Probe() {
      const [open, setOpen] = useState(true);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState<string | null>(null);
      return (
        <ScientForkWorkspaceModeDialog
          open={open}
          disabled={busy}
          source="this-response"
          proposedTitle="My existing fork title"
          titleOverrideSupported
          worktreeAvailability={{ available: true }}
          error={error}
          onOpenChange={setOpen}
          onConfirm={async (_, closeBeforeNavigate) => {
            setBusy(true);
            await setup;
            const closed = await closeBeforeNavigate();
            handoff(closed);
            if (navigationFails) setError("The fork is ready. Retry to open it.");
            else setOpen(false);
            setBusy(false);
          }}
        />
      );
    }
    await using _screen = await renderDialog(<Probe />);
    await submit();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(handoff).not.toHaveBeenCalled();
    await act(async () => {
      completeSetup();
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(handoff).toHaveBeenCalledWith(true);
    });
    if (navigationFails) {
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("Retry");
      expect(document.querySelector("input")?.value).toBe("My existing fork title");
    } else {
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    }
  },
);

it.each([false, true])(
  "can be closed while the fork is being made, and then does not move the user (reopened: %s)",
  async (reopened) => {
    let completeSetup!: () => void;
    const setup = new Promise<void>((resolve) => {
      completeSetup = resolve;
    });
    const handoff = vi.fn();
    const forkCompleted = vi.fn();
    let reopen!: () => void;
    function Probe() {
      const [open, setOpen] = useState(true);
      const [busy, setBusy] = useState(false);
      useLayoutEffect(() => {
        reopen = () => setOpen(true);
      });
      return (
        <ScientForkWorkspaceModeDialog
          open={open}
          disabled={busy}
          source="this-response"
          proposedTitle="My fork"
          titleOverrideSupported
          worktreeAvailability={{ available: true }}
          onOpenChange={setOpen}
          onConfirm={async (_, closeBeforeNavigate) => {
            setBusy(true);
            await setup;
            forkCompleted();
            handoff(await closeBeforeNavigate());
            setBusy(false);
          }}
        />
      );
    }
    await using _screen = await renderDialog(<Probe />);
    expect(
      [...document.querySelectorAll("button")].some((button) => button.textContent === "Cancel"),
    ).toBe(true);
    await submit();
    const buttons = [...document.querySelectorAll("button")];
    expect(buttons.some((button) => button.textContent === "Forking…")).toBe(true);
    expect(buttons.some((button) => button.textContent === "Cancel")).toBe(false);
    const close = buttons.find((button) => button.textContent === "Close")!;
    expect(close.disabled).toBe(false);
    await act(() => close.click());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
    // Dismissal neither completes nor aborts the accepted fork; setup still owns it.
    expect(forkCompleted).not.toHaveBeenCalled();
    expect(handoff).not.toHaveBeenCalled();

    // Opening the dialog again must not hand the dismissed fork its navigation back.
    if (reopened) await act(() => reopen());

    await act(async () => {
      completeSetup();
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(handoff).toHaveBeenCalledWith(false);
    });
    expect(forkCompleted).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]') !== null).toBe(reopened);
  },
);

// What the user did with the dialog before its fork ended, and whether a failure must be notified.
it.each([
  { afterSubmit: "stays open", outcome: "not-accepted", notified: false },
  { afterSubmit: "closed", outcome: "not-accepted", notified: true },
  { afterSubmit: "unmounted", outcome: "not-accepted", notified: true },
  { afterSubmit: "closed", outcome: "accepted", notified: false },
] as const)(
  "notifies a fork failure only when its dialog can no longer show it ($afterSubmit, $outcome)",
  async ({ afterSubmit, outcome, notified }) => {
    let finish!: (outcome: string) => void;
    const forked = new Promise<string>((resolve) => {
      finish = resolve;
    });
    let setDialogOpen!: (open: boolean) => void;
    function Probe() {
      const [open, setOpen] = useState(true);
      const [busy, setBusy] = useState(false);
      useLayoutEffect(() => {
        setDialogOpen = setOpen;
      });
      return (
        <ScientForkWorkspaceModeDialog
          open={open}
          disabled={busy}
          source="this-response"
          proposedTitle="My fork"
          titleOverrideSupported
          worktreeAvailability={{ available: true }}
          onOpenChange={setOpen}
          onConfirm={async () => {
            setBusy(true);
            const result = await forked;
            setBusy(false);
            return result;
          }}
        />
      );
    }
    await using screen = await renderDialog(<Probe />);
    await submit();
    if (afterSubmit === "unmounted") {
      await screen.rerender(null);
    } else if (afterSubmit !== "stays open") {
      await act(() => setDialogOpen(false));
    }

    await act(async () => {
      finish(outcome);
      await forked;
    });
    await act(async () => {});

    expect(toasts.add).toHaveBeenCalledTimes(notified ? 1 : 0);
  },
);

it.each(["continue", "cancel", "unmount"] as const)(
  "resolves unreadable-image confirmation on %s",
  async (action) => {
    const fork = vi.fn();
    function Probe() {
      const [open, setOpen] = useState(true);
      const [busy, setBusy] = useState(false);
      return (
        <ScientForkWorkspaceModeDialog
          open={open}
          disabled={busy}
          source="this-message"
          proposedTitle="My fork"
          titleOverrideSupported
          worktreeAvailability={{ available: true }}
          onOpenChange={setOpen}
          onConfirm={async (_, __, confirmImages) => {
            setBusy(true);
            const proceed = await confirmImages(["missing.png"]);
            if (proceed) fork();
            setBusy(false);
            return proceed ? "accepted" : "not-accepted";
          }}
        />
      );
    }
    await using screen = await renderDialog(<Probe />);
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("missing.png");
    expect(fork).not.toHaveBeenCalled();
    const buttons = [...document.querySelectorAll("button")];
    expect(buttons.some((button) => button.textContent === "Cancel")).toBe(true);
    expect(buttons.some((button) => button.textContent === "Close")).toBe(false);
    if (action === "unmount") await screen.rerender(null);
    else
      await act(() => {
        [...document.querySelectorAll("button")]
          .find(
            (button) =>
              button.textContent ===
              (action === "continue" ? "Fork without these images" : "Cancel"),
          )!
          .click();
      });
    await act(async () => {});
    expect(fork).toHaveBeenCalledTimes(action === "continue" ? 1 : 0);
    expect(toasts.add).not.toHaveBeenCalled();
  },
);

it.each([true, false])(
  "/fork-worktree opens the card with New worktree on when it can be used (%s)",
  async (available) => {
    const confirm = vi.fn();
    await using _screen = await renderDialog(
      <ScientForkWorkspaceModeDialog
        open
        disabled={false}
        source="latest-response"
        initialNewWorktree
        proposedTitle="Thread (2)"
        titleOverrideSupported
        worktreeAvailability={
          available ? { available: true } : { available: false, reason: "no-checkpoint" }
        }
        onOpenChange={() => {}}
        onConfirm={confirm}
      />,
    );
    const toggle = document.querySelector<HTMLElement>('[aria-label="New worktree"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe(String(available));
    expect(document.body.textContent?.includes("No saved checkpoint for this response")).toBe(
      !available,
    );
    await submit();
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]![0]).toMatchObject({
      workspaceMode: available ? "new-worktree" : "local",
    });
  },
);

it("keeps a failed saved fork's title and worktree choice when the card unlocks", async () => {
  const confirm = vi.fn();
  const card = (locked: boolean, retry: boolean) => (
    <ScientForkWorkspaceModeDialog
      open
      disabled={false}
      source="this-response"
      proposedTitle="Thread (2)"
      titleOverrideSupported
      worktreeAvailability={{ available: true }}
      locked={locked}
      retryTitle={retry ? "Chosen title" : undefined}
      retryWorkspaceMode={retry ? "new-worktree" : undefined}
      error={locked ? null : "The saved checkpoint is unavailable."}
      onOpenChange={() => {}}
      onConfirm={confirm}
    />
  );
  await using screen = await renderDialog(card(true, true));
  // The saved fork failed for good: the card unlocks with the same choices.
  await screen.rerender(card(false, true));
  const title = document.querySelector<HTMLInputElement>('[aria-label="Thread title"]')!;
  expect(title.value).toBe("Chosen title");
  expect(document.querySelector('[aria-label="New worktree"]')!.getAttribute("aria-checked")).toBe(
    "true",
  );
  await submit();
  expect(confirm.mock.calls[0]![0]).toMatchObject({
    workspaceMode: "new-worktree",
    titleOverride: "Chosen title",
  });
});
