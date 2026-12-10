import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { resolveRemoteT3CliPackageSpec } from "./command.ts";

describe("ssh command", () => {
  it.effect("pins the remote server to this desktop's own Scient release", () =>
    Effect.sync(() => {
      assert.equal(
        resolveRemoteT3CliPackageSpec({ appVersion: "0.0.17" }),
        "https://github.com/ScientFactory/scient-desktop/releases/download/v0.0.17/scient-server-0.0.17.tgz",
      );
      assert.equal(
        resolveRemoteT3CliPackageSpec({ appVersion: "0.0.17-nightly.20260415.44" }),
        "https://github.com/ScientFactory/scient-desktop/releases/download/v0.0.17-nightly.20260415.44/scient-server-0.0.17-nightly.20260415.44.tgz",
      );
    }),
  );

  it.effect("offers no remote package for development or unpublished builds", () =>
    Effect.sync(() => {
      assert.isUndefined(
        resolveRemoteT3CliPackageSpec({ appVersion: "0.0.17", isDevelopment: true }),
      );
      assert.isUndefined(resolveRemoteT3CliPackageSpec({ appVersion: "local build" }));
    }),
  );
});
