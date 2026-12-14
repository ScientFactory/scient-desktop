import type {
  NotebookCellView,
  NotebookEdit,
  NotebookEditResult,
  NotebookView,
} from "@t3tools/contracts";
import { notebookCodeHash } from "@t3tools/shared/notebookStaleness";
import { describe, expect, it, vi } from "vite-plus/test";

import { createNotebookController, type NotebookTransport } from "./notebookController";
import { createNotebookSaveWarnings } from "./notebookSaveWarning";

const cell = (id: string, source = ""): NotebookCellView => ({
  id,
  cellType: "code",
  source,
  executionCount: null,
  run: null,
  pendingExecution: null,
  outputs: [],
});

const view = (cells: ReadonlyArray<NotebookCellView>): NotebookView => ({
  revision: "1.0",
  language: "python",
  cells,
});

/** The notebook warnings of one app, shown as toasts the reader can close. */
function fakeToasts() {
  const open = new Map<number, () => void>();
  let added = 0;
  const warnings = createNotebookSaveWarnings<number>({
    add: ({ onClose }) => {
      added += 1;
      open.set(added, onClose);
      return added;
    },
    close: (id) => open.delete(id),
  });
  return {
    warnings,
    shown: () => open.size,
    added: () => added,
    /** The reader closes the warning. */
    dismiss: () => {
      for (const [id, onClose] of open) {
        open.delete(id);
        onClose();
      }
    },
  };
}

function fakeTransport(initial: NotebookView) {
  const sent: Array<ReadonlyArray<NotebookEdit>> = [];
  const errors: string[] = [];
  let current = initial;
  let refused: ReadonlyArray<string> = [];
  let recorded: NotebookCellView | null = null;
  let recordings = 0;
  let failEdits = false;
  let saveProblem: string | undefined;
  const toasts = fakeToasts();
  let release: (() => void) | null = null;
  let hold = false;
  let releaseRead: (() => void) | null = null;
  let holdRead = false;
  // Like the server, every change makes a new revision, and a read at the current one answers null.
  let version = 0;
  const revision = () => `1.${version}`;
  const outputToken = (cellId: string, index: number) =>
    current.cells.find((entry) => entry.id === cellId)?.outputs[index]?.token;
  const transport: NotebookTransport = {
    read: async (known) => {
      // A held read answers with what the server knew when it was asked.
      const answer =
        known === current.revision
          ? null
          : { ...current, ...(saveProblem === undefined ? {} : { saveProblem }) };
      if (holdRead) await new Promise<void>((resolve) => (releaseRead = resolve));
      return answer;
    },
    readOutput: async (cellId, index, token) =>
      token === outputToken(cellId, index)
        ? { json: `figure ${token}` }
        : { json: null, stale: true },
    edit: async ({ edits, durable }): Promise<NotebookEditResult | null> => {
      const problem = saveProblem === undefined ? {} : { saveProblem };
      if (durable) return { revision: revision(), refused: [], ...problem };
      sent.push(edits);
      if (hold) await new Promise<void>((resolve) => (release = resolve));
      if (failEdits) return null;
      version += 1;
      current = { ...current, revision: revision() };
      const answer = { revision: revision(), refused, ...problem };
      refused = [];
      return answer;
    },
    recordRun: async () => {
      recordings += 1;
      return recorded === null ? null : { revision: "1.9", cell: recorded };
    },
    onError: (title) => errors.push(title),
    onNotice: (title) => errors.push(title),
    ...toasts.warnings("notebook"),
  };
  return {
    transport,
    sent,
    errors,
    setFailing: (failing: boolean) => (failEdits = failing),
    /** The server keeps the edits but cannot write them to disk. */
    setSaveProblem: (problem: string | undefined) => (saveProblem = problem),
    toasts,
    /** Another view of the same notebook, sharing its warning. */
    view: (overrides: Partial<NotebookTransport> = {}): NotebookTransport => ({
      ...transport,
      ...toasts.warnings("notebook"),
      ...overrides,
    }),
    recordResult: (cell: NotebookCellView) => (recorded = cell),
    recorded: () => recordings,
    otherWriter: (next: NotebookView, cells: ReadonlyArray<string>) => {
      version += 1;
      current = { ...next, revision: revision() };
      refused = cells;
    },
    hold: () => (hold = true),
    release: () => {
      hold = false;
      release?.();
    },
    holdReads: () => (holdRead = true),
    releaseReads: () => {
      holdRead = false;
      releaseRead?.();
    },
  };
}

