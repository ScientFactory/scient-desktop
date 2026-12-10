import { SourceControlDiscoveryResult } from "@t3tools/contracts";
import { buildAddProjectRemoteSourceReadiness } from "./projects.ts";
import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";

import { sortAddProjectProviderSources } from "./projects.ts";

describe("add project shared logic", () => {
  it("disables every remote clone source when Git is unavailable", () => {
    const discovery: SourceControlDiscoveryResult = {
      versionControlSystems: [
        {
          kind: "git",
          label: "Git",
          executable: "git",
          implemented: true,
          status: "missing",
          version: Option.none(),
          installHint: "Install Git",
          detail: Option.none(),
        },
      ],
      sourceControlProviders: [],
    };

    const readiness = buildAddProjectRemoteSourceReadiness(discovery);
    const everyHostOffered = {
      github: true,
      gitlab: true,
      bitbucket: true,
      "azure-devops": true,
      forgejo: true,
    };
    for (const source of [
      "url",
      ...sortAddProjectProviderSources(readiness, everyHostOffered),
    ] as const) {
      expect(readiness(source)).toEqual({
        ready: false,
        hint: "Git is unavailable in this environment.",
      });
    }
  });
});
