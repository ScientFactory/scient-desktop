import { act, render } from "../../../test/render";
import "../../index.css";

import {
  summarizeLiteratureWatchBriefing,
  type LiteratureWatchBriefing,
} from "@scientfactory/scient-sources";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ScientLiteratureWatchesResult,
  ScientLiteratureWatchRequest,
  ScientLiteratureWatchResult,
  ScientSourcesOverviewResult,
  ScientSourceDetailResult,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { openWholeLibrary } from "./librarySourceRequest";
import { ScientSourcesPanel } from "./ScientSourcesPanel";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  detail: vi.fn(),
  personalNote: vi.fn(),
  accountCommand: vi.fn(async () => undefined),
  toast: vi.fn(),
  watches: vi.fn(),
  watch: vi.fn(),
}));
vi.mock("./client", async (original) => ({
  ...(await original<typeof import("./client")>()),
  readScientSources: mocks.read,
  readScientSource: mocks.detail,
  readLiteratureWatches: mocks.watches,
  readLiteratureWatch: mocks.watch,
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
  mocks.watches.mockReset();
  mocks.watches.mockResolvedValue({ watches: [], unread: 0 });
  mocks.watch.mockReset();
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

const existingStudy: ScientSourceDetailResult = {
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

/** Two watches; the second one's earlier briefing holds a paper kept as `existingStudy`. */
function setupWatches() {
  const older = "2026-11-21T10:00:00.000Z";
  const newer = "2026-11-28T10:00:00.000Z";
  const briefing = (
    briefingId: string,
    publishedAt: string,
    items: LiteratureWatchBriefing["items"],
  ): LiteratureWatchBriefing => ({
    briefingId,
    publishedAt,
    openedAt: publishedAt,
    services: [
      { service: "pubmed", from: "2026-11-01", to: "2026-11-28", status: "complete", found: 1 },
    ],
    screened: 1,
    items,
  });
  const kept = {
    candidate: {
      candidateId: "c1",
      title: "Kept watch paper",
      authors: [],
      authorCount: 0,
      services: ["pubmed"],
      ids: { pmid: "2" },
    },
    why: "Matches the watch.",
    details: [],
    evidence: "abstract",
    triage: { action: "kept", at: older, by: "user", sourceId: existingStudy.sourceId },
  } as const;
  const briefings: Readonly<Record<string, ReadonlyArray<LiteratureWatchBriefing>>> = {
    "watch-a": [briefing("a-1", newer, [])],
    "watch-b": [briefing("b-2", newer, []), briefing("b-1", older, [kept])],
  };
  const watches = [
    { watchId: "watch-a", title: "Sleep spindles", everyDays: 7, paused: true, unread: 0 },
    { watchId: "watch-b", title: "Hippocampal replay", everyDays: 7, paused: true, unread: 0 },
  ];
  mocks.watches.mockResolvedValue({ watches, unread: 0 } satisfies ScientLiteratureWatchesResult);
  mocks.watch.mockImplementation(
    async (_environment: EnvironmentId, request: ScientLiteratureWatchRequest) => {
      const shown = briefings[request.watchId]!;
      return {
        watch: {
          ...watches.find((watch) => watch.watchId === request.watchId)!,
          request: "Follow a topic",
          services: ["pubmed"],
          queries: { pubmed: "topic[tiab]" },
          settingsVersion: "settings-1",
          running: false,
          briefings: shown.map(summarizeLiteratureWatchBriefing),
          briefing: shown.find((entry) => entry.briefingId === request.briefingId) ?? shown[0]!,
        },
      } satisfies ScientLiteratureWatchResult;
    },
  );
  return { older, newer };
}

const panel = (
  <ScientSourcesPanel
    environmentId={"environment-1" as EnvironmentId}
    threadId={"thread-1" as ThreadId}
    projectTitle="Test project"
    root="/project"
    onOpenPdf={() => {}}
  />
);

// The header keeps its height when the tab changes, so the list below never jumps.
it.each([420, 580])("keeps the header's height on every tab in a %ipx panel", async (width) => {
  setup();
  await using screen = await render(
    <div style={{ width, height: 600, display: "flex", flexDirection: "column" }}>
      <ScientSourcesPanel
        environmentId={"environment-1" as EnvironmentId}
        threadId={"thread-1" as ThreadId}
        projectTitle="Test project"
        root="/project"
        onOpenPdf={() => {}}
      />
    </div>,
    { router: false },
  );
  const tabs = screen.getByRole("group", { name: "Source scope" });
  await expect.element(tabs).toBeVisible();
  const row = tabs.element().parentElement!;
  const library = row.getBoundingClientRect().height;

  await userEvent.click(screen.getByRole("button", { name: "Watches" }));
  await expect.element(screen.getByRole("heading", { name: "No watches yet" })).toBeVisible();
  expect(row.getBoundingClientRect().height).toBe(library);
});

it.each([false, true])(
  "saves My note across a deferred metadata revision (left editor: %s)",
  async (leave) => {
    setup();
    let stored = existingStudy;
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

it("returns from a paper opened in the Library to the same watch, briefing and paper", async () => {
  setup();
  const { older, newer } = setupWatches();
  mocks.detail.mockResolvedValue(existingStudy);
  await using screen = await render(panel, { router: false });
  // The kept paper is in the whole Library, not in this project.
  await userEvent.click(screen.getByRole("button", { name: "My Library" }));
  await userEvent.click(screen.getByRole("button", { name: "Watches" }));
  await expect.element(screen.getByRole("heading", { name: "Sleep spindles" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "All watches" }));
  await userEvent.click(screen.getByRole("button", { name: /Hippocampal replay/u }));
  const shown = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  await userEvent.click(screen.getByRole("button", { name: shown(newer) }));
  await userEvent.click(page.getByRole("menuitem", { name: shown(older), exact: false }));
  await userEvent.click(screen.getByRole("button", { name: /Kept watch paper/u }));
  await userEvent.click(screen.getByRole("button", { name: "Open in Library" }));
  await expect.element(screen.getByRole("heading", { name: "Existing study" })).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Back to watch" }));
  await expect.element(screen.getByRole("heading", { name: "Hippocampal replay" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Kept watch paper" })).toBeVisible();
});

it("shows the watch a Library request names while Watches shows another", async () => {
  setup();
  setupWatches();
  await using screen = await render(panel, { router: false });
  await userEvent.click(screen.getByRole("button", { name: "Watches" }));
  await expect.element(screen.getByRole("heading", { name: "Sleep spindles" })).toBeVisible();

  await act(() =>
    openWholeLibrary({
      threadRef: scopeThreadRef("environment-1" as EnvironmentId, "thread-1" as ThreadId),
      root: "/project",
      watchId: "watch-b",
    }),
  );
  await expect.element(screen.getByRole("heading", { name: "Hippocampal replay" })).toBeVisible();
});
