import "~/index.css";
import type { ScientSourceDetailResult } from "@t3tools/contracts/scientSources";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers, render } from "../../../test/render";
import { advanceTestClock } from "../../../test/testClock";
import { SourceDetails } from "./SourceDetails";

vi.mock("@scientfactory/scient-citations", () => ({ formatSourceReference: () => "Reference" }));

const record: ScientSourceDetailResult = {
  formatVersion: 1,
  sourceId: "source_library",
  projectId: "project_test",
  revision: 7,
  type: "article",
  title: "A paper in the personal Library",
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
  importedAt: "2026-11-12T00:00:00.000Z",
  note: "Why I cite this here",
  pinned: true,
  projectNote: "Why I cite this here",
  personalNote: null,
  readingStatus: "unread",
  starred: false,
};

it("saves My note against the library record's revision, apart from this project's note", async () => {
  using _clock = fakeTimers();
  const savePersonalNote = vi.fn(async (note: string | null, _expectedRevision: number) => ({
    outcome: "updated",
    record: { ...record, revision: 8, personalNote: note },
  }));
  const saveProjectNote = vi.fn(async () => ({ outcome: "unchanged" as const, record }));
  await using _screen = await render(
    <SourceDetails
      record={record}
      diagnostics={[]}
      library={{ canSavePersonalNote: true, onSavePersonalNote: savePersonalNote }}
      onBack={() => undefined}
      onEdit={() => undefined}
      onSaveNote={saveProjectNote}
      onRefreshMetadata={async () => undefined}
      onRemove={async () => undefined}
      onOpenPdf={() => undefined}
    />,
  );

  await userEvent.click(page.getByRole("textbox", { name: "My note" }));
  await userEvent.keyboard("Read the methods first");
  await userEvent.tab();

  // A slow CI runner can autosave part of the edit first; the call count is not the point.
  await vi.waitFor(() =>
    expect(savePersonalNote.mock.calls.at(-1)?.[0]).toBe("Read the methods first"),
  );
  expect(savePersonalNote.mock.calls[0]?.[1]).toBe(7);
  expect(saveProjectNote).not.toHaveBeenCalled();
});

it("shows a Markdown note with its headings and links, and an edit saves it as it was written", async () => {
  // A note as it arrives from Zotero: every kind of Markdown the editor does not understand.
  const fromZotero = [
    "# Aims",
    "See [the errata](https://example.org/a_b) for `p < .05`, 2 \\* 3, \\[sic\\] and ~~old~~.",
    "- one\n  - inner",
    "| Group | n |\n| --- | --- |\n| A | 12 |",
    "```\nsnake_case = 1\n```",
    "**Read** *twice*",
  ].join("\n\n");
  const save = vi.fn(async (note: string | null, _expectedRevision: number) => ({
    outcome: "updated",
    record: { ...record, revision: 8, personalNote: note },
  }));
  await using _screen = await render(
    <SourceDetails
      record={{ ...record, personalNote: fromZotero }}
      diagnostics={[]}
      library={{ canSavePersonalNote: true, onSavePersonalNote: save }}
      onBack={() => undefined}
      onEdit={() => undefined}
      onSaveNote={async () => ({ outcome: "unchanged" as const, record })}
      onRefreshMetadata={async () => undefined}
      onRemove={async () => undefined}
      onOpenPdf={() => undefined}
    />,
  );

  await expect.element(page.getByRole("heading", { name: "Aims" })).toBeVisible();
  await expect.element(page.getByRole("link", { name: "the errata" })).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Edit my note" }), {
    position: { x: 4, y: 4 },
  });
  await userEvent.keyboard("!");
  await userEvent.tab();

  await vi.waitFor(() => expect(save).toHaveBeenCalledWith(`${fromZotero}!`, 7, expect.anything()));
});

