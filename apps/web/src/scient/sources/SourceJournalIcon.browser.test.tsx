import { act, render, stubGlobal } from "../../../test/render";
import "../../index.css";

import {
  EnvironmentId,
  type ScientSourceJournalIconResult,
  type ScientSourcesOverviewResult,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { SourceJournalCover } from "./SourceJournalIcon";

type SourceRecord = ScientSourcesOverviewResult["records"][number];
type JournalIcon = NonNullable<ScientSourceJournalIconResult["icon"]> & { url: string };
const environmentId = EnvironmentId.make("journal-cover-test");
const record: SourceRecord = {
  sourceId: "source-test",
  revision: 1,
  type: "article",
  title: "An article",
  creators: [],
  issuedYear: 2026,
  identifiers: [{ scheme: "doi", value: "10.1000/example" }],
  containerTitle: "Example Journal",
  publisher: "Example Publisher",
  url: "https://journal.example/article",
  externalReferences: [],
  attachments: [],
  importedAt: "2026-11-10T00:00:00.000Z",
};
const firstUrl = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="blue"/></svg>')}`;
const secondUrl = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="8" fill="red"/></svg>')}`;

function icon(url = firstUrl) {
  return {
    url,
    relativeUrl: "/api/assets/journal-test",
    expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
    journalTitle: "Example Journal",
  };
}

it.each(["missing", "failed"] as const)(
  "does not let a %s source lookup suppress another paper in the same venue",
  async (outcome) => {
    using _observer = stubGlobal("IntersectionObserver", undefined);
    const resolveIcon = vi
      .fn()
      .mockImplementationOnce(async () => {
        if (outcome === "failed") throw new Error("offline");
        return null;
      })
      .mockResolvedValue(icon());
    // These covers have no routing behavior.
    await using screen = await render(
      <SourceJournalCover
        environmentId={environmentId}
        root="/project"
        record={{ ...record, sourceId: "without-doi", identifiers: [], url: null }}
        resolveIcon={resolveIcon}
      />,
      { router: false },
    );
    await vi.waitFor(() => expect(resolveIcon).toHaveBeenCalledTimes(1));
    await screen.rerender(
      <SourceJournalCover
        environmentId={environmentId}
        root="/project"
        record={record}
        resolveIcon={resolveIcon}
      />,
    );
    await vi.waitFor(() =>
      expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(firstUrl),
    );
  },
);

it("retries a previously unresolvable source immediately when its DOI arrives", async () => {
  using _observer = stubGlobal("IntersectionObserver", undefined);
  const resolveIcon = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(icon());
  // This cover has no routing behavior.
  await using screen = await render(
    <SourceJournalCover
      environmentId={environmentId}
      root="/project"
      record={{ ...record, identifiers: [], url: null }}
      resolveIcon={resolveIcon}
    />,
    { router: false },
  );
  await vi.waitFor(() => expect(resolveIcon).toHaveBeenCalledTimes(1));
  await screen.rerender(
    <SourceJournalCover
      environmentId={environmentId}
      root="/project"
      record={record}
      resolveIcon={resolveIcon}
    />,
  );
  await vi.waitFor(() =>
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(firstUrl),
  );
});

it("never transfers stale artwork or pending completions between journals, publishers, roots, or environments", async () => {
  using _observer = stubGlobal("IntersectionObserver", undefined);
  const oldJournal = Promise.withResolvers<JournalIcon>();
  const newJournal = Promise.withResolvers<JournalIcon>();
  const newPublisher = Promise.withResolvers<JournalIcon>();
  const newEnvironment = Promise.withResolvers<JournalIcon>();
  const newRoot = Promise.withResolvers<JournalIcon>();
  const resolveIcon = vi
    .fn()
    .mockImplementationOnce(() => oldJournal.promise)
    .mockImplementationOnce(() => newJournal.promise)
    .mockImplementationOnce(() => newPublisher.promise)
    .mockImplementationOnce(() => newEnvironment.promise)
    .mockImplementationOnce(() => newRoot.promise);
  // These covers have no routing behavior.
  await using screen = await render(
    <SourceJournalCover
      environmentId={environmentId}
      root="/project"
      record={record}
      resolveIcon={resolveIcon}
    />,
    { router: false },
  );
  const otherJournal = { ...record, sourceId: "other-source", containerTitle: "Another Journal" };
  await screen.rerender(
    <SourceJournalCover
      environmentId={environmentId}
      root="/project"
      record={otherJournal}
      resolveIcon={resolveIcon}
    />,
  );
  await act(() => oldJournal.resolve(icon()));
  expect(screen.container.querySelector("img")).toBeNull();
  await act(() => newJournal.resolve(icon(secondUrl)));
  await vi.waitFor(() =>
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(secondUrl),
  );
  const changed = { ...otherJournal, publisher: "Unrelated Publisher" };
  await screen.rerender(
    <SourceJournalCover
      environmentId={environmentId}
      root="/project"
      record={changed}
      resolveIcon={resolveIcon}
    />,
  );
  expect(screen.container.querySelector("img")).toBeNull();
  await act(() => newPublisher.resolve(icon(secondUrl)));
  await vi.waitFor(() =>
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(secondUrl),
  );

  const otherEnvironment = EnvironmentId.make("other-journal-environment");
  await screen.rerender(
    <SourceJournalCover
      environmentId={otherEnvironment}
      root="/project"
      record={changed}
      resolveIcon={resolveIcon}
    />,
  );
  expect(screen.container.querySelector("img")).toBeNull();
  await act(() => newEnvironment.resolve(icon()));
  await vi.waitFor(() =>
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(firstUrl),
  );
  await screen.rerender(
    <SourceJournalCover
      environmentId={otherEnvironment}
      root="/other-project"
      record={changed}
      resolveIcon={resolveIcon}
    />,
  );
  expect(screen.container.querySelector("img")).toBeNull();
  await act(() => newRoot.resolve(icon(secondUrl)));
  await vi.waitFor(() =>
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(secondUrl),
  );
  expect(resolveIcon).toHaveBeenCalledTimes(5);
});

// regression: a corrected DOI can point at another journal's cover address
it("looks the cover up again when a corrected DOI names another journal", async () => {
  using _observer = stubGlobal("IntersectionObserver", undefined);
  const resolveIcon = vi
    .fn()
    .mockResolvedValueOnce(icon(firstUrl))
    .mockResolvedValueOnce(icon(secondUrl));
  const springer = (doi: string) => ({
    ...record,
    sourceId: "corrected-doi",
    identifiers: [{ scheme: "doi", value: doi }],
  });
  // This cover has no routing behavior.
  await using screen = await render(
    <SourceJournalCover
      environmentId={environmentId}
      root="/doi-correction"
      record={springer("10.1186/s12913-020-1")}
      resolveIcon={resolveIcon}
    />,
    { router: false },
  );
  await vi.waitFor(() =>
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(firstUrl),
  );
  await screen.rerender(
    <SourceJournalCover
      environmentId={environmentId}
      root="/doi-correction"
      record={springer("DOI: 10.1186/s12889-020-1")}
      resolveIcon={resolveIcon}
    />,
  );
  await vi.waitFor(() =>
    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(secondUrl),
  );
  expect(resolveIcon).toHaveBeenCalledTimes(2);
});

it("asks nothing for a preprint, which has no journal cover to fetch", async () => {
  using _observer = stubGlobal("IntersectionObserver", undefined);
  const resolveIcon = vi.fn(async () => icon());
  // These covers have no routing behavior.
  await using screen = await render(
    <>
      <SourceJournalCover
        environmentId={environmentId}
        root="/preprints"
        record={{ ...record, sourceId: "preprint", type: "preprint" }}
        resolveIcon={resolveIcon}
      />
      <SourceJournalCover
        environmentId={environmentId}
        root="/preprints"
        record={record}
        resolveIcon={resolveIcon}
      />
    </>,
    { router: false },
  );
  await vi.waitFor(() => expect(screen.container.querySelectorAll("img")).toHaveLength(1));
  expect(resolveIcon).toHaveBeenCalledOnce();
  expect(resolveIcon).toHaveBeenCalledWith(environmentId, {
    root: "/preprints",
    sourceId: record.sourceId,
  });
});
