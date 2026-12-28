import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComputeCitation } from "@t3tools/contracts/fileCitations";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import {
  cancelComputeQuoteReveal,
  finishComputeQuoteReveal,
  requestComputeQuoteReveal,
  usePendingComputeQuote,
} from "./computeQuoteReveal";

const citation: ComputeCitation = {
  kind: "compute",
  version: 1,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  cwd: "/project",
  place: { _tag: "run", sessionId: "session", executionId: "run", path: null },
  text: "the quoted line",
  start: 0,
  end: 15,
  prefix: "",
  suffix: "",
};

function Pending(props: {
  readonly threadId: string;
  readonly onSeen: (text: string | null) => void;
}) {
  const seen = usePendingComputeQuote(
    { environmentId: citation.environmentId, threadId: ThreadId.make(props.threadId) },
    (pending) => pending.text,
  );
  props.onSeen(seen);
  return null;
}

function Latest(props: { readonly onSeen: (pending: ComputeCitation | null) => void }) {
  props.onSeen(usePendingComputeQuote(citation, (pending) => pending));
  return null;
}

describe("a pending reveal", () => {
  it("belongs to its own conversation", async () => {
    const here = vi.fn();
    const elsewhere = vi.fn();
    requestComputeQuoteReveal(citation);
    await using _screen = await render(
      <>
        <Pending threadId="thread" onSeen={here} />
        <Pending threadId="other" onSeen={elsewhere} />
      </>,
      { router: false },
    );
    expect(here).toHaveBeenLastCalledWith("the quoted line");
    expect(elsewhere).toHaveBeenLastCalledWith(null);
    cancelComputeQuoteReveal();
  });

  it("is cleared only by the request it belongs to", async () => {
    const seen = vi.fn<(pending: ComputeCitation | null) => void>();
    const latest = () => seen.mock.lastCall?.[0] ?? null;
    await using _screen = await render(<Latest onSeen={seen} />, { router: false });
    await act(async () => requestComputeQuoteReveal(citation));
    const first = latest()!;
    await act(async () => requestComputeQuoteReveal(citation));
    const second = latest()!;
    expect(second).not.toBe(first);
    await act(async () => finishComputeQuoteReveal(first));
    expect(latest()).toBe(second);
    await act(async () => finishComputeQuoteReveal(second));
    expect(latest()).toBeNull();
  });
});
