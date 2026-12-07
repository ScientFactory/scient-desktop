import { describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { manualServerUpdateCommand, resolveVersionMismatch } from "./versionSkew";

const RELEASE_COMMAND =
  "npx --yes --allow-scripts=node-pty@1.1.0,msgpackr-extract@3.0.4 --package=https://github.com/ScientFactory/scient-desktop/releases/download/v0.0.45/scient-server-0.0.45.tgz scient";

describe("Scient server recovery commands", () => {
  it("keeps global, runner and unknown installs on the immutable Scient release", () => {
    expect(manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/node" })).toBe(
      RELEASE_COMMAND,
    );
    expect(
      manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/maria's node" }),
    ).toBe(RELEASE_COMMAND);
    expect(manualServerUpdateCommand("0.0.45")).toBe(RELEASE_COMMAND);
    expect(manualServerUpdateCommand("0.0.45", { kind: "npx" })).toBe(RELEASE_COMMAND);
    expect(manualServerUpdateCommand("0.0.45", { kind: "pnpm-dlx" })).toBe(RELEASE_COMMAND);
    expect(manualServerUpdateCommand("0.0.45", { kind: "bunx" })).toBe(RELEASE_COMMAND);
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
  });
});
