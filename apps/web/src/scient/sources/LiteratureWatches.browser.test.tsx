import { render } from "../../../test/render";
import "../../index.css";

import type {
  EnvironmentId,
  ScientLiteratureWatchResult,
  ScientLiteratureWatchesResult,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { LiteratureWatchesView } from "./LiteratureWatches";
import { useLiteratureWatchList } from "./useLiteratureWatches";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<ScientLiteratureWatchesResult>>(),
  read: vi.fn<() => Promise<ScientLiteratureWatchResult>>(),
  probe: vi.fn(),
  create: vi.fn(),
  change: vi.fn(),
  navigate: vi.fn(),
  insert: vi.fn(),
  canChange: true,
}));

vi.mock("../../composerHandleContext", () => ({
  useComposerHandleContext: () => ({
    current: { getSendContext: () => ({}), insertTextAtStart: mocks.insert, focusAtEnd: vi.fn() },
  }),
}));

vi.mock("./client", async (original) => ({
  ...(await original<typeof import("./client")>()),
  readLiteratureWatches: mocks.list,
  readLiteratureWatch: mocks.read,
  probeLiteratureWatch: mocks.probe,
  createLiteratureWatch: mocks.create,
  changeLiteratureWatch: mocks.change,
}));

vi.mock("./sourcesCommands", async (original) => ({
  ...(await original<typeof import("./sourcesCommands")>()),
  useCanChangeLibrary: () => mocks.canChange,
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));

function Harness(props: {
  readonly onOpenSource?: (sourceId: string) => void;
  readonly onAddToProject?: (sourceId: string) => Promise<void>;
}) {
  const list = useLiteratureWatchList({
    environmentId: "env-1" as EnvironmentId,
    root: "/tmp/project",
  });
  const [creatingWatch, setCreatingWatch] = useState(false);
  return (
    <div className="flex h-screen w-screen flex-col">
      <LiteratureWatchesView
        environmentId={"env-1" as EnvironmentId}
        root="/tmp/project"
        list={list}
        creatingWatch={creatingWatch}
        onCreatingWatchChange={setCreatingWatch}
        onOpenSource={(sourceId) => props.onOpenSource?.(sourceId)}
        {...(props.onAddToProject ? { onAddToProject: props.onAddToProject } : {})}
      />
    </div>
  );
}

const sampleWatch = (): ScientLiteratureWatchResult => ({
  watch: {
    watchId: "watch-1",
    title: "Hippocampal replay",
    request: "Hippocampal replay in rodents and humans",
    details: "Species and sample size",
    everyDays: 7,
    paused: false,
    running: false,
    unread: 1,
    lastBriefingAt: "2026-12-01T10:00:00Z",
    services: ["pubmed"],
    queries: { pubmed: "hippocampal replay[tiab]" },
    settingsVersion: "ver-1",
    briefings: [
      {
        briefingId: "run-1",
        publishedAt: "2026-12-01T10:00:00Z",
        itemCount: 2,
        screened: 12,
        keptCount: 0,
        dismissedCount: 0,
      },
    ],
    briefing: {
      briefingId: "run-1",
      publishedAt: "2026-12-01T10:00:00Z",
      instructions: {
        request: "Hippocampal replay in rodents and humans",
        details: "Species and sample size",
      },
      queries: { pubmed: "hippocampal replay[tiab]" },
      services: [
        {
          service: "pubmed",
          from: "2026-11-01",
          to: "2026-12-01",
          status: "complete",
          found: 12,
          total: 12,
          planned: [{ from: "2026-11-01", to: "2026-12-01" }],
          read: [{ from: "2026-11-01", to: "2026-12-01" }],
        },
      ],
      screened: 12,
      summary: "Dopamine and neocortical coupling both track ripples [c1, c2].",
      items: [
        {
          candidate: {
            candidateId: "c1",
            title: "Ventral striatal dopamine increases following hippocampal ripples",
            authors: ["Janssen MA", "Smith B"],
            authorCount: 2,
            venue: "Current Biology",
            published: "2026-11-24",
            ids: { doi: "10.1016/j.cub.2026.01.001" },
            services: ["pubmed"],
            kinds: ["Journal Article"],
          },
          why: "Links offline ripples to ventral-striatal dopamine.",
          details: ["Species: mice (n=14)"],
          evidence: "abstract",
          abstractExcerpt: "We measured GRAB-DA2m photometry during ripples.",
        },
        {
          candidate: {
            candidateId: "c2",
            title: "Human neocortical ripple coupling in visual short-term memory",
            authors: ["Liu J"],
            authorCount: 1,
            venue: "eLife",
            published: "2026-11",
            ids: { doi: "10.7554/eLife.99999" },
            services: ["pubmed"],
            kinds: ["Review"],
            existingSourceId: "src-existing-2",
          },
          why: "Shows human intracranial ripple-cortex coupling.",
          details: ["Species: humans"],
          evidence: "abstract",
        },
      ],
    },
  },
});

function resetMocks() {
  vi.clearAllMocks();
  mocks.canChange = true;
  mocks.change.mockResolvedValue({});
}

describe("LiteratureWatchesView v2", () => {
  it("lets a user create a watch manually with live query probe preview", async () => {
    resetMocks();
    mocks.list.mockResolvedValue({ watches: [], unread: 0 });
    mocks.probe.mockResolvedValue({
      services: [
        {
          service: "pubmed",
          status: "ok",
          from: "2026-11-02",
          to: "2026-12-02",
          count: 34,
          sampleTitles: ["Replay and memory consolidation in CA1"],
        },
      ],
    });
    mocks.create.mockResolvedValue({ watchId: "watch-new", firstRunStarted: true });
    mocks.read.mockResolvedValue(sampleWatch());

    await using _screen = await render(<Harness />);
    await expect.element(page.getByText("No watches yet")).toBeVisible();
    expect(page.getByRole("navigation", { name: "Watches" }).query()).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "New watch" }).first());

    await userEvent.fill(page.getByLabelText("Title"), "CA1 replay");
    await userEvent.fill(page.getByLabelText("What to look for"), "CA1 replay studies");
    await userEvent.fill(page.getByLabelText("PubMed"), "hippocampal replay[tiab]");

    await userEvent.click(page.getByRole("button", { name: "Test queries (30 days)" }));
    await expect.element(page.getByText(/34 papers in the last 30 days/)).toBeVisible();
    await expect.element(page.getByText("Replay and memory consolidation in CA1")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Create & run" }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("ignores an obsolete preview and keeps the draft until chat accepts it", async () => {
    resetMocks();
    mocks.list.mockResolvedValue({ watches: [], unread: 0 });
    const pending = Promise.withResolvers<unknown>();
    mocks.probe.mockReturnValueOnce(pending.promise);
    await using _screen = await render(<Harness />);
    await userEvent.click(page.getByRole("button", { name: "New watch" }).first());
    await userEvent.fill(page.getByLabelText("What to look for"), "Replay studies");
    await userEvent.fill(page.getByLabelText("PubMed"), "old query");
    const probe = page.getByRole("button", { name: "Test queries (30 days)" });
    await userEvent.click(probe);
    await userEvent.fill(page.getByLabelText("PubMed"), "new query");
    pending.resolve({
      services: [{ service: "pubmed", status: "ok", count: 34, sampleTitles: ["Obsolete result"] }],
    });
    await expect.element(probe).toBeEnabled();
    expect(page.getByText("Obsolete result").query()).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Daily" }));
    const chat = page.getByRole("dialog").getByRole("button", { name: "Set up in chat" });
    mocks.insert.mockReturnValueOnce(false).mockReturnValueOnce(true);
    await userEvent.click(chat);
    await expect.element(page.getByLabelText("PubMed")).toHaveValue("new query");
    await userEvent.click(chat);
    expect(mocks.insert.mock.lastCall?.[0]).toContain("Replay studies");
    expect(mocks.insert.mock.lastCall?.[0]).toContain("new query");
    expect(mocks.insert.mock.lastCall?.[0]).toContain("Run daily.");
    await expect.element(chat).not.toBeInTheDocument();
  });

  it("hands cleared settings to chat as explicit removals", async () => {
    resetMocks();
    const { watch } = sampleWatch();
    const { watchId, title, everyDays, paused, unread } = watch;
    mocks.list.mockResolvedValue({
      watches: [{ watchId, title, everyDays, paused, unread }],
      unread,
    });
    mocks.read.mockResolvedValue({ watch });
    mocks.insert.mockReturnValueOnce(true);
    await using _screen = await render(<Harness />);
    await page.viewport(860, 760);
    await userEvent.click(page.getByRole("button", { name: "Settings" }));
    await userEvent.fill(page.getByLabelText(/What to extract per paper/), "");
    await userEvent.fill(page.getByLabelText("PubMed"), "");
    await userEvent.fill(page.getByLabelText("OpenAlex"), "replay");
    await userEvent.click(page.getByRole("button", { name: "Refine in chat" }));
    expect(mocks.insert.mock.lastCall?.[0]).toContain("Clear the per-paper instructions");
    expect(mocks.insert.mock.lastCall?.[0]).toContain("pubmed: remove query");
    expect(mocks.insert.mock.lastCall?.[0]).toContain("openalex: replay");
  });

  it("renders grouped citations, numbered papers, editable notes, and existing Library badge", async () => {
    resetMocks();
    mocks.list.mockResolvedValue({
      watches: [
        {
          watchId: "watch-1",
          title: "Hippocampal replay",
          everyDays: 7,
          paused: false,
          unread: 1,
          lastBriefingAt: "2026-12-01T10:00:00Z",
        },
      ],
      unread: 1,
    });
    mocks.read.mockResolvedValue(sampleWatch());
    const openedSource = vi.fn();

    await using _screen = await render(<Harness onOpenSource={openedSource} />);

    // Grouped citation [c1, c2] renders as two clickable [1] and [2] buttons
    await expect.element(page.getByText("What we learned")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Inspect Ventral striatal/ }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Inspect Human neocortical/ }))
      .toBeVisible();

    // Clicking [1] opens PaperInspector, where user can add a note directly
    await userEvent.click(page.getByRole("button", { name: /Inspect Ventral striatal/ }));
    await expect.element(page.getByText("Paper 1 of 2")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Add note" }));
    await userEvent.fill(
      page.getByPlaceholder("Write a note about this paper or a preference for future runs…"),
      "Check photometry controls",
    );
    await userEvent.click(page.getByRole("button", { name: "Save note" }));
    expect(mocks.change).toHaveBeenCalledWith(
      "env-1",
      expect.objectContaining({
        watchId: "watch-1",
        change: {
          action: "note",
          briefingId: "run-1",
          candidateId: "c1",
          note: "Check photometry controls",
        },
      }),
    );

    // Paper 2 already exists in Library -> shows Open in Library immediately
    await userEvent.click(page.getByRole("button", { name: "Next paper" }));
    await expect.element(page.getByText("Paper 2 of 2")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Open in Library" }));
    expect(openedSource).toHaveBeenCalledWith("src-existing-2");
  });

  const nothingNew = "Nothing new this time.";
  const noMatches = "No matches in what was searched.";
  it.each([
    { case: "every service answered in full", openalex: {}, says: nothingNew },
    {
      case: "a service failed",
      openalex: { status: "failed", error: "HTTP 503" },
      says: noMatches,
    },
    {
      case: "a service has blocked days",
      openalex: { blocked: [{ from: "2026-11-20", to: "2026-11-20" }] },
      says: noMatches,
    },
  ] as const)("says nothing is new only when it is sure ($case)", async ({ openalex, says }) => {
    resetMocks();
    mocks.list.mockResolvedValue({
      watches: [
        { watchId: "watch-1", title: "Hippocampal replay", everyDays: 7, paused: false, unread: 0 },
      ],
      unread: 0,
    });
    const { watch } = sampleWatch();
    const { summary: _summary, ...briefing } = watch.briefing!;
    const answered = {
      from: "2026-11-01",
      to: "2026-12-01",
      status: "complete",
      found: 0,
    } as const;
    mocks.read.mockResolvedValue({
      watch: {
        ...watch,
        briefing: {
          ...briefing,
          openedAt: "2026-12-01T11:00:00Z",
          services: [
            { service: "pubmed", ...answered },
            { service: "openalex", ...answered, ...openalex },
          ],
          screened: 0,
          items: [],
        },
      },
    });

    await using _screen = await render(<Harness />);
    await expect.element(page.getByText(says)).toBeVisible();
    expect(page.getByText(says === nothingNew ? noMatches : nothingNew).query()).toBeNull();
  });
});
