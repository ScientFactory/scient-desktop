import { render } from "../../../test/render";
import "../../index.css";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientSourcesOverviewResult,
  ScientSourceDetailResult,
} from "@t3tools/contracts/scientSources";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { filePapers, LibraryNavigator, type NavigatorProps } from "./NestedLibraries";
import { ScientSourcesPanel } from "./ScientSourcesPanel";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  detail: vi.fn(),
  personalNote: vi.fn(),
  accountCommand: vi.fn(async () => undefined),
  toast: vi.fn(),
  organize: vi.fn(),
}));
vi.mock("./client", async (original) => ({
  ...(await original<typeof import("./client")>()),
  readScientSources: mocks.read,
  organizeScientSources: mocks.organize,
  readScientSource: mocks.detail,
  updateScientSourcePersonalNote: mocks.personalNote,
}));
vi.mock("../../localApi", async (original) => ({
  ...(await original<typeof import("../../localApi")>()),
  readLocalApi: () => ({ contextMenu: { show: vi.fn() } }),
}));
vi.mock("./sourcesCommands", async (original) => ({
  ...(await original<typeof import("./sourcesCommands")>()),
  useCanChangeLibrary: () => true,
  useCanRunSourcesCommand: () => true,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => "environment-1",
  useEnvironment: (environmentId: string) => ({
    label: environmentId === "environment-1" ? "This Mac" : "lab-server",
  }),
}));
vi.mock("../accounts/useAccounts", () => ({
  useAccounts: () => ({ data: null }),
  usePasswordStorePermission: () => true,
  useAccountCommand: () => mocks.accountCommand,
}));
vi.mock("../accounts/University", () => ({
  UniversityCrest: () => null,
  UniversityPicker: () => null,
}));
vi.mock("../accounts/PaperRequests", () => ({ PaperQueueBand: () => null }));
vi.mock("./useManagedBibliography", () => ({ useManagedBibliography: () => ({ status: null }) }));
vi.mock("./useLibraryMoveStatus", () => ({ useLibraryMoveStatus: () => ({ line: null }) }));
vi.mock("../../components/ui/toast", () => ({
  toastManager: { add: mocks.toast, close: vi.fn() },
  anchoredToastManager: { add: vi.fn(), close: vi.fn() },
  stackedThreadToast: (toast: unknown) => toast,
}));
vi.mock("./ZoteroSync", () => ({ useZoteroSync: () => ({}), ZoteroRefreshDialog: () => null }));
vi.mock("./SourceReference", () => ({ SourceReference: () => null }));
vi.mock("./SourceFullTextResults", () => ({
  SourceFullTextResults: (props: { readonly query: string }) =>
    props.query ? <p>In the PDFs: {props.query}</p> : null,
}));
vi.mock("../../hooks/useLiveRefresh", () => ({ useLiveRefresh: () => undefined }));

function setup() {
  mocks.read.mockReset();
  mocks.detail.mockReset();
  mocks.personalNote.mockReset();
  mocks.toast.mockReset();
  mocks.read.mockImplementation(
    async (_environment, _root, scope) =>
      ({
        projectState: "initialized",
        issues: [],
        recordDiagnostics: [],
        activeOperation: null,
        scopes: {
          listed: scope === "library" ? "library" : "project",
          project: 0,
          library: 1,
        },
        records:
          scope === "library"
            ? [
                {
                  sourceId: "paper",
                  revision: 1,
                  type: "article",
                  title: "Existing study",
                  creators: [],
                  issuedYear: 2024,
                  identifiers: [],
                  containerTitle: null,
                  url: null,
                  externalReferences: [],
                  attachments: [],
                  importedAt: "2026-11-01T00:00:00.000Z",
                  pinned: false,
                },
              ]
            : [],
      }) satisfies ScientSourcesOverviewResult,
  );
}