const opened = async (cells: ReadonlyArray<NotebookCellView>) => {
  const fake = fakeTransport(view(cells));
  const controller = createNotebookController(fake.transport);
  controller.fileChanged("first");
  await vi.waitFor(() => expect(controller.store.getState().status).toBe("ready"));
  return { fake, controller };
};

describe("notebookController", () => {
  it("says what each edit was made from, following its own edits", async () => {
    const { fake, controller } = await opened([cell("a", "old")]);
    controller.setSource("a", "new");
    await controller.flush();
    controller.setSource("a", "newer");
    await controller.flush();
    expect(fake.sent).toEqual([
      [{ _tag: "set-source", cellId: "a", source: "new", base: notebookCodeHash("old") }],
      [{ _tag: "set-source", cellId: "a", source: "newer", base: notebookCodeHash("new") }],
    ]);
  });

  it("shows the other writer's change and keeps what was typed in a new cell", async () => {
    const { fake, controller } = await opened([cell("a", "old"), cell("b", "other")]);
    fake.otherWriter(view([cell("a", "theirs"), cell("b", "other")]), ["a"]);
    controller.edit("a", "end");
    controller.setSource("a", "mine");
    // A run must not go ahead with text the server refused.
    expect(await controller.flush()).toBe(false);
    await vi.waitFor(() => expect(controller.store.getState().order).toHaveLength(3));
    const state = controller.store.getState();
    const [first, kept, last] = state.order;
    expect(first).toBe("a");
    expect(last).toBe("b");
    expect(state.cells.a?.source).toBe("theirs");
    expect(state.cells[kept!]?.source).toBe("mine");
    expect(state.editing).toBe(kept);
    expect(fake.errors).toHaveLength(1);
  });

  it("keeps what was typed in a new cell when its cell is gone from the file", async () => {
    const { fake, controller } = await opened([cell("t", "title"), cell("calc", "1+2")]);
    fake.otherWriter(view([cell("t", "title")]), ["calc"]);
    controller.edit("calc", "end");
    controller.setSource("calc", "important");
    expect(await controller.flush()).toBe(false);
    await vi.waitFor(() => expect(controller.store.getState().order).toHaveLength(2));
    const state = controller.store.getState();
    const [first, kept] = state.order;
    expect(first).toBe("t");
    expect(kept).not.toBe("calc");
    expect(state.cells[kept!]?.source).toBe("important");
    expect(state.editing).toBe(kept);
  });

  it("keeps an edit's base when a run's result arrives while it waits to be sent", async () => {
    const { fake, controller } = await opened([{ ...cell("a", "old"), pendingExecution: "run-1" }]);
    fake.recordResult({ ...cell("a", "theirs") });
    const settled = new Map([
      [
        "a",
        {
          request: {
            executionId: "run-1",
            sessionId: "session",
            code: "old",
            submittedAt: "2026-11-01T00:00:00.000Z",
          },
          result: {
            status: "succeeded",
            startedAt: "2026-11-01T00:00:00.000Z",
            finishedAt: "2026-11-01T00:00:01.000Z",
          },
        } as never,
      ],
    ]);
    controller.setSource("a", "mine");
    controller.observeRuns(settled, new Set(["succeeded"]));
    await vi.waitFor(() => expect(fake.recorded()).toBe(1));
    await controller.flush();
    expect(fake.sent.at(-1)).toEqual([
      { _tag: "set-source", cellId: "a", source: "mine", base: notebookCodeHash("old") },
    ]);
  });

  it("keeps edits in order while one is on its way", async () => {
    const { fake, controller } = await opened([cell("a"), cell("b")]);
    fake.hold();
    controller.move("b", -1);
    controller.setSource("a", "later");
    fake.release();
    await controller.flush();
    expect(fake.sent.flat().map((edit) => edit._tag)).toEqual(["move", "set-source"]);
  });

  it("does not let a file change replace edits still on their way", async () => {
    const { fake, controller } = await opened([cell("a", "saved")]);
    controller.setSource("a", "typing");
    controller.fileChanged("second");
    fake.otherWriter(view([cell("a", "typing")]), []);
    await controller.flush();
    expect(controller.store.getState().cells.a?.source).toBe("typing");
    expect(fake.errors).toEqual([]);
  });

  it("keeps what was typed when a save fails, says so, and sends it later", async () => {
    const { fake, controller } = await opened([cell("a", "saved")]);
    fake.setFailing(true);
    controller.setSource("a", "typed");
    expect(await controller.flush()).toBe(false);
    await controller.flush();
    expect(fake.toasts.shown()).toBe(1);
    expect(fake.toasts.added()).toBe(1);
    expect(fake.errors).toEqual([]);
    expect(controller.store.getState().cells.a?.source).toBe("typed");
    fake.setFailing(false);
    expect(await controller.flush()).toBe(true);
    expect(fake.sent.at(-1)).toEqual([
      { _tag: "set-source", cellId: "a", source: "typed", base: notebookCodeHash("saved") },
    ]);
    expect(fake.toasts.shown()).toBe(0);
  });

  // regression: only the first refused edit was announced; later ones went unsaved in silence.
  it.each([
    ["the server refuses the edits", "refused"],
    ["the server keeps the edits but cannot write the file", "not written"],
  ] as const)(
    "says edits are not saved after each one while %s, until a save works",
    async (_case, failure) => {
      vi.useFakeTimers();
      try {
        const { fake, controller } = await opened([cell("a", "saved"), cell("b", "other")]);
        const fail = (on: boolean) =>
          failure === "refused"
            ? fake.setFailing(on)
            : fake.setSaveProblem(on ? "The file is not UTF-8." : undefined);
        fail(true);
        for (const [index, [cellId, text]] of [
          ["a", "first"],
          ["b", "second"],
          ["a", "third"],
        ].entries()) {
          controller.setSource(cellId!, text!);
          await controller.flush();
          // The reader is told again after each edit, so a closed warning comes back.
          expect(fake.toasts.shown()).toBe(1);
          expect(fake.toasts.added()).toBe(index + 1);
          if (index < 2) fake.toasts.dismiss();
        }
        fail(false);
        controller.setSource("b", "fourth");
        expect(await controller.flush()).toBe(true);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(fake.toasts.shown()).toBe(0);
        expect(fake.toasts.added()).toBe(3);
        expect(controller.store.getState().cells.a?.source).toBe("third");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  const openView = async (transport: NotebookTransport, read = true) => {
    const controller = createNotebookController(transport);
    controller.fileChanged("open");
    if (read) await vi.waitFor(() => expect(controller.store.getState().status).toBe("ready"));
    return controller;
  };

  // regression: a view reopened while saves failed raised a second warning that nothing closed.
  it("keeps one warning per notebook, closed by a save from any view", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeTransport(view([cell("a", "saved")]));
      // The server keeps the edit but cannot write the file; the view closes while that lasts.
      fake.setSaveProblem("The file is not UTF-8.");
      const first = await openView(fake.view());
      const second = await openView(fake.view());
      first.setSource("a", "typed");
      await first.flush();
      first.dispose();
      expect(fake.toasts.shown()).toBe(1);
      // The closed view's retry saves.
      fake.setSaveProblem(undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.toasts.shown()).toBe(0);
      second.setSource("a", "again");
      expect(await second.flush()).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      second.dispose();
      expect(fake.toasts.shown()).toBe(0);
      expect(fake.toasts.added()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // regression: a warning a view only read stayed after every view closed, with nothing to end it.
  it("ends the server's problem when the notebook's last view closes", async () => {
    const fake = fakeTransport(view([cell("a", "saved")]));
    fake.setSaveProblem("The file is not UTF-8.");
    const only = await openView(fake.view());
    expect(fake.toasts.shown()).toBe(1);
    only.dispose();
    expect(fake.toasts.shown()).toBe(0);
    // Reopening reads again and raises it while it is still true.
    const reopened = await openView(fake.view());
    expect(fake.toasts.shown()).toBe(1);
    const other = await openView(fake.view());
    reopened.dispose();
    expect(fake.toasts.shown()).toBe(1);
    other.dispose();
    expect(fake.toasts.shown()).toBe(0);
    expect(fake.toasts.added()).toBe(2);
  });

  it("keeps the warning after the last view closes while a closed view's edits are not sent", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeTransport(view([cell("a", "saved")]));
      const writer = await openView(fake.view());
      fake.setSaveProblem("The file is not UTF-8.");
      const reader = await openView(fake.view());
      fake.setFailing(true);
      writer.setSource("a", "typed");
      expect(await writer.flush()).toBe(false);
      writer.dispose();
      reader.dispose();
      expect(fake.toasts.shown()).toBe(1);
      fake.setFailing(false);
      fake.setSaveProblem(undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.toasts.shown()).toBe(0);
      expect(fake.toasts.added()).toBe(1);
      expect(fake.sent.at(-1)).toEqual([
        { _tag: "set-source", cellId: "a", source: "typed", base: notebookCodeHash("saved") },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  // regression: a closed view's late read raised a warning after two saves that nothing closed.
  it("raises nothing from a view that closed before its read answered", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeTransport(view([cell("a", "saved")]));
      const first = await openView(fake.view());
      fake.setSaveProblem("The file is not UTF-8.");
      first.setSource("a", "typed");
      await first.flush();
      expect(fake.toasts.shown()).toBe(1);
      // A second view's read carries the problem, and that view closes before it answers.
      fake.holdReads();
      const second = await openView(fake.view(), false);
      second.dispose();
      fake.setSaveProblem(undefined);
      first.dispose();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.toasts.shown()).toBe(0);
      fake.releaseReads();
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.toasts.shown()).toBe(0);
      const third = await openView(fake.view());
      third.setSource("a", "again");
      expect(await third.flush()).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.toasts.shown()).toBe(0);
      expect(fake.toasts.added()).toBe(1);
      third.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  // regression: another view's save closed the warning while this view's edits were not sent.
  it("keeps the warning while one view's edits are not sent, whatever another view saves", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeTransport(view([cell("a", "saved"), cell("b", "other")]));
      let refuse = false;
      const first = await openView(
        fake.view({
          edit: (request) =>
            refuse && !request.durable ? Promise.resolve(null) : fake.transport.edit(request),
        }),
      );
      fake.setSaveProblem("The file is not UTF-8.");
      const second = await openView(fake.view());
      expect(fake.toasts.shown()).toBe(1);
      fake.setSaveProblem(undefined);
      refuse = true;
      first.setSource("a", "typed");
      expect(await first.flush()).toBe(false);
      second.setSource("b", "theirs");
      expect(await second.flush()).toBe(true);
      // The second view's durable save ends the server's problem, then that view closes.
      await vi.advanceTimersByTimeAsync(2_000);
      second.dispose();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.toasts.shown()).toBe(1);
      refuse = false;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.toasts.shown()).toBe(0);
      expect(fake.toasts.added()).toBe(1);
      expect(fake.sent.at(-1)).toEqual([
        { _tag: "set-source", cellId: "a", source: "typed", base: notebookCodeHash("saved") },
      ]);
      first.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts a deleted cell back where it was", async () => {
    const { controller } = await opened([cell("a"), cell("b"), cell("c")]);
    const removed = controller.remove("b");
    expect(controller.store.getState().order).toEqual(["a", "c"]);
    controller.restore("b", removed?.after ?? null);
    expect(controller.store.getState().order).toEqual(["a", "b", "c"]);
    await controller.flush();
  });
});
