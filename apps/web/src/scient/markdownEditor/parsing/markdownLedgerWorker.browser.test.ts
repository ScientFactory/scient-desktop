import {
  createMarkdownSourceLedger,
  updateMarkdownSourceLedger,
  type MarkdownSourceLedger,
} from "@scientfactory/scient-markdown";
import { markdownSourceLedgerSnapshot } from "@scientfactory/scient-markdown/ledger";
import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../../../test/render";

import type {
  MarkdownLedgerWorkerReply,
  MarkdownLedgerWorkerRequest,
} from "./markdownLedgerProtocol";

import {
  createMarkdownLedgerParser,
  MarkdownLedgerCancelledError,
  MarkdownLedgerRefusedError,
  type MarkdownLedgerParser,
} from "./markdownLedgerWorker";

function comparable(ledger: MarkdownSourceLedger) {
  return {
    prefix: ledger.prefix,
    hasReferenceDefinitions: ledger.hasReferenceDefinitions,
    contextSources: [...ledger.contextSources],
    blocks: ledger.blocks.map((block) => ({
      id: block.id,
      kind: block.kind,
      start: block.start,
      contentEnd: block.contentEnd,
      end: block.end,
      source: block.source,
      logicalText: block.logicalText,
      textSpans: block.textSpans.map((span) => ({ ...span })),
      nestedBlockKinds: [...block.nestedBlockKinds],
      styleTags: block.styleTags,
    })),
  };
}

// Named references decode through `decode-named-character-reference`. Vite aliases it to the
// package's DOM-free decoder for the page and the worker alike, so both must decode identically.
const ENTITIES =
  "Caf&eacute; &copy; 2026 &amp; &notit; &not &AElig; &zwj; &unknownentity; &#x1F600;\n";
const FIXTURE = [
  "# Entities &mdash; ניסוי\n",
  ENTITIES,
  "- item &hellip;\n- [link &amp; more][ref]\n",
  "| a &lt; b | c |\n| --- | --- |\n| &gt; | &nbsp; |\n",
  "> quote &laquo;x&raquo;\n",
  '[ref]: https://example.com/?a=1&amp;b=2 "T&iacute;tle"\n',
].join("\n");

/** A parser for one test: `using parser = owned(...)` disposes it when the test ends. */
function owned(parser: MarkdownLedgerParser): MarkdownLedgerParser & Disposable {
  return Object.assign(parser, { [Symbol.dispose]: () => parser.dispose() });
}

describe("Markdown ledger worker", () => {
  it("parses named character references in a real worker exactly like the page", async () => {
    using parser = owned(createMarkdownLedgerParser());
    const source = FIXTURE.repeat(40);
    const ledger = await parser.parse(source);
    expect(parser.usesWorker).toBe(true);
    expect(comparable(ledger)).toEqual(comparable(createMarkdownSourceLedger(source)));
    // CommonMark decodes a named reference only with its semicolon and only when it exists.
    expect(
      ledger.blocks.some((block) =>
        block.logicalText.includes("Café © 2026 & &notit; &not Æ \u200D &unknownentity; 😀"),
      ),
    ).toBe(true);
  });

  it("keeps an adopted ledger incremental", async () => {
    using parser = owned(createMarkdownLedgerParser());
    const source = FIXTURE.repeat(10);
    const ledger = await parser.parse(source);
    const offset = source.lastIndexOf("&hellip;");
    const patches = [{ start: offset, end: offset, replacement: "&copy; " }];
    const next = source.slice(0, offset) + "&copy; " + source.slice(offset);
    const update = updateMarkdownSourceLedger(ledger, patches, next);
    expect(update.status).toBe("incremental");
    if (update.status !== "incremental") return;
    const fresh = comparable(createMarkdownSourceLedger(next));
    const updated = comparable(update.ledger);
    expect({ ...updated, blocks: updated.blocks.map(({ id: _id, ...block }) => block) }).toEqual({
      ...fresh,
      blocks: fresh.blocks.map(({ id: _id, ...block }) => block),
    });
  });

  it("reads a setext heading under a link definition in the worker", async () => {
    using parser = owned(createMarkdownLedgerParser());
    const ledger = await parser.parse("[a]:k\nt\n-");
    expect(parser.usesWorker).toBe(true);
    expect(ledger.blocks.map((block) => [block.kind, block.start])).toEqual([
      ["definition", 0],
      ["heading", 6],
    ]);
  });

  it("drops a cancelled request", async () => {
    using parser = owned(createMarkdownLedgerParser());
    const controller = new AbortController();
    const first = parser.parse(FIXTURE.repeat(200), controller.signal);
    controller.abort();
    await expect(first).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    expect((await parser.parse("ok\n")).blocks).toHaveLength(1);
  });

  it("falls back to the main thread after a worker failure", async () => {
    using parser = owned(
      createMarkdownLedgerParser(
        () => new Worker(URL.createObjectURL(new Blob(["throw new Error('boom')"]))),
      ),
    );
    const source = FIXTURE.repeat(5);
    const ledger = await parser.parse(source);
    expect(parser.usesWorker).toBe(false);
    expect(comparable(ledger)).toEqual(comparable(createMarkdownSourceLedger(source)));
  });
});

