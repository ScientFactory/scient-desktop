import { act, render } from "../../../test/render";
import "../../index.css";

import type { LiteratureWatchBriefing } from "@scientfactory/scient-sources";
import type { EnvironmentId, ScientLiteratureWatchResult } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { LiteratureWatchesView } from "./LiteratureWatches";
import { useLiteratureWatchList } from "./useLiteratureWatches";

const mocks = vi.hoisted(() => ({
  readLiteratureWatches: vi.fn(),
  readLiteratureWatch: vi.fn(),
  changeLiteratureWatch: vi.fn(),
}));

vi.mock("./sourcesCommands", () => ({ useCanChangeLibrary: () => true }));
vi.mock("./client", () => mocks);

const environmentId = "environment-1" as EnvironmentId;

function Harness() {
  const list = useLiteratureWatchList({ environmentId, root: "/library" });
  return (
    <div className="flex h-[640px] flex-col">
      <button type="button" onClick={() => void list.reload()}>
        Reload list
      </button>
      <LiteratureWatchesView
        environmentId={environmentId}
        root="/library"
        list={list}
        onOpenSource={() => undefined}
        onBack={() => undefined}
      />
    </div>
  );
}

const summary = {
  watchId: "watch-1",
  title: "Hippocampal replay",
  everyDays: 7,
  paused: false,
  lastBriefingAt: "2026-11-26T08:00:00.000Z",
  unread: 0,
};

function opened(services: LiteratureWatchBriefing["services"]): ScientLiteratureWatchResult {
  return {
    watch: {
      ...summary,
      request: "Replay in rodents and humans",
      services: services.map((service) => service.service),
      running: false,
      briefings: [
        {
          briefingId: "run-1",
          publishedAt: "2026-11-26T08:00:00.000Z",
          openedAt: "2026-11-26T09:00:00.000Z",
          services,
          screened: 0,
          items: [],
        },
      ],
    },
  };
}

const day = { from: "2026-10-27", to: "2026-11-26" };

