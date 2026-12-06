import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { manualServerUpdateCommand, resolveVersionMismatch } from "./versionSkew";

const MISMATCH_HINT =
  // SCIENT-FORK:START
  "Version mismatch. Try syncing the client and server to the same Scient version.";
// SCIENT-FORK:END

describe("versionSkew", () => {
  // SCIENT-FORK:START
  it("keeps global-install recovery on the immutable Scient release without using its npm prefix", () => {
    const command =
      "npx --yes --allow-scripts=node-pty@1.1.0,msgpackr-extract@3.0.4 --package=https://github.com/ScientFactory/scient-desktop/releases/download/v0.0.45/scient-server-0.0.45.tgz scient";
    expect(manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/node" })).toBe(
      command,
    );
    expect(
      manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/maria's node" }),
    ).toBe(command);
    expect(command).not.toContain("npm install");
  });
  it("keeps runner and unknown recovery on the immutable Scient release", () => {
    const command =
      "npx --yes --allow-scripts=node-pty@1.1.0,msgpackr-extract@3.0.4 --package=https://github.com/ScientFactory/scient-desktop/releases/download/v0.0.45/scient-server-0.0.45.tgz scient";
    expect(manualServerUpdateCommand("0.0.45")).toBe(command);
    expect(manualServerUpdateCommand("0.0.45", { kind: "npx" })).toBe(command);
    expect(manualServerUpdateCommand("0.0.45", { kind: "pnpm-dlx" })).toBe(command);
    expect(manualServerUpdateCommand("0.0.45", { kind: "bunx" })).toBe(command);
  });
  // SCIENT-FORK:END

  it("updates only the proven install and safely quotes its paths", () => {
    // SCIENT-FORK: npm-global installs take the Scient release command, covered above.
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "t3",
        baseDir: "/home/u/.t3",
      }),
    ).toBe("'t3' update --base-dir '/home/u/.t3' 0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "/opt/maria's bin/t3",
        baseDir: "/data/t3 home",
      }),
    ).toBe("'/opt/maria'\\''s bin/t3' update --base-dir '/data/t3 home' 0.0.45");
  });

  beforeEach(() => {
    branding.APP_VERSION = "0.0.34";
  });

  it("returns a mismatch when the server is behind the client", () => {
    expect(resolveVersionMismatch("0.0.33")).toEqual({
      clientVersion: "0.0.34",
      serverVersion: "0.0.33",
      hint: MISMATCH_HINT,
    });
  });

  it("does not warn when the server is ahead of the client", () => {
    expect(resolveVersionMismatch("0.0.35")).toBeNull();
    expect(resolveVersionMismatch("9.9.9")).toBeNull();
    // SCIENT-FORK:START
  });

  it("compares Beta builds fully and resolves Beta server packages in the isolated feed", () => {
    branding.APP_VERSION = "0.6.23-beta.20261010.2";
    expect(resolveVersionMismatch("0.6.23-beta.20261010.1")?.serverVersion).toBe(
      "0.6.23-beta.20261010.1",
    );
    expect(resolveVersionMismatch("0.6.23-beta.20261010.2")).toBeNull();
    expect(resolveVersionMismatch("0.6.23")).toBeNull();
    expect(manualServerUpdateCommand("0.6.23-beta.20261010.2")).toContain(
      "/scient-desktop-beta/releases/download/v0.6.23-beta.20261010.2/",
    );
    // SCIENT-FORK:END
  });

  it.each(["0.0.34-nightly.20260823.1124"])(
    "warns when nightly server %s is behind a nightly client on the same release",
    (serverVersion) => {
      branding.APP_VERSION = "0.0.34-nightly.20260824.1125";

      expect(resolveVersionMismatch(serverVersion)).toEqual({
        clientVersion: "0.0.34-nightly.20260824.1125",
        serverVersion,
        hint: MISMATCH_HINT,
      });
    },
  );
});