/** A worker the test answers by hand. Counts listeners still attached to it. */
class ControlledWorker extends EventTarget {
  readonly posted: MarkdownLedgerWorkerRequest[] = [];
  terminated = false;
  listeners = 0;
  failPost = false;

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: AddEventListenerOptions | boolean,
  ): void {
    super.addEventListener(type, listener, options);
    this.listeners += 1;
    const signal = typeof options === "object" ? options.signal : undefined;
    signal?.addEventListener("abort", () => (this.listeners -= 1), { once: true });
  }

  postMessage(message: MarkdownLedgerWorkerRequest): void {
    if (this.failPost) throw new DOMException("Could not clone.", "DataCloneError");
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  /** Answers a posted request the way the real worker would. */
  answer(request: MarkdownLedgerWorkerRequest = this.posted.at(-1)!): void {
    const reply: MarkdownLedgerWorkerReply = {
      id: request.id,
      raw: markdownSourceLedgerSnapshot(createMarkdownSourceLedger(request.source)).raw,
    };
    this.dispatchEvent(new MessageEvent("message", { data: reply }));
  }

  /** Refuses a posted request the way the real worker does when the parser throws. */
  refuse(request: MarkdownLedgerWorkerRequest, message: string): void {
    const reply: MarkdownLedgerWorkerReply = { id: request.id, refused: message };
    this.dispatchEvent(new MessageEvent("message", { data: reply }));
  }

  crash(): void {
    this.dispatchEvent(new Event("error", { cancelable: true }));
  }
}

function controlled() {
  const workers: ControlledWorker[] = [];
  const parser = owned(
    createMarkdownLedgerParser(() => {
      const worker = new ControlledWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    }),
  );
  return { parser, workers, [Symbol.dispose]: () => parser.dispose() };
}

async function settled<T>(promise: Promise<T>): Promise<"resolved" | "rejected" | "pending"> {
  const state = await Promise.race([
    promise.then(
      () => "resolved" as const,
      () => "rejected" as const,
    ),
    // Microtasks only, so this also works under fake timers.
    new Promise<"pending">((resolve) => {
      let ticks = 10;
      const tick = () => (--ticks > 0 ? queueMicrotask(tick) : resolve("pending"));
      queueMicrotask(tick);
    }),
  ]);
  return state;
}