it.each([false, true])(
  "saves My note across a deferred metadata revision (left editor: %s)",
  async (leave) => {
    setup();
    const initial: ScientSourceDetailResult = {
      formatVersion: 1,
      projectId: "project",
      sourceId: "paper",
      revision: 1,
      type: "article",
      title: "Existing study",
      creators: [],
      issuedRaw: null,
      issuedYear: 2024,
      identifiers: [],
      abstract: null,
      containerTitle: null,
      publisher: null,
      volume: null,
      issue: null,
      pages: null,
      language: null,
      url: null,
      tags: [],
      externalReferences: [],
      attachments: [],
      fieldProvenance: [],
      importedAt: "2026-11-01T00:00:00.000Z",
      note: null,
      projectNote: null,
      personalNote: null,
      pinned: false,
    };
    let stored = initial;
    mocks.detail.mockImplementation(async () => stored);
    const gate = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    mocks.personalNote.mockImplementation(async (_environment, request) => {
      await gate.promise;
      const outcome = request.expectedNote === stored.personalNote ? "updated" : "stale";
      if (outcome === "updated")
        stored = { ...stored, revision: stored.revision + 1, personalNote: request.note };
      finished.resolve();
      return { outcome, record: stored };
    });
    await using screen = await render(
      <ScientSourcesPanel
        environmentId={"environment-1" as EnvironmentId}
        threadId={"thread-1" as ThreadId}
        projectTitle="Test project"
        root="/project"
        onOpenPdf={() => {}}
      />,
      { router: false },
    );
    await userEvent.click(screen.getByRole("button", { name: "Choose from Library" }));
    await userEvent.click(screen.getByRole("button", { name: /Existing study/u }));
    // One input per edit: a pause between typed keys on a slow runner autosaves a half-typed note.
    await userEvent.fill(page.getByRole("textbox", { name: "My note" }), "My draft");
    await userEvent.tab();
    await vi.waitFor(() => expect(mocks.personalNote).toHaveBeenCalledTimes(1));
    stored = { ...stored, revision: 2, title: "Corrected title" };
    if (leave) await userEvent.click(screen.getByRole("button", { name: /Back/u }));
    gate.resolve();
    await finished.promise;
    expect(stored).toMatchObject({
      revision: 3,
      title: "Corrected title",
      personalNote: "My draft",
    });
    if (!leave) {
      // The editor took the saved note as its own: the next edit is saved against it.
      await userEvent.click(page.getByRole("button", { name: "Edit my note" }));
      await userEvent.fill(page.getByRole("textbox", { name: "My note" }), "My draft, again");
      await userEvent.tab();
      await vi.waitFor(() => expect(mocks.personalNote).toHaveBeenCalledTimes(2));
      expect(mocks.personalNote.mock.calls[1]?.[1]).toMatchObject({
        expectedRevision: 3,
        expectedNote: "My draft",
        note: "My draft, again",
      });
      // Both saves are one editing session, which the Library keeps as one version.
      const sessions = mocks.personalNote.mock.calls.map(([, request]) => request.noteSession);
      expect(sessions[0]).toEqual(expect.any(String));
      expect(sessions[1]).toBe(sessions[0]);
      await mocks.personalNote.mock.results[1]?.value;
      expect(stored.personalNote).toBe("My draft, again");
      await expect.element(page.getByText("Saved elsewhere")).not.toBeInTheDocument();
    } else {
      expect(mocks.personalNote).toHaveBeenCalledTimes(1);
    }
  },
);

