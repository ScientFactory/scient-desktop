import { fakeTimers } from "../../../test/render";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import type { optimisticFileAtom } from "~/components/files/projectFilesQueryState";
import {
  isLocalInkEdit,
  withInkEdit,
} from "../markdownEditor/persistence/documentViewNotifications";
import { panelDraft } from "./panelDraft";

type Draft = Atom.Type<ReturnType<typeof optimisticFileAtom>>;
function file(contents: string): Draft {
  return {
    saved: false,
    replaces: null,
    changedOnDisk: false,
    data: {
      relativePath: "article.tex",
      contents,
      byteLength: contents.length,
      truncated: false,
      revision: "r",
    },
  };
}

it("delays only the matching panel while other paths see live drafts", async () => {
  const registry = AtomRegistry.make();
  const a = Atom.make<Draft>(null);
  const b = Atom.make<Draft>(null);
  const view = panelDraft(a);
  const seen = vi.fn();
  const stop = registry.subscribe(view, seen);
  const unmount = registry.mount(panelDraft(b));
  try {
    const lease = () => () => {};
    withInkEdit(
      lease,
      () => {
        expect(isLocalInkEdit(lease)).toBe(true);
        registry.set(a, file("1"));
        registry.set(a, file("12"));
        registry.set(b, file("other"));
      },
      undefined,
      a,
    );
    expect(isLocalInkEdit(lease)).toBe(false);
    expect(registry.get(a)?.data.contents).toBe("12");
    expect(registry.get(panelDraft(b))?.data.contents).toBe("other");
    expect(seen).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
    expect(registry.get(view)).toBe(registry.get(a));
    using _timers = fakeTimers();
    withInkEdit(
      () => () => {},
      () => registry.set(a, file("123")),
      undefined,
      a,
    );
    registry.set(a, file("external"));
    expect(registry.get(view)).toBe(registry.get(a));
    vi.advanceTimersByTime(300);
    expect(seen).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    unmount();
    registry.dispose();
  }
});
