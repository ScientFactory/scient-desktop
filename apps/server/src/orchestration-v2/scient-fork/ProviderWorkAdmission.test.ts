import { expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";

import { classifyProviderWorkAdmission } from "./ProviderWorkAdmission.ts";

type Input = Parameters<typeof classifyProviderWorkAdmission>[0];

const admission = {
  command: {
    type: "provider-work.admit",
    threadId: "thread",
    providerThreadId: "native",
    providerInstanceId: "pi",
    providerSessionId: "session",
    driver: "pi",
    modelSelection: { instanceId: "pi", model: "model" },
    runtimePolicy: { cwd: "/project" },
  },
  projection: {
    thread: {
      archivedAt: null,
      deletedAt: null,
      activeProviderThreadId: "native",
      providerInstanceId: "pi",
    },
    providerThreads: [
      {
        id: "native",
        appThreadId: "thread",
        providerSessionId: "session",
        providerInstanceId: "pi",
        driver: "pi",
      },
    ],
    providerSessions: [{ id: "session", status: "ready" }],
    runs: [{ status: "completed" }, { status: "failed" }],
  },
  session: { driver: "pi", instanceId: "pi", providerSession: { cwd: "/project" } },
};

/** The admission above, with the value at `path` replaced. */
const classify = (path: string, value?: unknown) =>
  Effect.map(Path.Path, (service) => {
    const changed = structuredClone(admission) as Record<string, any>;
    const keys = path.split(".");
    const last = keys.pop()!;
    if (path !== "") keys.reduce((at, key) => at[key], changed)[last] = value;
    return classifyProviderWorkAdmission({
      command: changed.command,
      projection: changed.projection,
      session: Option.fromNullishOr(changed.session),
      path: service,
    } as Input).type;
  }).pipe(Effect.provide(Path.layer));

const at = DateTime.makeUnsafe(0);

it.effect("admits provider work of the thread's own idle native session", () =>
  Effect.gen(function* () {
    expect(yield* classify("")).toBe("admitted");
    for (const status of ["running", "waiting"])
      expect(yield* classify("projection.providerSessions.0.status", status)).toBe("admitted");
  }),
);

it.effect.each(["queued", "starting", "running", "waiting"])(
  "keeps provider work for later while a run is %s",
  (status) =>
    Effect.map(classify("projection.runs.0.status", status), (type) =>
      expect(type).toBe("deferred"),
    ),
);

it.effect.each([
  ["command.runtimePolicy.cwd", null],
  ["command.runtimePolicy.cwd", "project"],
  ["command.runtimePolicy.cwd", "/elsewhere"],
  ["command.modelSelection.instanceId", "other"],
  ["projection.thread.archivedAt", at],
  ["projection.thread.deletedAt", at],
  ["projection.thread.handoff", { state: "departing" }],
  ["projection.thread.handoff", { state: "departed" }],
  ["projection.thread.activeProviderThreadId", "other"],
  ["projection.thread.providerInstanceId", "other"],
  ["projection.providerThreads", []],
  ["projection.providerThreads.0.appThreadId", "other"],
  ["projection.providerThreads.0.providerSessionId", "other"],
  ["projection.providerThreads.0.providerInstanceId", "other"],
  ["projection.providerThreads.0.driver", "codex"],
  ["projection.providerSessions", []],
  ["projection.providerSessions.0.status", "stopped"],
  ["projection.providerSessions.0.status", "error"],
  ["session", null],
  ["session.driver", "codex"],
  ["session.instanceId", "other"],
] as const)("refuses provider work when %s is %j", ([path, value]) =>
  Effect.gen(function* () {
    expect(yield* classify(path, value)).toBe("refused");
  }),
);