it("Keep mine saves the draft against the displayed conflict once, including normalized whitespace", async ({
  signal,
}) => {
  await using resources = new AsyncDisposableStack();
  const clock = fakeTimers();
  resources.defer(() => clock[Symbol.dispose]());
  let stored = "Changed in another window";
  let requests = 0;
  const saveProjectNote = vi.fn(
    async (
      note: string | null,
      _revision: number,
      context: { base: string | null; session: string },
    ) => {
      requests += 1;
      if (requests > 5) throw new Error("Unbounded note saves");
      const outcome = context.base === stored ? ("updated" as const) : ("stale" as const);
      if (outcome === "updated") stored = note?.trim() ?? "";
      return { outcome, record: { ...record, note: stored, projectNote: stored } };
    },
  );
  resources.use(
    await render(
      <SourceDetails
        record={record}
        diagnostics={[]}
        library={{
          canSavePersonalNote: false,
          onSavePersonalNote: async () => ({ outcome: "unchanged", record }),
        }}
        onBack={() => undefined}
        onEdit={() => undefined}
        onSaveNote={saveProjectNote}
        onRefreshMetadata={async () => undefined}
        onRemove={async () => undefined}
        onOpenPdf={() => undefined}
      />,
    ),
  );
  await userEvent.click(page.getByRole("button", { name: "Edit note for this project" }));
  await userEvent.keyboard(", mine ");
  await userEvent.tab();
  await expect.element(page.getByText("Saved elsewhere")).toBeVisible();
  expect(stored).toBe("Changed in another window");
  await userEvent.click(page.getByRole("button", { name: "Keep mine" }));
  // Keep mine hides the conflict before it saves, so wait for the save itself to land.
  await vi.waitFor(() => expect(stored).toBe("Why I cite this here, mine"));
  await saveProjectNote.mock.results[1]?.value;
  expect(saveProjectNote.mock.calls[1]?.[2].base).toBe("Changed in another window");
  await advanceTestClock(signal, 5_000);
  expect(saveProjectNote).toHaveBeenCalledTimes(2);

  // The accepted, trimmed note is what the next edit is saved against: no conflict, no retry.
  await userEvent.click(page.getByRole("button", { name: "Edit note for this project" }));
  await userEvent.keyboard(" again");
  await userEvent.tab();
  await vi.waitFor(() => expect(stored).toBe("Why I cite this here, mine again"));
  expect(saveProjectNote.mock.calls[2]?.[2].base).toBe("Why I cite this here, mine");
  await saveProjectNote.mock.results[2]?.value;
  await advanceTestClock(signal, 5_000);
  expect(saveProjectNote).toHaveBeenCalledTimes(3);
  expect(page.getByText("Saved elsewhere").query()).toBeNull();
});

it("saves a restored earlier version as its own checkpoint, apart from this editor's autosave", async () => {
  using _clock = fakeTimers();
  const saveProjectNote = vi.fn(
    async (
      note: string | null,
      _expectedRevision: number,
      _context: { readonly base: string | null; readonly session: string },
    ) => ({
      outcome: "updated" as const,
      record: { ...record, ...(note ? { note } : {}), projectNote: note },
    }),
  );
  await using _screen = await render(
    <SourceDetails
      record={{
        ...record,
        projectNoteHistory: [
          { note: "The first reason", at: "2026-11-01T00:00:00.000Z", kind: "edit", by: "user" },
          {
            note: "Why I cite this here",
            at: "2026-11-12T00:00:00.000Z",
            kind: "edit",
            by: "user",
          },
        ],
      }}
      diagnostics={[]}
      library={{
        canSavePersonalNote: false,
        onSavePersonalNote: async () => ({ outcome: "unchanged", record }),
      }}
      onBack={() => undefined}
      onEdit={() => undefined}
      onSaveNote={saveProjectNote}
      onRefreshMetadata={async () => undefined}
      onRemove={async () => undefined}
      onOpenPdf={() => undefined}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "Edit note for this project" }));
  await userEvent.keyboard(", typed");
  await userEvent.tab();
  // A slow CI runner can autosave part of the edit first; only the last save of each matters.
  const lastNote = () => saveProjectNote.mock.calls.at(-1)?.[0];
  await vi.waitFor(() => expect(lastNote()).toBe("Why I cite this here, typed"));
  const typed = saveProjectNote.mock.calls.at(-1);

  await userEvent.click(page.getByRole("button", { name: "Earlier versions" }));
  await userEvent.click(page.getByRole("menuitem", { name: /The first reason/ }));
  await vi.waitFor(() => expect(lastNote()).toBe("The first reason"));
  const restored = saveProjectNote.mock.calls.at(-1);
  // The same session within ten minutes would replace the typed checkpoint on the server.
  expect(restored?.[2].session).not.toBe(typed?.[2].session);
});