describe("Markdown ledger worker requests", () => {
  it("reports a refused text and keeps serving later parses", async () => {
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const refused = parser.parse("Refused.\n");
    workers[0]!.refuse(workers[0]!.posted[0]!, "Invalid Markdown source range.");
    await expect(refused).rejects.toBeInstanceOf(MarkdownLedgerRefusedError);
    await expect(refused).rejects.toThrow("Invalid Markdown source range.");
    const later = parser.parse("Fine &amp; well\n");
    expect(workers).toHaveLength(1);
    workers[0]!.answer();
    expect((await later).blocks[0]?.logicalText).toBe("Fine & well");
  });

  it("rejects a cancelled parse at once and does not make the next one wait for it", async () => {
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const controller = new AbortController();
    const first = parser.parse("a\n", controller.signal);
    controller.abort();
    await expect(first).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    const second = parser.parse("b\n");
    // The old worker is still busy with "a"; new work replaces it instead of queueing behind it.
    expect(workers).toHaveLength(2);
    expect(workers[0]).toMatchObject({ terminated: true, listeners: 0 });
    expect(workers[1]!.posted.map((request) => request.source)).toEqual(["b\n"]);
    workers[1]!.answer();
    expect((await second).blocks[0]?.logicalText).toBe("b");
    expect(parser.usesWorker).toBe(true);
  });

  it("keeps the worker when a cancelled parse ends before new work arrives", async () => {
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const controller = new AbortController();
    const first = parser.parse("a\n", controller.signal);
    controller.abort();
    await expect(first).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    workers[0]!.answer();
    const next = parser.parse("c\n");
    expect(workers).toHaveLength(1);
    workers[0]!.answer();
    expect((await next).blocks[0]?.logicalText).toBe("c");
  });

  it("drops a cancelled queued parse without posting it, and keeps the order of the rest", async () => {
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const controller = new AbortController();
    const first = parser.parse("one\n");
    const middle = parser.parse("two\n", controller.signal);
    const last = parser.parse("three\n");
    controller.abort();
    await expect(middle).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    workers[0]!.answer();
    expect((await first).blocks[0]?.logicalText).toBe("one");
    workers[0]!.answer();
    expect((await last).blocks[0]?.logicalText).toBe("three");
    expect(workers[0]!.posted.map((request) => request.source)).toEqual(["one\n", "three\n"]);
  });

  it("ignores replies, errors and stall timers from a retired worker", async () => {
    using _timers = fakeTimers();
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const controller = new AbortController();
    void parser.parse("a\n", controller.signal).catch(() => {});
    controller.abort();
    const second = parser.parse("b\n");
    const retired = workers[0]!;
    retired.answer(retired.posted[0]);
    retired.crash();
    vi.advanceTimersByTime(60_000 - 1);
    expect(await settled(second)).toBe("pending");
    expect(parser.usesWorker).toBe(true);
    workers[1]!.answer();
    expect(await settled(second)).toBe("resolved");
    // Nothing is left to time out.
    vi.advanceTimersByTime(120_000);
    expect(workers).toHaveLength(2);
    expect(parser.usesWorker).toBe(true);
  });

  it("replaces a worker stuck on a cancelled parse without giving up on workers", async () => {
    using _timers = fakeTimers();
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const controller = new AbortController();
    void parser.parse("a\n", controller.signal).catch(() => {});
    controller.abort();
    vi.advanceTimersByTime(60_000);
    expect(workers[0]).toMatchObject({ terminated: true, listeners: 0 });
    expect(parser.usesWorker).toBe(true);
    const next = parser.parse("b\n");
    workers[1]!.answer();
    expect((await next).blocks).toHaveLength(1);
  });

  it("parses on the main thread when a live parse stalls", async () => {
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    let parse: Promise<MarkdownSourceLedger>;
    {
      using _timers = fakeTimers();
      parse = parser.parse("stalled\n");
      vi.advanceTimersByTime(60_000);
    }
    expect((await parse).blocks[0]?.logicalText).toBe("stalled");
    expect(parser.usesWorker).toBe(false);
    expect(workers[0]).toMatchObject({ terminated: true, listeners: 0 });
  });

  it("parses on the main thread when posting to the worker throws", async () => {
    const workers: ControlledWorker[] = [];
    using parser = owned(
      createMarkdownLedgerParser(() => {
        const worker = new ControlledWorker();
        worker.failPost = true;
        workers.push(worker);
        return worker as unknown as Worker;
      }),
    );
    expect((await parser.parse("x &amp; y\n")).blocks[0]?.logicalText).toBe("x & y");
    expect(parser.usesWorker).toBe(false);
    expect(workers[0]).toMatchObject({ terminated: true, listeners: 0 });
  });

  it("parses running and queued work on the main thread when the worker fails", async () => {
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const queued = [parser.parse("first\n"), parser.parse("second\n")];
    workers[0]!.crash();
    expect((await Promise.all(queued)).map((ledger) => ledger.blocks[0]?.logicalText)).toEqual([
      "first",
      "second",
    ]);
    expect(workers[0]).toMatchObject({ terminated: true, listeners: 0 });
    // Later work stays on the main thread: no respawn loop.
    expect((await parser.parse("third\n")).blocks).toHaveLength(1);
    expect(workers).toHaveLength(1);
  });

  it("cancels a main-thread parse promptly", async () => {
    using parser = owned(createMarkdownLedgerParser(null));
    const controller = new AbortController();
    const parse = parser.parse(FIXTURE.repeat(400), controller.signal);
    controller.abort();
    await expect(parse).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    expect((await parser.parse("after\n")).blocks).toHaveLength(1);
  });

  it("disposes: rejects queued, running and main-thread parses and detaches everything", async () => {
    using controlledParser = controlled();
    const { parser, workers } = controlledParser;
    const controller = new AbortController();
    const running = parser.parse("a\n", controller.signal);
    const queued = parser.parse("b\n");
    parser.dispose();
    await expect(running).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    await expect(queued).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    expect(workers[0]).toMatchObject({ terminated: true, listeners: 0 });
    await expect(parser.parse("c\n")).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    expect(workers).toHaveLength(1);

    const slices = createMarkdownLedgerParser(null);
    const slow = slices.parse(FIXTURE.repeat(400));
    slices.dispose();
    await expect(slow).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
  });

  it("serves a healthy parse right after a cancelled one in a real worker", async () => {
    using parser = owned(createMarkdownLedgerParser());
    const controller = new AbortController();
    const big = parser.parse(FIXTURE.repeat(2_000), controller.signal);
    // Leave while the worker has it; the next parse must not wait for that one.
    controller.abort();
    await expect(big).rejects.toBeInstanceOf(MarkdownLedgerCancelledError);
    const small = await parser.parse("Fine &amp; well\n");
    expect(small.blocks[0]?.logicalText).toBe("Fine & well");
    expect(parser.usesWorker).toBe(true);
  });
});