it("shows a shared paper once, groups it by library and opens a child", async () => {
  await page.viewport(680, 580);
  window.localStorage.removeItem("scient.library.views.environment-1");
  setup();
  const sample = await mocks.read(null, null, "library");
  const libraries = [
    { id: ".", name: ".", parent: ".", root: "/project", sourceIds: [] },
    ...["Cardiology", "Neurology"].map((name) => ({
      name,
      id: name,
      parent: ".",
      root: "/project/" + name,
      sourceIds: ["paper"],
    })),
  ];
  mocks.read.mockImplementation(async (_environment, root) => ({
    ...sample,
    libraries,
    scopes: { listed: "project", project: 1, library: 1 },
    records: sample.records.map((r: ScientSourcesOverviewResult["records"][number]) => ({
      ...r,
      pinned: root !== "/project",
    })),
  }));
  await using screen = await render(
    <div
      className="bg-background text-foreground"
      style={{ width: 580, height: 500, display: "flex", flexDirection: "column" }}
    >
      <ScientSourcesPanel
        environmentId={"environment-1" as EnvironmentId}
        threadId={"thread-1" as ThreadId}
        projectTitle="Medicine"
        root="/project"
        onOpenPdf={() => {}}
      />
    </div>,
    { router: false },
  );
  await expect.element(screen.getByText("Existing study")).toBeVisible();
  const capture = async (name: string) => {
    const dir = import.meta.env.VITE_SCIENT_NESTED_SHOTS;
    if (!dir) return;
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    const frame = screen.container.firstElementChild as HTMLElement;
    const width = frame.style.width;
    const prior = document.body.style.background;
    document.body.style.background = "var(--background)";
    try {
      for (const [suffix, dark, narrow] of [
        ["", false, false],
        ["-dark", true, false],
        ["-narrow", false, true],
        ["-narrow-dark", true, true],
      ] as const) {
        root.classList.toggle("dark", dark);
        frame.style.width = narrow ? "320px" : width;
        await vi.waitFor(() => expect(frame.clientWidth).toBe(narrow ? 320 : 580));
        await Promise.allSettled(
          document
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .map((a) => a.finished),
        );
        await page.screenshot({ path: dir + "/" + name + suffix + ".png" });
      }
    } finally {
      document.body.style.background = prior;
      frame.style.width = width;
      root.classList.toggle("dark", wasDark);
    }
  };
  await capture("combined");
  await userEvent.click(screen.getByRole("button", { name: "More Library actions" }));
  await userEvent.hover(page.getByRole("menuitem", { name: "Export", exact: true }));
  await expect.element(page.getByText("Export 1 shown")).toBeVisible();
  await expect
    .element(page.getByText("Only this library, including PDFs and highlights"))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{Escape}");
  mocks.organize
    .mockReset()
    .mockResolvedValueOnce({
      outcome: "updated",
      pinChanges: [
        { outcome: "pinned", pin: { sourceId: "paper", citationKey: "Study", pinnedAt: "t1" } },
      ],
    })
    .mockResolvedValueOnce({ outcome: "updated", pinChanges: [{ outcome: "unpinned" }] });
  const item = screen.getByText("Existing study").element().closest('[draggable="true"]')!;
  const dataTransfer = new DataTransfer();
  const send = (el: Element, type: string) =>
    el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  send(item, "dragstart");
  await expect.element(page.getByRole("checkbox", { name: "Add to Medicine" })).toBeVisible();
  await vi.waitFor(() => {
    const target = page.getByRole("checkbox", { name: "Add to Medicine" }).element();
    const rect = target.getBoundingClientRect();
    expect(
      target.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
    ).toBe(true);
  });
  await capture("filing");
  send(page.getByRole("checkbox", { name: "Add to Medicine" }).element(), "drop");
  send(item, "dragend");
  await vi.waitFor(() =>
    expect(mocks.organize).toHaveBeenCalledWith("environment-1", {
      root: "/project",
      change: {
        action: "change-pins",
        withUndo: true,
        changes: [{ action: "pin", sourceId: "paper" }],
      },
    }),
  );
  await vi.waitFor(() =>
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Added to libraries" }),
    ),
  );
  await mocks.toast.mock.calls
    .find(([toast]) => toast.title === "Added to libraries")![0]
    .actionProps.onClick();
  expect(mocks.organize).toHaveBeenLastCalledWith("environment-1", {
    root: "/project",
    change: {
      action: "change-pins",
      changes: [
        {
          action: "unpin",
          expectedSourceId: "paper",
          expectedPinnedAt: "t1",
          citationKey: "Study",
        },
      ],
    },
  });
  await userEvent.click(screen.getByRole("button", { name: "Medicine" }));
  await capture("picker");
  await userEvent.click(page.getByText("Group by library"));
  await userEvent.keyboard("{Escape}");
  // The closing navigator keeps its library tree (a "Medicine" toggle) until its exit ends.
  await expect
    .element(page.getByRole("searchbox", { name: "Search libraries" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByText("Existing study").elements()).toHaveLength(2));
  await capture("groups");
  await userEvent.click(screen.getByRole("button", { name: "Medicine" }));
  await userEvent.click(page.getByRole("button", { name: /^Cardiology 1$/u }).last());
  await expect
    .element(screen.getByRole("button", { name: "Cardiology", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("Existing study")).toBeVisible();
  const read = mocks.read.getMockImplementation()!;
  mocks.read.mockImplementation(async (...args) => {
    if (args[1] === "/project/Neurology") throw new Error("Library no longer exists.");
    return read(...args);
  });
  await userEvent.click(screen.getByRole("button", { name: "Cardiology", exact: true }));
  await userEvent.click(page.getByRole("button", { name: /^Neurology 1$/u }).last());
  const back = screen.getByRole("button", { name: "Back to project library" });
  await expect.element(back).toBeVisible();
  await capture("recovery");
  await userEvent.click(back);
  await expect.element(screen.getByRole("button", { name: "Medicine", exact: true })).toBeVisible();
  await expect.element(screen.getByText("Existing study").first()).toBeVisible();
});

it("reports partial filing once and only undoes new pins", async () => {
  setup();
  mocks.organize
    .mockReset()
    .mockResolvedValueOnce({
      pinChanges: [
        { outcome: "pinned", pin: { sourceId: "paper", citationKey: "Study", pinnedAt: "t1" } },
      ],
    })
    .mockRejectedValueOnce(new Error("Missing library"))
    .mockResolvedValueOnce({ pinChanges: [] });
  const refresh = vi.fn(async () => {});
  await filePapers(
    "environment-1" as EnvironmentId,
    ["/a", "/b"],
    ["paper"],
    refresh,
    {
      added: "Added",
      failed: "Check memberships",
      undo: "Undo",
      unchanged: "Kept",
    },
    mSource,
  );
  expect(mocks.toast).toHaveBeenCalledTimes(1);
  const toast = mocks.toast.mock.calls[0]![0];
  expect(toast).toMatchObject({ type: "error", title: "Check memberships" });
  await toast.actionProps.onClick();
  expect(mocks.organize).toHaveBeenLastCalledWith("environment-1", {
    root: "/a",
    change: {
      action: "change-pins",
      changes: [
        {
          action: "unpin",
          citationKey: "Study",
          expectedSourceId: "paper",
          expectedPinnedAt: "t1",
        },
      ],
    },
  });
});

it("confirms both endpoints before a move and asks before converting a linked library", async () => {
  setup();
  mocks.organize.mockReset().mockResolvedValue({});
  const config: NavigatorProps = {
    environmentId: "environment-1" as EnvironmentId,
    target: { owner: "/project", root: "/project", title: "Medicine" },
    nodes: [
      { id: ".", parent: ".", root: "/project", name: "Medicine", sourceIds: ["paper"] },
      {
        id: "course",
        parent: ".",
        root: "/child",
        name: "Course",
        folder: "Course",
        sourceIds: [],
      },
    ],
    direct: false,
    group: false,
    pinned: true,
    write: true,
    dragging: false,
    selection: ["paper"],
    refresh: vi.fn(async () => {}),
    stop: vi.fn(),
    select: vi.fn(),
    toggleDirect: vi.fn(),
    toggleGroup: vi.fn(),
    togglePin: vi.fn(),
  };
  await using screen = await render(<LibraryNavigator config={config} inline />, { router: false });
  const click = (name: string) =>
    userEvent.click(screen.getByRole("button", { name, exact: true }));
  await userEvent.click(screen.getByRole("checkbox", { name: "Add to Course" }));
  await click("Move instead…");
  expect(screen.container.textContent).toContain("from Medicine to Course");
  expect(mocks.organize).not.toHaveBeenCalled();
  await click("Move papers");
  expect(mocks.organize).toHaveBeenCalledWith("environment-1", {
    root: "/project",
    change: { action: "move-papers", destination: "course", sourceIds: ["paper"] },
  });
  await click("Edit Course");
  await click("Convert to project…");
  expect(mocks.organize).toHaveBeenCalledTimes(1);
  await click("Create project");
  expect(mocks.organize).toHaveBeenLastCalledWith("environment-1", {
    root: "/project",
    change: { action: "promote-library", id: "course" },
  });
  await vi.waitFor(() =>
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })),
  );
  expect(config.select).not.toHaveBeenCalled();
});