it("reads and restores the note of a merged source's other key on that key", async () => {
  const merged = { ...record, citationKey: "first2026", alsoCitedAs: ["second2026"] };
  const other = {
    ...merged,
    note: "Same text",
    projectNote: "Same text",
    projectNoteHistory: [
      { note: "Why the second copy", at: "2026-11-01T00:00:00.000Z", kind: "edit", by: "user" },
      { note: "Same text", at: "2026-11-12T00:00:00.000Z", kind: "edit", by: "user" },
    ],
  } satisfies ScientSourceDetailResult;
  const loadKeyNote = vi.fn(async (_citationKey: string) => other);
  const saveKeyNote = vi.fn(
    async (
      _citationKey: string,
      note: string | null,
      _expectedRevision: number,
      _context: { readonly base: string | null; readonly session: string },
    ) => ({
      outcome: "updated" as const,
      record: { ...other, note: note ?? "", projectNote: note },
    }),
  );
  const saveProjectNote = vi.fn(async () => ({ outcome: "updated" as const, record: merged }));
  await using _screen = await render(
    <SourceDetails
      record={merged}
      diagnostics={[]}
      library={{
        canSavePersonalNote: false,
        onSavePersonalNote: async () => ({ outcome: "unchanged", record }),
        onLoadKeyNote: loadKeyNote,
        onSaveKeyNote: saveKeyNote,
      }}
      onBack={() => undefined}
      onEdit={() => undefined}
      onSaveNote={saveProjectNote}
      onRefreshMetadata={async () => undefined}
      onRemove={async () => undefined}
      onOpenPdf={() => undefined}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "second2026" }));
  await expect.element(page.getByText("Note for this project (second2026)")).toBeVisible();
  expect(loadKeyNote).toHaveBeenCalledWith("second2026");
  await userEvent.click(page.getByRole("button", { name: "Earlier versions" }));
  await userEvent.click(page.getByRole("menuitem", { name: /Why the second copy/ }));
  await vi.waitFor(() => expect(saveKeyNote).toHaveBeenCalledTimes(1));
  expect(saveKeyNote.mock.calls[0]?.slice(0, 2)).toEqual(["second2026", "Why the second copy"]);
  expect(saveKeyNote.mock.calls[0]?.[3].base).toBe("Same text");
  expect(saveProjectNote).not.toHaveBeenCalled();
});

it("preserves a refused whitespace-only personal edit instead of reporting it saved", async () => {
  const initial = { ...record, personalNote: "My note" };
  const save = vi.fn(async () => ({ outcome: "stale", record: initial }));
  await using screen = await render(
    <SourceDetails
      record={initial}
      diagnostics={[]}
      library={{ canSavePersonalNote: true, onSavePersonalNote: save }}
      onBack={() => undefined}
      onEdit={() => undefined}
      onSaveNote={async () => ({ outcome: "unchanged", record: initial })}
      onRefreshMetadata={async () => undefined}
      onRemove={async () => undefined}
      onOpenPdf={() => undefined}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Edit my note" }));
  await userEvent.keyboard(" ");
  await userEvent.tab();
  await expect.element(page.getByText("Saved elsewhere")).toBeVisible();
  expect(save).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "Edit my note" }));
  expect(page.getByRole("textbox", { name: "My note" }).element().textContent).toBe("My note ");
});

it.each([
  { dir: "ltr", outward: 1, cursor: "nwse-resize", grow: "ArrowRight" },
  { dir: "rtl", outward: -1, cursor: "nesw-resize", grow: "ArrowLeft" },
] as const)("widens the quick note when its grip is pulled outward in $dir", async (layout) => {
  document.documentElement.dir = layout.dir;
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  await using _screen = await render(
    <SourceDetails
      record={record}
      diagnostics={[]}
      onBack={() => undefined}
      onEdit={() => undefined}
      onSaveNote={async () => ({ outcome: "unchanged" as const, record })}
      onRefreshMetadata={async () => undefined}
      onRemove={async () => undefined}
      onOpenPdf={() => undefined}
    />,
  );
  await userEvent.click(page.getByRole("button", { name: "Note", exact: true }));
  const grip = page.getByRole("button", { name: "Resize quick note" }).element() as HTMLElement;
  const note = grip.closest<HTMLElement>('[data-slot="popover-popup"]')!;
  const size = () => ({ width: note.offsetWidth, height: note.offsetHeight });
  await Promise.all(note.getAnimations().map((animation) => animation.finished));
  const gripBox = grip.getBoundingClientRect();
  const noteBox = note.getBoundingClientRect();
  expect(gripBox.left - noteBox.left > noteBox.width / 2).toBe(layout.dir === "ltr");
  expect(getComputedStyle(grip).cursor).toBe(layout.cursor);

  const start = size();
  const [x, y] = [gripBox.left + 10, gripBox.top + 10];
  const pointer = (type: string, clientX: number, clientY: number) =>
    grip.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, clientX, clientY }));
  // A synthetic pointer cannot be captured.
  grip.setPointerCapture = () => {};
  pointer("pointerdown", x, y);
  pointer("pointermove", x + layout.outward * 60, y + 20);
  pointer("pointerup", x + layout.outward * 60, y + 20);
  await expect.poll(size).toEqual({ width: start.width + 60, height: start.height + 20 });

  grip.focus();
  await userEvent.keyboard(`{${layout.grow}}`);
  await expect.poll(() => size().width).toBe(start.width + 68);
});
