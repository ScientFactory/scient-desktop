import { act, render } from "../../../test/render";
import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const client = vi.hoisted(() => ({
  readOverleafRemoteState: vi.fn(),
  readOverleafToken: vi.fn(),
  saveOverleafToken: vi.fn(),
  removeOverleafToken: vi.fn(),
  setAsideUnreadableOverleafRecord: vi.fn(),
  connectOverleaf: vi.fn(),
  syncOverleaf: vi.fn(),
  previewOverleaf: vi.fn(),
  listOverleafConnections: vi.fn(),
  readOverleafStatus: vi.fn(),
  listOverleafKeptCopies: vi.fn(),
  restoreOverleafKeptCopy: vi.fn(),
  disconnectOverleaf: vi.fn(),
  cancelOverleafSync: vi.fn(),
  listOverleafUndoableSends: vi.fn(),
  undoOverleafSend: vi.fn(),
}));
vi.mock("./client", () => ({ ...client, overleafRequestId: () => "request-1" }));
const toasts = vi.hoisted(() => ({ add: vi.fn(() => "toast"), close: vi.fn() }));
vi.mock("~/components/ui/toast", () => ({ toastManager: toasts }));
// Only the Overleaf rows are under test, not the settings scope stores.
vi.mock("~/components/settings/settingsLayout", () => ({
  SettingsSearchTarget: (props: { children: ReactNode; className?: string }) => (
    <div className={props.className}>{props.children}</div>
  ),
  useSettingsSearchTargetId: () => null,
  SettingsSection: (props: { title: ReactNode; children: ReactNode }) => (
    <section aria-label={typeof props.title === "string" ? props.title : undefined}>
      <h2>{props.title}</h2>
      {props.children}
    </section>
  ),
}));
const projects = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("~/state/entities", () => ({
  useProjects: () => projects.list,
  useQuietThreadShells: () => [],
}));

const { OverleafLinkedFolders, OverleafSyncedFolderRow } = await import("./OverleafSettings");
const { resetOverleafStoreForTests, setOverleafTokenSaved, useOverleafTokenSaved } =
  await import("./overleafStore");

const environmentId = EnvironmentId.make("local");
const ID = "0123456789abcdef01234567";

const link = (connectionId: string, folder: string, root: string) => ({
  connectionId,
  checkoutRoot: root,
  folder,
  projectId: ID,
  branch: "master" as const,
  state: "active" as const,
  completedSyncCount: 0,
  createdAt: "2026-10-24T10:00:00.000Z",
  updatedAt: "2026-10-24T10:00:00.000Z",
  linkedHere: true,
});

function reset(tokenSaved: boolean) {
  resetOverleafStoreForTests();
  for (const mock of Object.values(client)) mock.mockReset();
  toasts.add.mockClear();
  client.readOverleafToken.mockResolvedValue({ saved: tokenSaved });
  client.readOverleafStatus.mockRejectedValue(new Error("offline"));
  projects.list = [];
}

