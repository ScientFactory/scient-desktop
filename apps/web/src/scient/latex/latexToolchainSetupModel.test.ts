import type { ScientLatexManagedInstallState } from "@t3tools/contracts/scientLatex";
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
