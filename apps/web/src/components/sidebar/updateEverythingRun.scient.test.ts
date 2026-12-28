import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { serverEnvironment } from "~/state/server";

import type { ServerUpdateOutcome, ServerUpdateTarget } from "../ServerUpdateAction";
import type { RestoredRetry, UpdateEverythingRun } from "./updateEverything.logic";
import {
  publishQualifiedUpdateRunServers,
  retryFailedUpdateRunServers,
  saveUpdateEverythingResult,
  setUpdateEverythingRun,
  startDesktopUpdateLaunchNotice,
} from "./updateEverythingRun";

const SAVED_RESULT_KEY = "t3code:update-everything-result:v1";
const now = 1_800_000_000_000;

function stubStorage(): Map<string, string> {
  vi.useFakeTimers({ now });
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
  return store;
}

/** Relaunches the app on the saved handoff and returns the run it restores. */
async function relaunch(): Promise<UpdateEverythingRun | null> {
  const stop = startDesktopUpdateLaunchNotice();
  let run: UpdateEverythingRun | null = null;
  setUpdateEverythingRun((current) => (run = current));
  // Lets every restored server time out, so nothing it follows outlives the test.
  await vi.advanceTimersByTimeAsync(32 * 60 * 1000);
  stop();
  setUpdateEverythingRun(() => null);
  return run;
}

describe("the server handoff saved across a relaunch", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the update mechanism the user confirmed for the restored row", async () => {
    const environmentId = EnvironmentId.make("confirmed-machine");
    const store = stubStorage();
    const server: ServerUpdateTarget = {
      environmentId,
      serverLabel: "Lab",
      selfUpdate: "boot-service",
      targetVersion: "9.9.9",
    };
    setUpdateEverythingRun(() => ({
      localVersion: "9.9.9",
      phase: "installing",
      restartAt: null,
      machines: [
        {
          environmentId,
          label: "Lab",
          updatesProviders: false,
          server,
          handedOffVersion: null,
          startedAt: now,
          result: null,
          failure: null,
          providerFailure: null,
        },
      ],
    }));
    saveUpdateEverythingResult({
      localVersion: "9.9.9",
      updatedServers: 0,
      updatedProviders: 0,
      failures: [],
      restarting: [],
    });
    setUpdateEverythingRun(() => null);
    expect(JSON.parse(store.get(SAVED_RESULT_KEY)!).handedOff).toEqual([
      expect.objectContaining({
        environmentId,
        targetVersion: "9.9.9",
        selfUpdate: "boot-service",
      }),
    ]);

    const run = await relaunch();
    expect(run?.machines).toEqual([
      expect.objectContaining({
        environmentId,
        server: null,
        handedOffVersion: "9.9.9",
        handedOffSelfUpdate: "boot-service",
      }),
    ]);
  });

  it("still restores a record saved before the mechanism was kept, without one", async () => {
    const environmentId = EnvironmentId.make("legacy-machine");
    const store = stubStorage();
    store.set(
      SAVED_RESULT_KEY,
      JSON.stringify({
        savedAt: now,
        localVersion: null,
        updatedServers: 0,
        updatedProviders: 0,
        failures: [],
        handedOff: [{ environmentId, label: "Legacy", targetVersion: "9.9.9", startedAt: now }],
      }),
    );

    const run = await relaunch();
    expect(run?.machines).toHaveLength(1);
    expect(run?.machines[0]).toMatchObject({ environmentId, handedOffVersion: "9.9.9" });
    expect(run?.machines[0]).not.toHaveProperty("handedOffSelfUpdate");
  });
});

describe("retryFailedUpdateRunServers after a relaunch", () => {
  it("retries a row restored after a relaunch with the target it is given", () => {
    const environmentId = EnvironmentId.make("restored");
    const currentId = EnvironmentId.make("restored-current");
    // Rendered as current, but the server went back to the old version before the click.
    const staleId = EnvironmentId.make("restored-stale");
    using _config = vi.spyOn(serverEnvironment, "configValueAtom").mockImplementation((id) =>
      Atom.make({
        environment: { serverVersion: id === currentId ? "9.9.9" : "9.9.8" },
      } as unknown as ServerConfig),
    );
    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [
        {
          environmentId,
          label: "restored",
          updatesProviders: false,
          server: null,
          handedOffVersion: "9.9.9",
          startedAt: 0,
          result: "failed",
          failure: "Not back after 32 minutes",
          providerFailure: null,
        },
        {
          environmentId: currentId,
          label: "restored-current",
          updatesProviders: false,
          server: null,
          handedOffVersion: "9.9.9",
          startedAt: 0,
          result: "failed",
          failure: "Not back after 32 minutes",
          providerFailure: null,
        },
        {
          environmentId: staleId,
          label: "restored-stale",
          updatesProviders: false,
          server: null,
          handedOffVersion: "9.9.9",
          startedAt: 0,
          result: "failed",
          failure: "Not back after 32 minutes",
          providerFailure: null,
        },
      ],
    }));
    const target: ServerUpdateTarget = {
      environmentId,
      serverLabel: "restored",
      selfUpdate: "boot-service",
      targetVersion: "9.9.9",
    };
    const update = vi.fn(
      (_target: ServerUpdateTarget) => new Promise<ServerUpdateOutcome>(() => {}),
    );

    publishQualifiedUpdateRunServers([target]);
    retryFailedUpdateRunServers(
      update,
      new Map<EnvironmentId, RestoredRetry>([
        [environmentId, target],
        [currentId, "current"],
        [staleId, "current"],
      ]),
    );
    publishQualifiedUpdateRunServers([]);

    let run: UpdateEverythingRun | null = null;
    setUpdateEverythingRun((current) => {
      run = current;
      return null;
    });
    expect(update.mock.calls.map(([called]) => called)).toEqual([target]);
    // Downloading again, not "restarting" from the old handoff, and retryable if it fails again.
    expect((run as UpdateEverythingRun | null)?.machines).toMatchObject([
      { result: null, server: target, handedOffVersion: null },
      { result: "done", failure: null },
      { result: "failed", failure: "Not back after 32 minutes" },
    ]);
  });
});
