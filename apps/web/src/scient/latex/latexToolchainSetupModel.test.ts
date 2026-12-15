import type { ScientLatexManagedInstallState } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  latexSetupCardModel as setupCardModel,
  type LatexSetupCardInput,
} from "./latexToolchainSetupModel";

const latexSetupCardModel = (input: LatexSetupCardInput) => setupCardModel(input, mSource);

function install(
  overrides: Partial<ScientLatexManagedInstallState> = {},
): ScientLatexManagedInstallState {
  return {
    state: "idle",
    version: "2026.08",
    bytesReceived: null,
    totalBytes: null,
    failureReason: null,
    updatedAtEpochMs: 1,
    ...overrides,
  };
}

/** The card is only on screen while the probe reports no engine. */
function card(overrides: Partial<LatexSetupCardInput> = {}): LatexSetupCardInput {
  return {
    canInstallManaged: true,
    install: null,
    requesting: false,
    toolchainMissing: true,
    ...overrides,
  };
}

describe("latexSetupCardModel", () => {
  it("does not offer TinyTeX as an installation for explicitly requested Tectonic", () => {
    const model = latexSetupCardModel(card({ requiredCompiler: "tectonic" }));
    expect(model.kind).toBe("instructions");
    expect(model.actionLabel).toBeNull();
    expect(model.body).toContain("Install Tectonic");
  });
  it("offers the managed install when the environment can place one", () => {
    const model = latexSetupCardModel(card());

    expect(model.kind).toBe("offer");
    expect(model.progressPercent).toBeNull();
    expect(model.busy).toBe(false);
  });

  it("shows the download's own progress and the phases after it", () => {
    const downloading = latexSetupCardModel(
      card({
        install: install({
          state: "downloading",
          bytesReceived: 35 * 1024 * 1024,
          totalBytes: 70 * 1024 * 1024,
        }),
      }),
    );
    expect(downloading.kind).toBe("installing");
    expect(downloading.body).toBe("Downloading TinyTeX: 35 MB of 70 MB.");
    expect(downloading.progressPercent).toBe(43);
    expect(downloading.actionLabel).toBeNull();

    // Each later phase moves the bar, so it never parks while the label changes.
    const verifying = latexSetupCardModel(card({ install: install({ state: "verifying" }) }));
    const unpacking = latexSetupCardModel(card({ install: install({ state: "unpacking" }) }));
    const packages = latexSetupCardModel(
      card({ install: install({ state: "installing-packages" }) }),
    );
    expect(verifying.progressPercent).toBeGreaterThan(downloading.progressPercent ?? 0);
    expect(unpacking.progressPercent).toBeGreaterThan(verifying.progressPercent ?? 0);
    expect(packages.progressPercent).toBeGreaterThan(unpacking.progressPercent ?? 0);
    expect(verifying.body).toBe("Checking the download…");
    expect(unpacking.body).toBe("Unpacking the distribution…");
    expect(packages.kind).toBe("installing");
    expect(packages.body).toBe("Installing common LaTeX packages…");
  });

  it("carries a finished install's package note without calling it a failure", () => {
    const warning =
      "Common packages could not be preinstalled; missing ones will install on first use.";
    const model = latexSetupCardModel(
      card({
        install: install({ state: "ready", packagesWarning: warning }),
        toolchainMissing: false,
      }),
    );

    // The engine works; the note is a note, and the card still reads as done.
    expect(model.kind).toBe("installing");
    expect(model.progressPercent).toBe(100);
    expect(model.warning).toBe(warning);
    expect(latexSetupCardModel(card({ install: install({ state: "ready" }) })).warning).toBeNull();
  });

  it("offers another install when a finished one left nothing that runs", () => {
    const model = latexSetupCardModel(card({ install: install({ state: "ready" }) }));

    // The server drops the probe cache before reporting `ready`, so a probe
    // that still finds nothing will keep finding nothing: a card that spun
    // here would spin for the life of the window with nothing to press.
    expect(model.busy).toBe(false);
    expect(model.progressPercent).toBeNull();
    expect(model.actionLabel).toBe("Install again");
  });

  it("names a latexmk that exists but did not run beside the offer and the instructions", () => {
    const unusableToolchain = {
      executable: "C:\\Users\\me\\MiKTeX\\miktex\\bin\\x64\\latexmk.exe",
      reason:
        "MiKTeX could not find the script engine 'perl' which is required to execute 'latexmk'.",
    };
    const expected = `Scient found ${unusableToolchain.executable}, but it did not run: ${unusableToolchain.reason}`;

    expect(latexSetupCardModel(card({ unusableToolchain })).detail).toBe(expected);
    expect(latexSetupCardModel(card({ unusableToolchain, canInstallManaged: false })).detail).toBe(
      expected,
    );
    // Not while installing, and not once something runs.
    expect(
      latexSetupCardModel(card({ unusableToolchain, install: install({ state: "downloading" }) }))
        .detail,
    ).toBeNull();
    expect(
      latexSetupCardModel(card({ unusableToolchain, toolchainMissing: false })).detail,
    ).toBeNull();
    expect(
      latexSetupCardModel(card({ unusableToolchain, install: install({ state: "ready" }) })).detail,
    ).toBeNull();
    expect(latexSetupCardModel(card()).detail).toBeNull();
  });
});
