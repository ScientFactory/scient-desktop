// SCIENT-OWNED: Quit asks first when it would stop this computer's running jobs.
import {
  AUTOMATIC_UPDATE_PATH,
  AutomaticUpdateReadiness,
} from "@t3tools/contracts/scientKeepAwake";
import { COMPUTE_ACTIVE_WORK_PATH, ComputeActiveWork } from "@t3tools/contracts/scient-compute";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Electron from "electron";

import { PRIMARY_INSTANCE_ID } from "../../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../../backend/DesktopLocalEnvironmentAuth.ts";
import { SET_RUNNING_WORK_CHANNEL } from "../../ipc/channels.ts";
import { makeIpcMethod } from "../../ipc/DesktopIpc.ts";

// The person is waiting on Quit; past this the count is unknown and Quit asks.
const READ_DEADLINE = Duration.seconds(2);

class RunningWorkStatusError extends Schema.TaggedError<RunningWorkStatusError>()(
  "RunningWorkStatusError",
  { status: Schema.Number },
) {}

/** The primary's count, with one fresh session when the cached one has expired. */
const readPrimary = Effect.fn("scient.quitGuard.readPrimary")(function* (
  httpBaseUrl: URL,
  path: string,
) {
  const auth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const http = yield* HttpClient.HttpClient;
  const request = (token: string) =>
    http.execute(
      HttpClientRequest.get(new URL(path, httpBaseUrl)).pipe(HttpClientRequest.bearerToken(token)),
    );
  const token = yield* auth.getBearerToken;
  let response = yield* request(token);
  if (response.status === 401) {
    yield* auth.forgetBearerToken(token);
    response = yield* request(yield* auth.getBearerToken);
  }
  if (response.status < 200 || response.status >= 300) {
    return yield* new RunningWorkStatusError({ status: response.status });
  }
  return response;
});

const readPrimaryCount = Effect.fn("scient.quitGuard.readPrimaryCount")(function* (url: URL) {
  return (yield* HttpClientResponse.schemaBodyJson(ComputeActiveWork)(
    yield* readPrimary(url, COMPUTE_ACTIVE_WORK_PATH),
  )).count;
});

/** A second backend has no desktop bearer token. Never infer idle from missing data. */
export const makeRestartCheck = Effect.gen(function* () {
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const context = yield* Effect.context<
    DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth | HttpClient.HttpClient
  >();
  return Effect.gen(function* () {
    const instances = yield* pool.list;
    const primary = instances.find((entry) => entry.id === PRIMARY_INSTANCE_ID);
    if (!primary || !(yield* primary.snapshot).ready) return false;
    for (const entry of instances) {
      if (entry === primary) continue;
      const status = yield* entry.snapshot;
      if (status.ready || status.desiredRunning) return false;
    }
    const config = yield* primary.currentConfig;
    if (Option.isNone(config)) return false;
    const response = yield* readPrimary(config.value.httpBaseUrl, AUTOMATIC_UPDATE_PATH);
    return (yield* HttpClientResponse.schemaBodyJson(AutomaticUpdateReadiness)(response)).safe;
  }).pipe(
    Effect.provide(context),
    Effect.timeout(READ_DEADLINE),
    Effect.catchCause(() => Effect.succeed(false)),
  );
});

/**
 * How many runs quitting would stop right now, across every backend Quit stops; `null` when
 * that can't be told in time. Only the primary has a desktop session to ask with, so another
 * live backend (a WSL one) counts as unknown.
 */
export const readRunningWork = Effect.gen(function* () {
  const instances = yield* (yield* DesktopBackendPool.DesktopBackendPool).list;
  const counts = yield* Effect.forEach(
    instances,
    Effect.fnUntraced(function* (instance) {
      // Nothing runs before a backend is ready, and a stopped backend's runs are already gone.
      if (!(yield* instance.snapshot).ready) return 0;
      if (instance.id !== PRIMARY_INSTANCE_ID) return null;
      const config = yield* instance.currentConfig;
      return Option.isNone(config) ? null : yield* readPrimaryCount(config.value.httpBaseUrl);
    }),
    { concurrency: "unbounded" },
  );
  return counts.some((count) => count === null)
    ? null
    : counts.reduce<number>((total, count) => total + (count ?? 0), 0);
}).pipe(
  Effect.timeout(READ_DEADLINE),
  Effect.catchCause(() => Effect.succeed(null)),
  Effect.withSpan("scient.quitGuard.readRunningWork"),
);

let readAtQuit: () => Promise<number | null> = () => Promise.resolve(0);

/** How many runs quitting would stop, as an open window last reported it. */
let reportedWork = 0;

export const setRunningWork = makeIpcMethod({
  channel: SET_RUNNING_WORK_CHANNEL,
  payload: Schema.Int,
  result: Schema.Void,
  handler: (count) =>
    Effect.sync(() => {
      reportedWork = count;
    }),
});

/** Called once the backend services exist; until then nothing can be running. */
export const installRunningWorkReader = Effect.gen(function* () {
  const runPromise = Effect.runPromiseWith(
    yield* Effect.context<
      | DesktopBackendPool.DesktopBackendPool
      | DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth
      | HttpClient.HttpClient
    >(),
  );
  readAtQuit = () => runPromise(readRunningWork);
});

function quitPrompt(count: number | null): { message: string; detail: string } | null {
  if (count === 0) return null;
  if (count === null) {
    return {
      message: "Stop any running jobs and quit?",
      detail: "Scient couldn't check whether runs are still going. Quitting stops them.",
    };
  }
  return count === 1
    ? {
        message: "Stop the running job and quit?",
        detail: "One run is still going. Quitting stops it.",
      }
    : {
        message: "Stop running jobs and quit?",
        detail: `${count} runs are still going or waiting. Quitting stops them.`,
      };
}

/**
 * Whether Quit asked and what the person chose; Quit goes on unless it is `cancelled`. With
 * background running in effect no window may be open to report the count, so it is `read` from
 * the backends; otherwise Quit uses the count the app `reported`, as upstream Scient does.
 */
export async function confirmQuitStopsRunningWork(
  source: "reported" | "read" | "update" | "unsaved",
  platform?: NodeJS.Platform,
): Promise<"none" | "confirmed" | "cancelled"> {
  const prompt =
    source === "unsaved"
      ? {
          message: "Quit without confirming all changes were saved?",
          detail:
            "A workspace did not confirm its save. Quitting now could lose changes and stop running jobs." +
            (platform === "darwin" ? " A prepared update may also install." : ""),
        }
      : source === "update"
        ? {
            message: "Stop any running work and quit?",
            detail:
              "Scient could not confirm it was safe to update. Quitting stops running work and may install a prepared update.",
          }
        : quitPrompt(source === "read" ? await readAtQuit() : reportedWork);
  if (prompt === null) return "none";
  const { response } = await Electron.dialog.showMessageBox({
    type: "warning",
    ...prompt,
    buttons: [source === "unsaved" ? "Quit anyway" : "Stop and quit", "Keep running"],
    defaultId: 1,
    cancelId: 1,
  });
  return response === 0 ? "confirmed" : "cancelled";
}