it("opens a project inside this one as itself and edits only this project's sublibraries", async () => {
  setup();
  const select = vi.fn();
  const child = { projectId: "p-thesis", sourceIds: ["paper"] };
  const config: NavigatorProps = {
    environmentId: "environment-1" as EnvironmentId,
    target: { owner: "/lab", root: "/lab", title: "Lab" },
    nodes: [
      { id: ".", parent: ".", root: "/lab", name: "Lab", sourceIds: ["paper"] },
      { id: "course", parent: ".", root: "/course", name: "Course", sourceIds: [] },
      { ...child, id: "project:p", parent: ".", root: "/lab/thesis", name: "Thesis" },
      { ...child, id: "project:p/m", parent: "project:p", root: "/methods", name: "Methods" },
    ],
    direct: false,
    group: false,
    pinned: true,
    write: true,
    dragging: false,
    selection: ["paper"],
    refresh: vi.fn(async () => {}),
    stop: vi.fn(),
    select,
    toggleDirect: vi.fn(),
    toggleGroup: vi.fn(),
    togglePin: vi.fn(),
  };
  await using screen = await render(<LibraryNavigator config={config} inline />, { router: false });
  await expect.element(screen.getByRole("button", { name: "Edit Course" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Edit Thesis" })).not.toBeInTheDocument();
  // A paper can be added to the other project's list; moving stays within one project.
  await userEvent.click(screen.getByRole("checkbox", { name: "Add to Thesis" }));
  await expect
    .element(screen.getByRole("button", { name: "Add to selected libraries" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Move instead…" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /^Methods/u }));
  expect(select).toHaveBeenLastCalledWith({
    owner: "/lab/thesis",
    title: "Thesis",
    root: "/methods",
  });
});

it("opens a saved copy only a project inside this one has in that project", async () => {
  setup();
  const sample = await mocks.read(null, null, "library");
  mocks.detail.mockImplementation(async (_environment, { sourceId }) => ({
    ...sample.records[0],
    fromSnapshot: true,
    pinned: true,
    formatVersion: 1,
    projectId: "p",
    sourceId,
    issuedRaw: null,
    abstract: "Only the saved copy says this.",
    publisher: null,
    volume: null,
    issue: null,
    pages: null,
    language: null,
    tags: [],
    fieldProvenance: [],
    note: null,
    projectNote: null,
    personalNote: null,
  }));
  // The other project's list comes late, after the panel already shows it as chosen.
  const late = Promise.withResolvers<void>();
  const overview = (root: string) => ({
    ...sample,
    libraries: [
      { id: ".", name: ".", parent: ".", root: "/lab", sourceIds: [] },
      {
        id: "project:p",
        name: "Thesis",
        parent: ".",
        root: "/lab/thesis",
        projectId: "p",
        sourceIds: ["paper"],
      },
    ],
    scopes: { listed: "project", project: 1, library: 0 },
    records: sample.records.map((r: ScientSourcesOverviewResult["records"][number]) => ({
      ...r,
      fromSnapshot: true,
      pinned: root === "/lab/thesis",
    })),
  });
  mocks.read.mockImplementation(async (_environment, root) => {
    if (root === "/lab/thesis") await late.promise;
    return overview(root);
  });
  await using screen = await render(
    <div style={{ width: 580, height: 500, display: "flex", flexDirection: "column" }}>
      <ScientSourcesPanel
        environmentId={"environment-1" as EnvironmentId}
        threadId={"thread-1" as ThreadId}
        projectTitle="Lab"
        root="/lab"
        onOpenPdf={() => {}}
      />
    </div>,
    { router: false },
  );
  await userEvent.click(screen.getByText("Existing study"));
  await vi.waitFor(() =>
    expect(mocks.read.mock.calls.some(([, root]) => root === "/lab/thesis")).toBe(true),
  );
  late.resolve();
  await expect.element(screen.getByText("Only the saved copy says this.")).toBeVisible();
  for (const [, input] of mocks.detail.mock.calls)
    expect(input).toMatchObject({ root: "/lab/thesis", sourceId: "paper" });
});
