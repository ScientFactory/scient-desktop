import { describe, expect, it, vi } from "vitest";

import {
  createMarkdownViewSwitch,
  type MarkdownViewAnchor,
  type MarkdownViewHistoryStep,
  type MarkdownViewKind,
  type MarkdownViewParticipant,
  type MarkdownViewTarget,
  SOURCE_REGISTRATION_MS,
} from "./markdownViewSwitch";

function createDocument(source = "a") {
  let target: MarkdownViewTarget = { source, editVersion: 1 };
  return {
    read: () => target,
    edit(next: string) {
      target = { source: next, editVersion: target.editVersion + 1 };
    },
  };
}

interface FakeView extends MarkdownViewParticipant {
  shown: MarkdownViewTarget | null;
  active: boolean;
  composing: boolean;
  hold: string | null;
  anchors: Array<MarkdownViewAnchor | null>;
  /** The history steps it was given as it took input. */
  steps: MarkdownViewHistoryStep[];
  pending: Array<{
    resolve: (ready: boolean) => void;
    signal: AbortSignal;
    target: MarkdownViewTarget;
  }>;
  mode: "sync" | "async" | "refuse" | "throw";
}

function fakeView(kind: MarkdownViewKind, shown: MarkdownViewTarget | null): FakeView {
  const view: FakeView = {
    shown,
    active: false,
    composing: false,
    hold: null,
    anchors: [],
    steps: [],
    pending: [],
    mode: "sync",
    isComposing: () => view.composing,
    holdReason: () => view.hold,
    shownVersion: () => view.shown?.editVersion ?? null,
    prepare: (target, signal) => {
      if (view.mode === "throw") throw new Error(`${kind} failed`);
      if (view.mode === "refuse") return false;
      if (view.mode === "sync") {
        view.shown = target;
        return true;
      }
      return new Promise<boolean>((resolve) => {
        view.pending.push({
          target,
          signal,
          resolve: (ready) => {
            if (ready && !signal.aborted) view.shown = target;
            resolve(ready);
          },
        });
      });
    },
    captureAnchor: () => ({ selection: { anchor: 1, head: 1 }, top: null }),
    activate: (anchor, options) => {
      view.active = true;
      view.anchors.push(anchor);
      if (options.historyStep) view.steps.push(options.historyStep);
    },
    deactivate: () => {
      view.active = false;
    },
  };
  return view;
}

function setup(initial: MarkdownViewKind = "rendered") {
  const document = createDocument();
  const closeHistoryGroup = vi.fn();
  const onActivated = vi.fn();
  const viewSwitch = createMarkdownViewSwitch({
    initial,
    readTarget: document.read,
    closeHistoryGroup,
    onActivated,
  });
  const rendered = fakeView("rendered", document.read());
  const source = fakeView("source", document.read());
  viewSwitch.register("rendered", rendered);
  viewSwitch.register("source", source);
  if (initial === "rendered") rendered.active = true;
  else source.active = true;
  return { document, viewSwitch, rendered, source, closeHistoryGroup, onActivated };
}

/** Lets settled preparations run their continuations; no clock involved. */
const flush = async () => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

