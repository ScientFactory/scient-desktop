import { render } from "../../../test/render";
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
    await expect
      .element(screen.getByText("Couldn't check PubMed. The next run searches these days again."))
      .toBeVisible();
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
});