describe("Settings ▸ Synced folders ▸ Overleaf", () => {
  it("saves and removes the token, and lists every project's linked folders", async () => {
    reset(false);
    projects.list = [
      { environmentId, id: "p1", title: "Thesis", workspaceRoot: "/work/thesis" },
      { environmentId, id: "p2", title: "Grant", workspaceRoot: "/work/grant" },
      {
        environmentId: EnvironmentId.make("remote"),
        id: "p3",
        title: "Elsewhere",
        workspaceRoot: "/r",
      },
    ];
    client.listOverleafConnections.mockImplementation(async (_environment, root: string) => ({
      connections: root === "/work/thesis" ? [link("c1", "paper", root)] : [],
    }));
    client.saveOverleafToken.mockResolvedValue({ saved: true });
    client.removeOverleafToken.mockResolvedValue({ saved: false });
    await using _screen = await render(<OverleafSyncedFolderRow environmentId={environmentId} />);

    await expect.element(page.getByText("No token saved")).toBeVisible();
    await page.getByRole("button", { name: "Toggle Overleaf details" }).click();
    await expect
      .element(page.getByRole("link", { name: "Create a token on Overleaf" }))
      .toBeVisible();
    await page.getByLabelText("Git token").fill("olp_secret");
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByText("Token saved", { exact: true })).toBeVisible();
    expect(client.saveOverleafToken).toHaveBeenCalledExactlyOnceWith(environmentId, "olp_secret");

    // Each project of this environment is asked for its links; only Thesis has one.
    await expect.element(page.getByText("paper")).toBeVisible();
    await expect.element(page.getByText("No folder is linked.")).not.toBeInTheDocument();
    expect(client.listOverleafConnections.mock.calls.map((call) => call[1]).toSorted()).toEqual([
      "/work/grant",
      "/work/thesis",
    ]);

    await page.getByRole("button", { name: "Remove" }).click();
    await expect.element(page.getByText("No token saved")).toBeVisible();
    expect(client.removeOverleafToken).toHaveBeenCalledOnce();
  });

  // regression: 7925469. Drives the store hook directly; clicking through the row flaked in CI.
  it("keeps a token save or removal over a status read that answers after it", async () => {
    reset(false);
    const reads: Array<PromiseWithResolvers<{ saved: boolean }>> = [];
    client.readOverleafToken.mockImplementation(() => {
      const read = Promise.withResolvers<{ saved: boolean }>();
      reads.push(read);
      return read.promise;
    });
    // Answers every read still out, then lets the view show what it decided.
    const answerReads = (answer: { saved: boolean } | Error) =>
      act(async () => {
        const pending = reads.splice(0);
        expect(pending.length).toBeGreaterThan(0);
        for (const read of pending) {
          if (answer instanceof Error) read.reject(answer);
          else read.resolve(answer);
        }
        await Promise.allSettled(pending.map((read) => read.promise));
      });
    const TokenStatus = () => {
      const token = useOverleafTokenSaved(environmentId);
      return <p role="status">{!token.loaded ? "unknown" : token.saved ? "saved" : "none"}</p>;
    };
    const status = page.getByRole("status");
    await using screen = await render(<TokenStatus />);
    // A read that fails says nothing about the token.
    await answerReads(new Error("offline"));
    await expect.element(status).toHaveTextContent("unknown");

    // Shown again, the view asks again; the save decides over that answer.
    await screen.rerender(<TokenStatus key="again" />);
    await act(async () => setOverleafTokenSaved(environmentId, true));
    await answerReads({ saved: false });
    await expect.element(status).toHaveTextContent("saved");

    // The removal decides over a read asked before it too.
    await screen.rerender(<TokenStatus key="second" />);
    await act(async () => setOverleafTokenSaved(environmentId, false));
    await answerReads({ saved: true });
    await expect.element(status).toHaveTextContent("none");
    // A later read that fails leaves the last known answer.
    await screen.rerender(<TokenStatus key="third" />);
    await answerReads(new Error("offline"));
    await expect.element(status).toHaveTextContent("none");
  });

  it("sets a damaged record aside knowingly, and keeps a newer release's held one", async () => {
    reset(true);
    projects.list = [{ environmentId, id: "p1", title: "Thesis", workspaceRoot: "/work/thesis" }];
    const newer = {
      recordId: "r-newer",
      kind: "newer" as const,
      folder: "/work/thesis/paper",
      unfinished: null,
      holds: "checkout" as const,
      setAside: "held" as const,
    };
    const damaged = {
      recordId: "r-damaged",
      kind: "damaged" as const,
      folder: "/work/grant/paper",
      unfinished: true,
      holds: "checkout" as const,
      setAside: "confirm" as const,
    };
    let unreadable: unknown[] = [newer, damaged];
    client.listOverleafConnections.mockImplementation(async () => ({
      connections: [],
      unreadableRecords: unreadable,
    }));
    client.setAsideUnreadableOverleafRecord.mockImplementation(async () => {
      unreadable = [newer];
      return { outcome: "set-aside" };
    });
    // The list on its own: the Settings row's opening animation is not under test.
    await using _screen = await render(<OverleafLinkedFolders environmentId={environmentId} />);
    await expect
      .element(page.getByText("Scient can't read 2 of its Overleaf link records."))
      .toBeVisible();
    await expect.element(page.getByText("/work/thesis/paper")).toBeVisible();
    await page.getByRole("button", { name: "Set aside anyway" }).click();
    await expect
      .poll(() => client.setAsideUnreadableOverleafRecord.mock.calls)
      .toEqual([
        [
          environmentId,
          { workspaceRoot: "/work/thesis", recordId: "r-damaged", acceptUnfinished: true },
        ],
      ]);
    // After a reload the held record is still shown, with no button.
    await expect.element(page.getByText("/work/grant/paper")).not.toBeInTheDocument();
    await expect.element(page.getByText("/work/thesis/paper")).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Set aside/ })).not.toBeInTheDocument();
  });
});
