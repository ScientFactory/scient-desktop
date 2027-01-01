import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import {
  checkMacCodeSources,
  lastCodeSourcesCheck,
  readCodesFresh,
  runSignInCodesWorker,
  type CodeReaders,
} from "./codeSourcesHelper.ts";

const readers = (overrides: Partial<CodeReaders> = {}): CodeReaders => ({
  messagesStatus: () => "denied",
  mailStatus: () => "ready",
  readMessageCodes: () => {
    throw new Error("Not permitted");
  },
  readMailCodes: () => [
    {
      key: "mail:7",
      code: "482913",
      source: "mail",
      at: 1_000,
      sender: "no-reply@example.com",
      toAccount: true,
      // Whatever else a reader carries stays in the reader's process.
      ...({ text: "Your example.com code is 482913" } as object),
    },
  ],
  ...overrides,
});

it("prints only whether each source reads, or each code with what choosing it needs", () => {
  expect(runSignInCodesWorker(["readable"], readers())).toEqual({
    messages: "denied",
    mail: "ready",
  });
  const look = { sinceMs: 0, service: ["example"], sites: ["example.com"] };
  const printed = JSON.stringify(runSignInCodesWorker(["codes", JSON.stringify(look)], readers()));
  expect(JSON.parse(printed)).toEqual({
    messages: null,
    mail: [
      {
        key: "mail:7",
        code: "482913",
        source: "mail",
        at: 1_000,
        sender: "no-reply@example.com",
        toAccount: true,
      },
    ],
  });
  // A refused source reports no access; the other still answers.
  expect(printed).not.toContain("Your example.com code");
  expect(runSignInCodesWorker(["other"], readers())).toEqual([]);
});

it.effect("asks a new process each time, and keeps only well-formed codes", () =>
  Effect.gen(function* () {
    const runs: Array<ReadonlyArray<string>> = [];
    let granted = false;
    const run = async (args: ReadonlyArray<string>) => {
      runs.push(args);
      return args[0] === "readable"
        ? { messages: granted, mail: false }
        : {
            mail: [],
            messages: [
              { key: "messages:1", code: "123456", source: "messages", at: 1, sender: "+1555" },
              { key: "messages:2", code: "not digits", source: "messages", at: 2, sender: "+1555" },
            ],
          };
    };
    // regression: a grant made while Scient ran wasn't seen until a restart.
    expect((yield* checkMacCodeSources(run)).messagesNeedAccess).toBe(false);
    expect(lastCodeSourcesCheck()?.readable).toBe(false);
    granted = true;
    expect((yield* checkMacCodeSources(run)).availability.messages).toBe("ready");
    expect(lastCodeSourcesCheck()).toMatchObject({ readable: true, messages: true, mail: false });
    const codes = yield* readCodesFresh(
      { sinceMs: 0, service: ["example"], sites: ["example.com"] },
      run,
    );
    expect(codes.flatMap(({ found }) => found.map(({ key }) => key))).toEqual(["messages:1"]);
    expect(codes.map(({ issue }) => issue)).toEqual(["unavailable", undefined]);
    expect(runs.map(([mode]) => mode)).toEqual(["readable", "readable", "codes"]);
    // Nothing reads where the reader can't run.
    expect(
      yield* readCodesFresh({ sinceMs: 0, service: [], sites: [] }, async () => undefined),
    ).toEqual([
      { source: "messages", found: [], issue: "unavailable" },
      { source: "mail", found: [], issue: "unavailable" },
    ]);
  }),
);

it.effect("keeps failure distinct from no matches and never exposes the thrown error", () =>
  Effect.gen(function* () {
    const look = { sinceMs: 0, service: [], sites: [] };
    const read = yield* readCodesFresh(look, async (args) =>
      runSignInCodesWorker(args, readers({ readMailCodes: () => [] })),
    );
    expect(read).toEqual([
      { source: "messages", found: [], issue: "unavailable" },
      { source: "mail", found: [] },
    ]);
    const rejected = yield* readCodesFresh(look, async () => {
      throw new Error("private");
    });
    expect(rejected.map(({ issue }) => issue)).toEqual(["unavailable", "unavailable"]);
    expect(JSON.stringify(rejected)).not.toContain("private");
  }),
);

it.effect("aborts a stuck worker and reports the timeout separately", () =>
  Effect.gen(function* () {
    let aborted = false;
    const read = yield* readCodesFresh(
      { sinceMs: 0, service: [], sites: [] },
      (_args, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve(undefined);
          });
        }),
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    expect((yield* Fiber.join(read)).map(({ issue }) => issue)).toEqual(["timeout", "timeout"]);
    expect(aborted).toBe(true);
  }),
);

it.effect("omits unconfigured Mail while still reporting the Messages result", () =>
  Effect.gen(function* () {
    const look = { sinceMs: 0, service: [], sites: [] };
    const read = yield* readCodesFresh(look, async (args) =>
      runSignInCodesWorker(
        args,
        readers({ readMessageCodes: () => [], readMailCodes: () => undefined }),
      ),
    );
    expect(read).toEqual([{ source: "messages", found: [] }]);
  }),
);

it.effect("requires a permission error, including when the other source works", () =>
  Effect.gen(function* () {
    for (const messages of ["missing", "denied", "unknown", "ready"] as const) {
      for (const mail of ["missing", "denied", "unknown", "ready"] as const) {
        const availability = { messages, mail };
        const result = yield* checkMacCodeSources(async () => availability);
        expect(result).toEqual({
          availability,
          messagesNeedAccess: messages === "denied" || mail === "denied",
        });
        expect(lastCodeSourcesCheck()).toMatchObject({
          availability,
          readable: messages === "ready" || mail === "ready",
        });
      }
    }
    expect(yield* checkMacCodeSources(async () => undefined)).toEqual({
      availability: { messages: "unknown", mail: "unknown" },
      messagesNeedAccess: false,
    });
  }),
);