describe("createMarkdownViewSwitch", () => {
  it("switches a current view synchronously, without preparing it", () => {
    const { viewSwitch, rendered, source, closeHistoryGroup } = setup();
    const prepare = vi.spyOn(source, "prepare");
    expect(viewSwitch.request("source")).toBe("switched");
    expect(prepare).not.toHaveBeenCalled();
    expect(viewSwitch.getState().active).toBe("source");
    expect(rendered.active).toBe(false);
    expect(source.active).toBe(true);
    expect(source.anchors).toEqual([{ selection: { anchor: 1, head: 1 }, top: null }]);
    expect(closeHistoryGroup).toHaveBeenCalledTimes(1);
  });

  it("catches a dormant view up to the accepted version before it takes input", () => {
    const { document, viewSwitch, source } = setup();
    document.edit("ab");
    document.edit("abc");
    expect(viewSwitch.request("source")).toBe("switched");
    expect(source.shown).toEqual({ source: "abc", editVersion: 3 });
  });

  it("waits for a composition in the active view, then switches", () => {
    const { viewSwitch, rendered, source } = setup();
    rendered.composing = true;
    expect(viewSwitch.request("source")).toBe("deferred");
    expect(viewSwitch.getState().status).toEqual({ kind: "deferred", target: "source" });
    expect(source.active).toBe(false);
    rendered.composing = false;
    viewSwitch.compositionEnded();
    expect(viewSwitch.getState().active).toBe("source");
  });

  it("checks a deferral again on its own when a composition ends with no notice", async () => {
    vi.useFakeTimers();
    try {
      const { viewSwitch, rendered, source } = setup();
      rendered.composing = true;
      expect(viewSwitch.request("source")).toBe("deferred");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(viewSwitch.getState().status).toEqual({ kind: "deferred", target: "source" });
      expect(source.active).toBe(false);
      // The input method went away without `compositionend`: no notice comes.
      rendered.composing = false;
      await vi.advanceTimersByTimeAsync(150);
      expect(viewSwitch.getState()).toMatchObject({ active: "source", status: { kind: "idle" } });
      expect(source.active).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a request whose own preparation keeps moving the text, instead of preparing forever", async () => {
    vi.useFakeTimers();
    try {
      const { document, viewSwitch, rendered, source } = setup("source");
      document.edit("b");
      const prepare = vi.fn((target: MarkdownViewTarget) => {
        rendered.shown = target;
        document.edit(`${target.source}!`);
        return true;
      });
      rendered.prepare = prepare;
      expect(viewSwitch.request("rendered")).toBe("preparing");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(viewSwitch.getState()).toMatchObject({
        active: "source",
        status: { kind: "failed", target: "rendered" },
      });
      expect(source.active).toBe(true);
      expect(rendered.active).toBe(false);
      const preparations = prepare.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(prepare.mock.calls.length).toBe(preparations);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the switch while the active view retains input, and clears when it is resolved", () => {
    const { viewSwitch, rendered, source } = setup();
    rendered.hold = "This table cannot be saved as Markdown.";
    expect(viewSwitch.request("source")).toBe("held");
    expect(viewSwitch.getState()).toMatchObject({
      active: "rendered",
      status: { kind: "held", reason: "This table cannot be saved as Markdown." },
    });
    expect(rendered.active).toBe(true);
    expect(source.active).toBe(false);
    rendered.hold = null;
    viewSwitch.sourceChanged();
    expect(viewSwitch.getState().status).toEqual({ kind: "idle" });
  });

  it("keeps the origin active when the target cannot show the accepted version", () => {
    const { document, viewSwitch, rendered, source } = setup();
    document.edit("changed");
    source.mode = "refuse";
    expect(viewSwitch.request("source")).toBe("failed");
    expect(viewSwitch.getState().active).toBe("rendered");
    expect(rendered.active).toBe(true);
    source.mode = "throw";
    expect(viewSwitch.retry()).toBe("failed");
    expect(viewSwitch.getState().status).toMatchObject({ kind: "failed", target: "source" });
    source.mode = "sync";
    expect(viewSwitch.retry()).toBe("switched");
  });

  it("activates an async preparation only for the newest accepted version", async () => {
    const { document, viewSwitch, rendered, source } = setup("source");
    document.edit("b");
    rendered.mode = "async";
    expect(viewSwitch.request("rendered")).toBe("preparing");
    // Typing continues in Source while Rendered is prepared.
    document.edit("bc");
    rendered.pending.shift()!.resolve(true);
    await flush();
    // The result for version 2 was not activated; version 3 is being prepared.
    expect(viewSwitch.getState().active).toBe("source");
    expect(source.active).toBe(true);
    expect(rendered.pending).toHaveLength(1);
    expect(rendered.pending[0]!.target.editVersion).toBe(3);
    rendered.pending.shift()!.resolve(true);
    await flush();
    expect(viewSwitch.getState().active).toBe("rendered");
    expect(rendered.shown?.editVersion).toBe(3);
  });

  it("retries a preparation that ended behind newer typing instead of failing", async () => {
    const { document, viewSwitch, rendered } = setup("source");
    rendered.mode = "async";
    document.edit("b");
    viewSwitch.request("rendered");
    document.edit("bc");
    rendered.pending.shift()!.resolve(false);
    await flush();
    expect(viewSwitch.getState().status).toEqual({ kind: "preparing", target: "rendered" });
    // Not a failure: the newest version is being prepared.
    expect(rendered.pending).toHaveLength(1);
    expect(rendered.pending[0]!.target.editVersion).toBe(3);
    rendered.pending.shift()!.resolve(true);
    await flush();
    expect(viewSwitch.getState().active).toBe("rendered");
  });

  it("prepares the version the writer settled on once past the retry limit, without a keystroke", async () => {
    vi.useFakeTimers();
    try {
      const { document, viewSwitch, rendered, source } = setup("source");
      rendered.mode = "async";
      document.edit("b");
      viewSwitch.request("rendered");
      for (let round = 0; round < 10; round += 1) {
        document.edit(`b${round}`);
        viewSwitch.sourceChanged();
        rendered.pending.shift()?.resolve(true);
        await vi.advanceTimersByTimeAsync(0);
      }
      // Past the limit nothing is prepared while the writer is still typing.
      expect(rendered.pending).toHaveLength(0);
      expect(viewSwitch.getState()).toMatchObject({
        active: "source",
        status: { kind: "preparing", target: "rendered" },
      });
      expect(source.active).toBe(true);
      // Each accepted change restarts the wait.
      await vi.advanceTimersByTimeAsync(100);
      document.edit("final");
      viewSwitch.sourceChanged();
      await vi.advanceTimersByTimeAsync(100);
      expect(rendered.pending).toHaveLength(0);
      // The writer stopped: the settled version is prepared with no further input.
      await vi.advanceTimersByTimeAsync(60);
      expect(rendered.pending).toHaveLength(1);
      expect(rendered.pending[0]!.target).toEqual(document.read());
      rendered.pending.shift()!.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(viewSwitch.getState()).toMatchObject({ active: "rendered", status: { kind: "idle" } });
      expect(rendered.shown).toEqual(document.read());
      expect(source.active).toBe(false);
      // Nothing is left scheduled.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a preparation refused at the current version, and recovers on retry", async () => {
    const { document, viewSwitch, rendered, source } = setup("source");
    rendered.mode = "async";
    document.edit("b");
    viewSwitch.request("rendered");
    // No newer input: the refusal is about this version, so it is not retried on its own.
    rendered.pending.shift()!.resolve(false);
    await flush();
    expect(viewSwitch.getState()).toMatchObject({
      active: "source",
      status: { kind: "failed", target: "rendered" },
    });
    expect(rendered.pending).toHaveLength(0);
    expect(source.active).toBe(true);
    // Typing goes on in Source; a failed request is not revived by it.
    document.edit("bc");
    viewSwitch.sourceChanged();
    expect(rendered.pending).toHaveLength(0);
    rendered.mode = "sync";
    expect(viewSwitch.retry()).toBe("switched");
    expect(rendered.shown).toEqual(document.read());
  });

  it("follows an open equation that keeps changing while the target prepares", async () => {
    const { document, viewSwitch, rendered, source } = setup();
    source.mode = "async";
    // The open equation field writes each input to the document as it happens.
    document.edit("$x$");
    expect(viewSwitch.request("source")).toBe("preparing");
    expect(source.pending[0]!.target.editVersion).toBe(2);
    // The field is still open in Rendered, which keeps input, and changes again.
    document.edit("$x^2$");
    viewSwitch.sourceChanged();
    source.pending.shift()!.resolve(true);
    await flush();
    expect(viewSwitch.getState().active).toBe("rendered");
    expect(source.pending[0]!.target).toEqual(document.read());
    // A composition in the field when the preparation ends defers the hand-over.
    rendered.composing = true;
    source.pending.shift()!.resolve(true);
    await flush();
    expect(viewSwitch.getState().status).toEqual({ kind: "deferred", target: "source" });
    expect(rendered.active).toBe(true);
    rendered.composing = false;
    viewSwitch.compositionEnded();
    expect(viewSwitch.getState()).toMatchObject({ active: "source", status: { kind: "idle" } });
    expect(source.shown).toEqual(document.read());
    expect(source.anchors).toHaveLength(1);
  });

  it("drops a view that cannot be built and keeps the other one in charge", () => {
    const { viewSwitch, source } = setup("source");
    expect(viewSwitch.request("rendered")).toBe("switched");
    // Rendered had input when it failed: Source takes it back.
    expect(viewSwitch.mountFailed("rendered", new Error("parse"))).toBe(true);
    expect(viewSwitch.getState()).toMatchObject({
      active: "source",
      status: { kind: "failed", target: "rendered" },
    });
    expect(viewSwitch.getState().mounted.has("rendered")).toBe(false);
    // Not mounted again on its own; asking again builds it anew.
    viewSwitch.prewarm("rendered");
    expect(viewSwitch.getState().mounted.has("rendered")).toBe(false);
    viewSwitch.request("rendered");
    expect(viewSwitch.getState().mounted.has("rendered")).toBe(true);
    expect(source).toBeDefined();
    // When neither view can be built, nothing can show the document.
    expect(viewSwitch.mountFailed("rendered", new Error("parse"))).toBe(true);
    expect(viewSwitch.mountFailed("source", new Error("source"))).toBe(false);
  });

  it("gives the view left input on the newest version when the one with input fails", () => {
    const { document, viewSwitch, rendered, onActivated } = setup("source");
    document.edit("ab");
    expect(viewSwitch.mountFailed("source", new Error("source"))).toBe(true);
    expect(rendered.shown).toEqual(document.read());
    expect(rendered.active).toBe(true);
    expect(rendered.anchors).toEqual([null]);
    expect(viewSwitch.getState()).toMatchObject({
      active: "rendered",
      catchingUp: null,
      generation: { rendered: 0 },
      status: { kind: "failed", target: "source" },
    });
    expect(onActivated).toHaveBeenLastCalledWith("rendered");
  });

  it("gives input only once an async catch-up shows the version, retrying a cancelled one", async () => {
    const { document, viewSwitch, rendered } = setup("source");
    rendered.mode = "async";
    document.edit("ab");
    viewSwitch.mountFailed("source", new Error("source"));
    expect(viewSwitch.getState()).toMatchObject({ active: "rendered", catchingUp: "rendered" });
    expect(rendered.active).toBe(false);
    // Cancelled by other work: tried again, the same view kept.
    rendered.pending.shift()!.resolve(false);
    await flush();
    expect(rendered.pending).toHaveLength(1);
    expect(viewSwitch.getState().generation.rendered).toBe(0);
    // An outside change meanwhile: the newest version is what it must show.
    document.edit("abc");
    rendered.pending.shift()!.resolve(true);
    await flush();
    expect(rendered.active).toBe(false);
    rendered.pending.shift()!.resolve(true);
    await flush();
    expect(rendered.shown).toEqual(document.read());
    expect(rendered.active).toBe(true);
    expect(viewSwitch.getState().catchingUp).toBeNull();
  });

  it("builds the view left anew when it cannot show the text, or keeps being cancelled", async () => {
    const refused = setup("source");
    refused.document.edit("ab");
    refused.rendered.mode = "throw";
    refused.viewSwitch.mountFailed("source", new Error("source"));
    expect(refused.viewSwitch.getState()).toMatchObject({
      active: "rendered",
      catchingUp: null,
      generation: { rendered: 1, source: 0 },
    });
    expect(refused.rendered.active).toBe(false);

    const cancelled = setup("source");
    cancelled.document.edit("ab");
    cancelled.rendered.mode = "async";
    cancelled.viewSwitch.mountFailed("source", new Error("source"));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      cancelled.rendered.pending.shift()!.resolve(false);
      await flush();
    }
    expect(cancelled.viewSwitch.getState()).toMatchObject({
      catchingUp: null,
      generation: { rendered: 1 },
    });
    expect(cancelled.rendered.pending).toHaveLength(0);
    expect(cancelled.rendered.active).toBe(false);
  });

  it("pauses catching up, still without input, when the failed view is asked for again", async () => {
    const { document, viewSwitch, rendered, source } = setup("source");
    rendered.mode = "async";
    document.edit("ab");
    viewSwitch.mountFailed("source", new Error("source"));
    const catchUp = rendered.pending.shift()!;
    // Asked for again, Source is built anew and registers; it takes input from there.
    viewSwitch.request("source");
    expect(catchUp.signal.aborted).toBe(true);
    // The view left behind the text takes no input meanwhile.
    expect(viewSwitch.getState()).toMatchObject({ active: "rendered", catchingUp: "rendered" });
    catchUp.resolve(true);
    await flush();
    expect(rendered.active).toBe(false);
    expect(rendered.pending).toHaveLength(0);
    viewSwitch.register("source", source);
    await flush();
    expect(viewSwitch.getState().active).toBe("source");
    expect(source.active).toBe(true);
    expect(rendered.active).toBe(false);
  });

  it.each(["cancelled", "failed", "reversed"] as const)(
    "goes on catching up the view left input when a request for the failed one is %s",
    async (ending) => {
      const { document, viewSwitch, rendered } = setup("source");
      rendered.mode = "async";
      document.edit("ab");
      viewSwitch.mountFailed("source", new Error("source"));
      const paused = rendered.pending.shift()!;
      viewSwitch.request("source");
      expect(paused.signal.aborted).toBe(true);
      expect(viewSwitch.getState().catchingUp).toBe("rendered");
      if (ending === "cancelled") viewSwitch.cancel();
      else if (ending === "reversed") expect(viewSwitch.request("rendered")).toBe("active");
      else viewSwitch.mountFailed("source", new Error("source again"));
      paused.resolve(true);
      document.edit("abc");
      for (let turn = 0; turn < 8 && !rendered.active; turn += 1) {
        for (const work of rendered.pending.splice(0)) work.resolve(true);
        await flush();
      }
      expect(viewSwitch.getState()).toMatchObject({ active: "rendered", catchingUp: null });
      expect(rendered.active).toBe(true);
      expect(rendered.shown).toEqual(document.read());
    },
  );

  it("retries the view that failed with input, not an earlier request for the other", async () => {
    const { document, viewSwitch, rendered, source } = setup("source");
    // The last request was for Rendered, held and given up once the hold cleared.
    source.hold = "Pending input.";
    expect(viewSwitch.request("rendered", { revealLine: 4 })).toBe("held");
    source.hold = null;
    viewSwitch.sourceChanged();
    expect(viewSwitch.getState()).toMatchObject({ active: "source", status: { kind: "idle" } });
    rendered.mode = "async";
    document.edit("ab");
    // Source fails while it has input; no one asked for it.
    viewSwitch.mountFailed("source", new Error("source"));
    const catchUp = rendered.pending.shift()!;
    expect(viewSwitch.retry()).toBe("preparing");
    expect(catchUp.signal.aborted).toBe(true);
    expect(viewSwitch.getState()).toMatchObject({
      active: "rendered",
      catchingUp: "rendered",
      mounted: new Set(["rendered", "source"]),
      status: { kind: "preparing", target: "source" },
    });
    const rebuilt = fakeView("source", document.read());
    const activate = vi.spyOn(rebuilt, "activate");
    viewSwitch.register("source", rebuilt);
    await flush();
    expect(viewSwitch.getState()).toMatchObject({ active: "source", catchingUp: null });
    expect(rebuilt.active).toBe(true);
    expect(rendered.active).toBe(false);
    expect(rendered.anchors).toEqual([]);
    // Without the line the request for Rendered was to reveal.
    expect(activate).toHaveBeenCalledExactlyOnceWith(
      { selection: { anchor: 1, head: 1 }, top: null },
      {},
    );
    // A failed retry lets the view left input go on catching up and take input.
    viewSwitch.mountFailed("source", new Error("source again"));
    for (let turn = 0; turn < 8 && !rendered.active; turn += 1) {
      for (const work of rendered.pending.splice(0)) work.resolve(true);
      await flush();
    }
    expect(viewSwitch.getState()).toMatchObject({ active: "rendered", catchingUp: null });
    expect(rendered.shown).toEqual(document.read());
  });

  it("catches up a view that registers anew while it catches up, as the new one", async () => {
    const { document, viewSwitch, rendered } = setup("source");
    rendered.mode = "async";
    document.edit("ab");
    viewSwitch.mountFailed("source", new Error("source"));
    const replaced = rendered.pending.shift()!;
    const survivor = fakeView("rendered", null);
    viewSwitch.register("rendered", survivor);
    await flush();
    expect(replaced.signal.aborted).toBe(true);
    replaced.resolve(true);
    await flush();
    expect(viewSwitch.getState()).toMatchObject({ active: "rendered", catchingUp: null });
    expect(survivor.active).toBe(true);
    expect(survivor.shown).toEqual(document.read());
    expect(rendered.active).toBe(false);
  });

  it("catches up a view that registers anew while a request for the failed one is open, once it is cancelled", async () => {
    const { document, viewSwitch, rendered } = setup("source");
    rendered.mode = "async";
    document.edit("ab");
    viewSwitch.mountFailed("source", new Error("source"));
    const paused = rendered.pending.shift()!;
    expect(viewSwitch.request("source")).toBe("preparing");
    // Rendered's editor is replaced while it waits; neither object takes input yet.
    const survivor = fakeView("rendered", null);
    survivor.mode = "async";
    viewSwitch.register("rendered", survivor);
    await flush();
    expect(survivor.pending).toHaveLength(0);
    expect(viewSwitch.getState().catchingUp).toBe("rendered");
    viewSwitch.cancel();
    paused.resolve(true);
    document.edit("abc");
    for (let turn = 0; turn < 8 && !survivor.active; turn += 1) {
      for (const work of survivor.pending.splice(0)) work.resolve(true);
      await flush();
    }
    expect(viewSwitch.getState()).toMatchObject({
      active: "rendered",
      catchingUp: null,
      status: { kind: "idle" },
    });
    expect(survivor.active).toBe(true);
    expect(survivor.shown).toEqual(document.read());
    expect(rendered.active).toBe(false);
    expect(rendered.pending).toHaveLength(0);
  });

  it("drops a pending preparation on an immediate reversal", async () => {
    const { document, viewSwitch, rendered, source } = setup("source");
    rendered.mode = "async";
    document.edit("b");
    viewSwitch.request("rendered");
    const pending = rendered.pending.shift()!;
    expect(viewSwitch.request("source")).toBe("active");
    expect(pending.signal.aborted).toBe(true);
    expect(viewSwitch.getState().status).toEqual({ kind: "idle" });
    pending.resolve(true);
    await flush();
    expect(viewSwitch.getState().active).toBe("source");
    expect(source.active).toBe(true);
    expect(rendered.active).toBe(false);
  });

  it("mounts a missing view, then continues once it registers", async () => {
    const document = createDocument();
    const viewSwitch = createMarkdownViewSwitch({ initial: "rendered", readTarget: document.read });
    const rendered = fakeView("rendered", document.read());
    viewSwitch.register("rendered", rendered);
    expect(viewSwitch.request("source")).toBe("preparing");
    expect(viewSwitch.getState().mounted.has("source")).toBe(true);
    const source = fakeView("source", null);
    viewSwitch.register("source", source);
    expect(source.active).toBe(false);
    await flush();
    expect(viewSwitch.getState().active).toBe("source");
    expect(source.active).toBe(true);
  });

  it("aborts a preparation whose view is replaced", async () => {
    const { document, viewSwitch, rendered } = setup("source");
    rendered.mode = "async";
    document.edit("b");
    const unregister = viewSwitch.register("rendered", rendered);
    viewSwitch.request("rendered");
    const pending = rendered.pending.shift()!;
    unregister();
    expect(pending.signal.aborted).toBe(true);
    const replacement = fakeView("rendered", null);
    viewSwitch.register("rendered", replacement);
    await flush();
    expect(viewSwitch.getState().active).toBe("rendered");
    expect(replacement.shown?.editVersion).toBe(2);
  });

  it("reveals a line in the active view without switching", () => {
    const { viewSwitch, source } = setup("source");
    const reveal = vi.fn();
    source.reveal = reveal;
    expect(viewSwitch.request("source", { revealLine: 7 })).toBe("active");
    expect(reveal).toHaveBeenCalledWith(7);
  });

  it("gives the history step to the view as it takes input, once", () => {
    const { viewSwitch, source } = setup("rendered");
    const step = { direction: "undo", basedOnVersion: 1 } as const;
    expect(viewSwitch.request("source", { historyStep: step })).toBe("switched");
    expect(source.steps).toEqual([step]);
    expect(source.active).toBe(true);
    // Already active: nothing takes it again.
    expect(viewSwitch.request("source", { historyStep: step })).toBe("active");
    expect(source.steps).toEqual([step]);
  });

  it("gives the history step only once an async preparation hands input over", async () => {
    const { document, viewSwitch, rendered } = setup("source");
    rendered.mode = "async";
    document.edit("b");
    const step = { direction: "redo", basedOnVersion: 2 } as const;
    expect(viewSwitch.request("rendered", { historyStep: step })).toBe("preparing");
    expect(rendered.steps).toEqual([]);
    rendered.pending.shift()!.resolve(true);
    await flush();
    expect(rendered.steps).toEqual([step]);
  });

  it("drops the history step when its request fails, is replaced, held, cancelled or retried", async () => {
    const { document, viewSwitch, rendered, source } = setup("source");
    rendered.mode = "async";
    document.edit("b");
    const step = { direction: "undo", basedOnVersion: 2 } as const;
    viewSwitch.request("rendered", { historyStep: step });
    rendered.pending.shift()!.resolve(false);
    await flush();
    expect(viewSwitch.getState().status.kind).toBe("failed");
    // A retry is the writer's own request, without the step that came with the first one.
    rendered.mode = "sync";
    expect(viewSwitch.retry()).toBe("switched");
    expect(rendered.steps).toEqual([]);

    viewSwitch.request("source");
    rendered.mode = "async";
    document.edit("bc");
    viewSwitch.request("rendered", { historyStep: step });
    viewSwitch.request("rendered");
    rendered.pending.at(-1)!.resolve(true);
    await flush();
    expect(viewSwitch.getState().active).toBe("rendered");
    expect(rendered.steps).toEqual([]);

    viewSwitch.request("source");
    document.edit("bcd");
    viewSwitch.request("rendered", { historyStep: step });
    viewSwitch.cancel();
    for (const pending of rendered.pending) pending.resolve(true);
    await flush();
    expect(viewSwitch.getState().active).toBe("source");
    expect(rendered.steps).toEqual([]);

    rendered.mode = "sync";
    expect(viewSwitch.request("rendered")).toBe("switched");
    // Held by the view with input: the step goes with the held request, never later.
    rendered.hold = "Rendered holds an edit.";
    expect(viewSwitch.request("source", { historyStep: step })).toBe("held");
    rendered.hold = null;
    viewSwitch.sourceChanged();
    expect(viewSwitch.getState()).toMatchObject({ active: "rendered", status: { kind: "idle" } });
    expect(viewSwitch.request("source")).toBe("switched");
    expect(viewSwitch.retry()).toBe("active");
    expect(source.steps).toEqual([]);
    expect(rendered.steps).toEqual([]);
  });

  describe("a requested Source that never registers", () => {
    /** Rendered registered with input; Source not yet built. */
    function setupUnbuilt(initial: MarkdownViewKind = "rendered") {
      const document = createDocument();
      const onActivated = vi.fn();
      const viewSwitch = createMarkdownViewSwitch({
        initial,
        readTarget: document.read,
        onActivated,
      });
      const rendered = fakeView("rendered", document.read());
      viewSwitch.register("rendered", rendered);
      rendered.active = initial === "rendered";
      return { document, viewSwitch, rendered, onActivated };
    }

    it("fails after a generous wait, unmounts it, and a retry builds it anew", async () => {
      vi.useFakeTimers();
      try {
        const { viewSwitch, rendered, onActivated } = setupUnbuilt();
        expect(viewSwitch.request("source")).toBe("preparing");
        expect(viewSwitch.getState().mounted.has("source")).toBe(true);
        await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS - 1);
        expect(viewSwitch.getState().status).toEqual({ kind: "preparing", target: "source" });
        await vi.advanceTimersByTimeAsync(1);
        expect(viewSwitch.getState()).toMatchObject({
          active: "rendered",
          generation: { source: 1 },
          status: { kind: "failed", target: "source" },
        });
        expect(viewSwitch.getState().mounted.has("source")).toBe(false);
        expect(rendered.active).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        // The old view registering late, just before it unmounts, does not act on the request
        // it gave up.
        const late = fakeView("source", null);
        const unregisterLate = viewSwitch.register("source", late);
        await vi.advanceTimersByTimeAsync(0);
        expect(late.active).toBe(false);
        expect(late.shown).toBeNull();
        expect(viewSwitch.getState()).toMatchObject({
          active: "rendered",
          status: { kind: "failed", target: "source" },
        });
        unregisterLate();
        expect(viewSwitch.retry()).toBe("preparing");
        expect(viewSwitch.getState().mounted.has("source")).toBe(true);
        const rebuilt = fakeView("source", null);
        viewSwitch.register("source", rebuilt);
        await vi.advanceTimersByTimeAsync(0);
        expect(viewSwitch.getState()).toMatchObject({ active: "source", status: { kind: "idle" } });
        expect(rebuilt.active).toBe(true);
        expect(late.active).toBe(false);
        expect(onActivated).toHaveBeenCalledExactlyOnceWith("source");
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("fails when its editor detaches during an async preparation and never comes back", async () => {
      vi.useFakeTimers();
      try {
        const { document, viewSwitch, rendered } = setupUnbuilt();
        const source = fakeView("source", null);
        source.mode = "async";
        const unregister = viewSwitch.register("source", source);
        document.edit("b");
        expect(viewSwitch.request("source")).toBe("preparing");
        const detached = source.pending.shift()!;
        unregister();
        expect(detached.signal.aborted).toBe(true);
        detached.resolve(true);
        await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS);
        expect(viewSwitch.getState().status).toMatchObject({ kind: "failed", target: "source" });
        expect(source.active).toBe(false);
        expect(rendered.active).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("waits again for an editor that detaches and comes back, and switches without a deadline left", async () => {
      vi.useFakeTimers();
      try {
        const { document, viewSwitch } = setupUnbuilt();
        const source = fakeView("source", null);
        source.mode = "async";
        const unregister = viewSwitch.register("source", source);
        document.edit("b");
        viewSwitch.request("source");
        const detached = source.pending.shift()!;
        unregister();
        detached.resolve(true);
        await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS / 2);
        viewSwitch.register("source", source);
        await vi.advanceTimersByTimeAsync(0);
        source.pending.shift()!.resolve(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(viewSwitch.getState()).toMatchObject({ active: "source", status: { kind: "idle" } });
        expect(source.active).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(["cancelled", "reversed", "disposed"] as const)(
      "leaves no deadline once the request is %s",
      async (ending) => {
        vi.useFakeTimers();
        try {
          const { viewSwitch, rendered } = setupUnbuilt();
          viewSwitch.request("source");
          expect(vi.getTimerCount()).toBe(1);
          if (ending === "cancelled") viewSwitch.cancel();
          else if (ending === "reversed") viewSwitch.request("rendered");
          else viewSwitch.dispose();
          expect(vi.getTimerCount()).toBe(0);
          await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS * 2);
          expect(viewSwitch.getState().status.kind).not.toBe("failed");
          if (ending !== "disposed") expect(viewSwitch.getState().status).toEqual({ kind: "idle" });
          expect(rendered.active).toBe(true);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it("lets the view left input go on catching up once the request fails", async () => {
      vi.useFakeTimers();
      try {
        const { document, viewSwitch, rendered } = setup("source");
        rendered.mode = "async";
        document.edit("ab");
        viewSwitch.mountFailed("source", new Error("source"));
        const paused = rendered.pending.shift()!;
        expect(viewSwitch.request("source")).toBe("preparing");
        expect(paused.signal.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS);
        expect(viewSwitch.getState().status).toMatchObject({ kind: "failed", target: "source" });
        for (let turn = 0; turn < 8 && !rendered.active; turn += 1) {
          for (const work of rendered.pending.splice(0)) work.resolve(true);
          await vi.advanceTimersByTimeAsync(0);
        }
        expect(viewSwitch.getState()).toMatchObject({ active: "rendered", catchingUp: null });
        expect(rendered.shown).toEqual(document.read());
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops the deadline once Source registers, however long its preparation then takes", async () => {
      vi.useFakeTimers();
      try {
        const { document, viewSwitch } = setupUnbuilt();
        document.edit("b");
        viewSwitch.request("source");
        await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS - 1);
        const source = fakeView("source", null);
        source.mode = "async";
        viewSwitch.register("source", source);
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS * 3);
        expect(viewSwitch.getState().status).toEqual({ kind: "preparing", target: "source" });
        source.pending.shift()!.resolve(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(viewSwitch.getState()).toMatchObject({ active: "source", status: { kind: "idle" } });
      } finally {
        vi.useRealTimers();
      }
    });

    it("gives Rendered, which registers once its text is parsed, no such deadline", async () => {
      vi.useFakeTimers();
      try {
        const document = createDocument();
        const viewSwitch = createMarkdownViewSwitch({
          initial: "source",
          readTarget: document.read,
        });
        viewSwitch.register("source", fakeView("source", document.read()));
        expect(viewSwitch.request("rendered")).toBe("preparing");
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(SOURCE_REGISTRATION_MS * 3);
        expect(viewSwitch.getState().status).toEqual({ kind: "preparing", target: "rendered" });
        viewSwitch.dispose();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("a view that throws as it takes input", () => {
    it("is unmounted, the view it came from takes input back, and a retry builds it anew", async () => {
      const { viewSwitch, rendered, source, onActivated } = setup();
      viewSwitch.prewarm("source");
      source.activate = () => {
        throw new Error("Source cannot take input.");
      };
      expect(viewSwitch.request("source")).toBe("failed");
      expect(viewSwitch.getState()).toMatchObject({
        active: "rendered",
        catchingUp: null,
        status: { kind: "failed", target: "source" },
      });
      expect(viewSwitch.getState().mounted.has("source")).toBe(false);
      expect(rendered.active).toBe(true);
      expect(rendered.anchors).toEqual([null]);
      expect(onActivated).not.toHaveBeenCalledWith("source");
      expect(viewSwitch.retry()).toBe("preparing");
      const rebuilt = fakeView("source", null);
      viewSwitch.register("source", rebuilt);
      await flush();
      expect(viewSwitch.getState()).toMatchObject({ active: "source", status: { kind: "idle" } });
      expect(rebuilt.active).toBe(true);
      expect(rendered.active).toBe(false);
    });

    it("does the same after an async preparation, leaving nothing unhandled", async () => {
      const { document, viewSwitch, rendered, source } = setup();
      source.mode = "async";
      document.edit("b");
      source.activate = () => {
        throw new Error("Source cannot take input.");
      };
      expect(viewSwitch.request("source")).toBe("preparing");
      source.pending.shift()!.resolve(true);
      await flush();
      expect(viewSwitch.getState()).toMatchObject({
        active: "rendered",
        catchingUp: null,
        status: { kind: "failed", target: "source" },
      });
      // Caught up to the text the document moved to, then given input back.
      expect(rendered.shown).toEqual(document.read());
      expect(rendered.active).toBe(true);
    });

    it("builds the view it came from anew when it cannot take input back either, once", () => {
      const { viewSwitch, rendered, source } = setup();
      const sourceActivate = vi.fn(() => {
        throw new Error("Source cannot take input.");
      });
      const renderedActivate = vi.fn(() => {
        throw new Error("Rendered cannot take input back.");
      });
      source.activate = sourceActivate;
      rendered.activate = renderedActivate;
      expect(viewSwitch.request("source")).toBe("failed");
      expect(viewSwitch.getState()).toMatchObject({
        active: "rendered",
        catchingUp: null,
        generation: { rendered: 1, source: 0 },
        status: { kind: "failed", target: "source" },
      });
      expect(sourceActivate).toHaveBeenCalledTimes(1);
      expect(renderedActivate).toHaveBeenCalledTimes(1);
    });
  });
});