describe("Watches", () => {
  it("offers Retry when the list cannot be read, then names a watch it could not read", async () => {
    mocks.readLiteratureWatches
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ watches: [summary], unread: 0, unreadable: 1 });
    await using screen = await render(<Harness />);
    await expect
      .element(screen.getByText("Watches could not be read.", { exact: false }))
      .toBeVisible();
    await expect
      .element(screen.getByText("No watches yet.", { exact: false }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect.element(screen.getByText("One watch couldn't be read.")).toBeVisible();
    await expect.element(screen.getByText("Hippocampal replay")).toBeVisible();
  });

  it("keeps Retry beside a list read earlier when a later read fails", async () => {
    mocks.readLiteratureWatches
      .mockReset()
      .mockResolvedValueOnce({ watches: [], unread: 0 })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ watches: [summary], unread: 0 });
    await using screen = await render(<Harness />);
    await expect.element(screen.getByText("No watches yet.", { exact: false })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Reload list" }));
    await expect
      .element(screen.getByText("Watches could not be read.", { exact: false }))
      .toBeVisible();
    await expect
      .element(screen.getByText("No watches yet.", { exact: false }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect.element(screen.getByText("Hippocampal replay")).toBeVisible();
    await expect
      .element(screen.getByText("Watches could not be read.", { exact: false }))
      .not.toBeInTheDocument();
  });

  it("does not bring a deleted watch back when an older list read lands last", async () => {
    const older = Promise.withResolvers<unknown>();
    const unopened = opened([
      { service: "openalex", ...day, status: "complete", found: 0, total: 0 },
    ]);
    const briefing = unopened.watch.briefings[0]!;
    mocks.readLiteratureWatches
      .mockReset()
      .mockResolvedValueOnce({ watches: [summary], unread: 1 })
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ watches: [], unread: 0 });
    mocks.readLiteratureWatch.mockReset().mockResolvedValue({
      watch: { ...unopened.watch, briefings: [{ ...briefing, openedAt: undefined }] },
    });
    mocks.changeLiteratureWatch.mockReset().mockResolvedValue({});
    await using screen = await render(<Harness />);
    await userEvent.click(screen.getByText("Hippocampal replay"));
    // Opening the unread briefing reads the list again; that read is still out when Delete lands.
    await vi.waitFor(() => expect(mocks.readLiteratureWatches).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole("button", { name: "Watch actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete watch" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));
    await expect.element(screen.getByText("No watches yet.", { exact: false })).toBeVisible();
    await act(async () => older.resolve({ watches: [summary], unread: 0 }));
    expect(screen.getByText("Hippocampal replay").query()).toBeNull();
    await expect.element(screen.getByText("No watches yet.", { exact: false })).toBeVisible();
  });

  it("never says nothing is new when a service did not answer, and offers Run now", async () => {
    mocks.readLiteratureWatches.mockResolvedValue({ watches: [summary], unread: 0 });
    mocks.readLiteratureWatch.mockResolvedValue(
      opened([
        { service: "pubmed", ...day, status: "failed", found: 0, error: "HTTP 503" },
        { service: "openalex", ...day, status: "complete", found: 0, total: 0 },
      ]),
    );
    mocks.changeLiteratureWatch.mockResolvedValue({});
    await using screen = await render(<Harness />);
    await userEvent.click(screen.getByText("Hippocampal replay"));
    await expect.element(screen.getByText("Couldn't check PubMed.")).toBeVisible();
    await expect.element(screen.getByText("No matches in what was searched.")).toBeVisible();
    await expect.element(screen.getByText("Nothing new this time.")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Run now" }));
    expect(mocks.changeLiteratureWatch).toHaveBeenCalledWith(environmentId, {
      root: "/library",
      watchId: "watch-1",
      change: { action: "run-now" },
    });
  });

  it("says nothing is new only after every service answered in full", async () => {
    mocks.readLiteratureWatches.mockResolvedValue({ watches: [summary], unread: 0 });
    mocks.readLiteratureWatch.mockResolvedValue(
      opened([{ service: "openalex", ...day, status: "complete", found: 0, total: 0 }]),
    );
    await using screen = await render(<Harness />);
    await userEvent.click(screen.getByText("Hippocampal replay"));
    await expect.element(screen.getByText("Nothing new this time.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Run now" })).not.toBeInTheDocument();
  });

  it("labels each service with its days and names the days it still owes", async () => {
    const nov = (date: number) =>
      new Date(Date.UTC(2026, 10, date)).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      });
    mocks.readLiteratureWatches.mockResolvedValue({ watches: [summary], unread: 0 });
    mocks.readLiteratureWatch.mockResolvedValue(
      opened([
        {
          service: "pubmed",
          from: "2026-11-01",
          to: "2026-11-30",
          status: "failed",
          found: 0,
          error: "HTTP 503",
          planned: [{ from: "2026-10-01", to: "2026-10-02" }, day],
          read: [{ from: "2026-11-01", to: "2026-11-12" }],
          waiting: [
            { from: "2026-10-01", to: "2026-10-02" },
            { from: "2026-11-13", to: "2026-11-30" },
          ],
        },
        { service: "openalex", from: "2026-11-20", to: "2026-11-30", status: "partial", found: 0 },
        {
          service: "arxiv",
          from: "2026-11-01",
          to: "2026-11-30",
          status: "partial",
          found: 0,
          read: [{ from: "2026-11-01", to: "2026-11-04" }],
          waiting: [{ from: "2026-11-13", to: "2026-11-30" }],
          blocked: [{ from: "2026-11-05", to: "2026-11-05" }],
        },
      ]),
    );
    mocks.changeLiteratureWatch.mockResolvedValue({});
    await using screen = await render(<Harness />);
    await userEvent.click(screen.getByText("Hippocampal replay"));
    await expect
      .element(
        screen.getByText(
          `PubMed ${nov(1)}–${nov(12)}, OpenAlex planned ${nov(20)}–${nov(30)}, arXiv ${nov(1)}–${nov(4)} · 0 screened`,
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText("OpenAlex: not every day was read.")).toBeVisible();
    await expect
      .element(screen.getByText(/PubMed: 20 days not read yet.*Later runs will retry/))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          `arXiv: 18 days not read yet (${nov(13)}–${nov(30)}). Later runs will retry.`,
        ),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          `arXiv: too many papers on ${nov(5)} to read in one run. Narrow the arXiv query to read them.`,
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Run now" })).toBeVisible();
    expect(screen.getByText("Nothing new this time.").query()).toBeNull();
  });

  it("does not call a briefing that searched no service nothing new", async () => {
    mocks.readLiteratureWatches.mockResolvedValue({ watches: [summary], unread: 0 });
    mocks.readLiteratureWatch.mockResolvedValue(opened([]));
    await using screen = await render(<Harness />);
    await userEvent.click(screen.getByText("Hippocampal replay"));
    await expect.element(screen.getByText("Nothing was searched.")).toBeVisible();
    expect(screen.getByText("Nothing new this time.").query()).toBeNull();
  });
});
