import { describe, expect, it } from "vite-plus/test";

import { type ComputeRuntimeVerification } from "@scientfactory/compute";

import { PYTHON_LANGUAGE_ID } from "./PythonRuntimeAdapter.ts";
import { PYTHON_DATA_AND_FIGURES_TOOLKIT, assessPythonToolkit } from "./PythonToolkitCatalog.ts";

const verification = (
  input: Partial<ComputeRuntimeVerification> = {},
): ComputeRuntimeVerification => ({
  profile: {
    languageId: PYTHON_LANGUAGE_ID,
    source: "project",
    executable: "/project/.venv/bin/python",
    languageVersion: "3.12.4",
    architecture: "arm64",
    displayName: "Python 3.12.4 (project)",
  },
  readiness: "ready",
  missingRequirements: [],
  message: null,
  packages: [
    { name: "ipykernel", version: "6.29.5" },
    { name: "jupyter_client", version: "8.6.3" },
    { name: "matplotlib", version: "3.9.1" },
    { name: "nbformat", version: "5.10.4" },
    { name: "numpy", version: "2.0.1" },
    { name: "pandas", version: "2.2.2" },
    { name: "plotly", version: "6.3.0" },
    { name: "scipy", version: "1.14.0" },
    { name: "scikit-learn", version: "1.9.1" },
    { name: "seaborn", version: "0.13.2" },
    { name: "statsmodels", version: "0.15.0" },
    { name: "sympy", version: "1.14.0" },
    { name: "openpyxl", version: "3.1.5" },
    { name: "pyyaml", version: "6.0.3" },
    { name: "pillow", version: "12.3.0" },
    { name: "requests", version: "2.34.2" },
    { name: "pypdf", version: "6.19.0" },
    { name: "tabulate", version: "0.10.0" },
    { name: "jinja2", version: "3.1.6" },
    { name: "defusedxml", version: "0.7.1" },
  ],
  ...input,
});

describe("Python Toolkit catalog", () => {
  it("reports missing scientific packages without confusing them with bridge readiness", () => {
    const result = assessPythonToolkit(
      PYTHON_DATA_AND_FIGURES_TOOLKIT,
      verification({
        packages: verification().packages.map((candidate) =>
          candidate.name === "scipy" ? { ...candidate, version: null } : candidate,
        ),
      }),
    );

    expect(result.readiness).toBe("missing-requirement");
    expect(result.missingRequirements).toEqual(["SciPy"]);
  });

  it("does not call a Toolkit ready when the runtime itself cannot start compute", () => {
    const result = assessPythonToolkit(
      PYTHON_DATA_AND_FIGURES_TOOLKIT,
      verification({
        readiness: "missing-requirement",
        missingRequirements: ["ipykernel"],
        message: "Create or select a ready Python environment.",
      }),
    );

    expect(result.readiness).toBe("runtime-unavailable");
    expect(result.missingRequirements).toEqual(["ipykernel"]);
  });
});
