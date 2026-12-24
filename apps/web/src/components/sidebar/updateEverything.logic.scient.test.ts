import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";

import { installDesktopUpdateNow } from "~/scient/desktopUpdate/updateReadyNotice";
import {
  collectServerUpdateTargets,
  resolveRestoredRetry,
  runUpdateEverything,
  supportedBulkServerTargets,
  type UpdateEverythingMachine,
  type UpdateRunMachine,
} from "./updateEverything.logic";

const lab = EnvironmentId.make("lab");

/** The lab server as this app sees it now: connected, behind, offering `selfUpdate`. */
function current(
  serverVersion: string,
  selfUpdate: "boot-service" | "respawn" | "desktop-managed",
): ReadonlyArray<UpdateEverythingMachine> {
  return [
    {
      environmentId: lab,
      label: "lab",
      serverConfig: {
        environment: {
          environmentId: lab,
          label: "lab",
          platform: { os: "linux", arch: "x64" },
          serverVersion,
          capabilities: {
            repositoryIdentity: true,
            serverSelfUpdate: selfUpdate,
            ...(selfUpdate === "desktop-managed"
              ? { desktopAppUpdate: true, desktopAppChannelSwitch: true }
              : {}),
          },
        },
        settings: { continueThreadsAfterServerUpdate: false },
      },
      connected: true,
      hostedByThisApp: false,
      canMaintain: true,
      updateState: { status: "idle" },
    },
  ];
}

/** A row restored from a saved handoff, with the mechanism the user confirmed, if it was saved. */
function restored(handedOffSelfUpdate?: "boot-service"): UpdateRunMachine {
  return {
    environmentId: lab,
    label: "lab",
    updatesProviders: false,
    server: null,
    handedOffVersion: "0.6.21",
    ...(handedOffSelfUpdate === undefined ? {} : { handedOffSelfUpdate }),
    startedAt: 0,
    result: "failed",
    failure: "Not back after 32 minutes",
    providerFailure: null,
  };
}

describe("resolveRestoredRetry keeps the confirmed update mechanism", () => {
  it("rebuilds the target while the server offers the confirmed mechanism", () => {
    expect(
      resolveRestoredRetry(restored("boot-service"), current("0.6.20", "boot-service")),
    ).toMatchObject({ environmentId: lab, selfUpdate: "boot-service", targetVersion: "0.6.21" });
  });

  it("offers no Retry when the same server and version now use another mechanism", () => {
    expect(resolveRestoredRetry(restored("boot-service"), current("0.6.20", "respawn"))).toBeNull();
    // Substituting the remote desktop app's own update for a confirmed service update.
    expect(
      resolveRestoredRetry(restored("boot-service"), current("0.6.20", "desktop-managed")),
    ).toBeNull();
  });

  it("offers no Retry for a row saved without its mechanism", () => {
    expect(resolveRestoredRetry(restored(), current("0.6.20", "boot-service"))).toBeNull();
  });

  it("still settles a server already on its target, whatever was saved", () => {
    expect(resolveRestoredRetry(restored(), current("0.6.21", "respawn"))).toBe("current");
  });
});

const downloadedState: DesktopUpdateState = {
  enabled: true,
  status: "downloaded",
  channel: "latest",
  currentVersion: "0.6.1",
  availableVersion: "0.6.2",
  downloadedVersion: "0.6.2",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("Scient bulk update authority", () => {
  it("requires owned exact artifact availability while retaining remote desktop feed authority", () => {
    const machines = (["boot-service", "desktop-managed", "respawn"] as const).map(
      (selfUpdate) => ({ ...current("0.6.1", selfUpdate)[0]! }),
    );
    const named = ["service", "desktop", "respawn"].map((label, index) => ({
      ...machines[index]!,
      environmentId: EnvironmentId.make(label),
      label,
    }));
    const { targets: candidates } = collectServerUpdateTargets(named, "0.6.2");
    expect(candidates.map((target) => target.serverLabel)).toEqual([
      "service",
      "desktop",
      "respawn",
    ]);
    expect(supportedBulkServerTargets(candidates).map((target) => target.serverLabel)).toEqual([
      "desktop",
    ]);
    expect(
      supportedBulkServerTargets(candidates, false).map((target) => target.serverLabel),
    ).toEqual(["desktop"]);
    expect(
      supportedBulkServerTargets(candidates, true).map((target) => target.serverLabel),
    ).toEqual(["service", "desktop"]);
  });
});

describe("Scient's one desktop installer", () => {
  it("composes bulk and explicit install actions through the one Scient installer", async () => {
    const calls: string[] = [];
    let finishInstall = () => {};
    let beganInstall = () => {};
    const installed = new Promise<void>((resolve) => {
      finishInstall = resolve;
    });
    const started = new Promise<void>((resolve) => {
      beganInstall = resolve;
    });
    const shell = {
      onUpdateState: () => () => {},
      installUpdate: async () => {
        calls.push("install");
        beganInstall();
        await installed;
        return { accepted: true, completed: true, state: downloadedState };
      },
    };
    const outcome = await runUpdateEverything({
      prepareLocal: async () => {
        calls.push("download");
        return downloadedState.downloadedVersion;
      },
      providerMachineIds: [EnvironmentId.make("remote")],
      updateProviders: async () => {
        calls.push("providers");
      },
      servers: [{ environmentId: EnvironmentId.make("remote") }],
      updateServer: async () => {
        calls.push("servers");
      },
    });
    expect(outcome.localVersion).toBe("0.6.2");
    const reported: string[] = [];
    const bulkInstall = installDesktopUpdateNow(shell, (title, description) => {
      reported.push(`${title}: ${description}`);
    });
    await started;
    const explicitRestart = installDesktopUpdateNow(shell);
    expect(explicitRestart).toBe(bulkInstall);
    finishInstall();
    expect(await Promise.all([bulkInstall, explicitRestart])).toEqual([true, true]);
    expect(calls).toEqual(["providers", "download", "servers", "install"]);
    expect(reported).toEqual([]);
  });

  it("reports a failed install to the pass and resolves false", async () => {
    const reported: string[] = [];
    const relaunching = await installDesktopUpdateNow(
      {
        onUpdateState: () => () => {},
        installUpdate: async () => ({
          accepted: true,
          completed: false,
          state: { ...downloadedState, status: "error", message: "Signature mismatch" },
        }),
      },
      (title, description) => {
        reported.push(`${title}: ${description}`);
      },
    );
    expect(relaunching).toBe(false);
    expect(reported).toEqual(["Could not install update: Signature mismatch"]);
  });
});
