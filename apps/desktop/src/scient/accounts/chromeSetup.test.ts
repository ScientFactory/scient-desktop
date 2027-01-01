// oxlint-disable effecttsgo/node-builtin-import -- Only synthetic release and extension files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  existingChromeExtension,
  prepareChromeExtension,
  revealChromeExtension,
} from "./chromeSetup.ts";

const run = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: run }));

async function fixture(version = "0.2.7", platform: "darwin" | "win32" = "darwin") {
  run.mockReset();
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "Scient chrome "));
  onTestFinished(() => NodeFSP.rm(dir, { recursive: true, force: true }));
  const baseDir = await NodeFSP.realpath(dir);
  const locations = {
    baseDir,
    stateDir: baseDir,
    homeDirectory: baseDir,
    platform,
    processArch: "arm64",
  } as const;
  const runtime = NodePath.join(baseDir, "provider-runtimes", "scient-agent");
  const executableRelativePath = NodePath.join(
    "versions",
    version,
    platform + "-arm64",
    platform === "win32" ? "scient-agent.exe" : "scient-agent",
  );
  const binary = NodePath.join(runtime, executableRelativePath);
  const root = NodePath.join(baseDir, "scient-agent", "instances", "scient");
  const folder = NodePath.join(root, "browser-relay", "extension");
  const payload = "fixture";
  const receipt = {
    schemaVersion: 3,
    selection: "managed",
    activationId: "synthetic",
    activeVersion: version,
    targetKey: platform + "-arm64",
    executableRelativePath,
    activeArtifact: {
      provider: "scient",
      target: { platform, arch: "arm64" },
      artifactName:
        platform === "win32" ? "scient-agent-windows-arm64.exe" : "scient-agent-darwin-arm64",
      version,
      size: payload.length,
      checksum: {
        algorithm: "sha256",
        digest: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
      },
    },
  };
  const activate = async () => {
    await NodeFSP.mkdir(NodePath.dirname(binary), { recursive: true });
    await NodeFSP.writeFile(binary, payload);
    await NodeFSP.writeFile(NodePath.join(runtime, "state.json"), JSON.stringify(receipt));
  };
  const prepare = () =>
    prepareChromeExtension(
      locations,
      { SCIENT_AGENT_ROOT: "elsewhere", SCIENT_AGENT_PROFILE: "unused", NODE_OPTIONS: "unused" },
      new AbortController().signal,
    );
  return { locations, activate, binary, folder, root, prepare, receipt };
}

it("uses only the active managed binary, never an older release or a redirected or modified file", async () => {
  const previous = await fixture("0.2.6");
  await previous.activate();
  expect(await previous.prepare()).toEqual({ status: "outdated" });
  const f = await fixture();
  expect(await f.prepare()).toEqual({ status: "missing" });
  f.receipt.executableRelativePath = "../scient-agent";
  await f.activate();
  expect(await f.prepare()).toEqual({ status: "invalid" });
  const corrupted = await fixture();
  await corrupted.activate();
  await NodeFSP.writeFile(corrupted.binary, "changed");
  expect(await corrupted.prepare()).toEqual({ status: "invalid" });
  expect(run).not.toHaveBeenCalled();
});

it("refuses to stage or reveal through an extension symlink", async () => {
  const f = await fixture();
  await f.activate();
  await NodeFSP.mkdir(f.folder, { recursive: true });
  await NodeFSP.symlink(f.root, NodePath.join(f.folder, "scient"), "junction");
  expect(await f.prepare()).toEqual({ status: "failed" });
  expect(await existingChromeExtension(f.locations, {})).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("requires manual installation support, keeps setup errors private and reveals only the verified folder", async () => {
  const f = await fixture();
  await f.activate();
  const help = (
    _file: string,
    _args: string[],
    _opts: unknown,
    done: (error: Error | null, result?: object) => void,
  ) => done(null, { stdout: "--dir --no-chrome" });
  run.mockImplementationOnce((_file, _args, _opts, done) => done(null, { stdout: "--dir" }));
  expect(await f.prepare()).toEqual({ status: "outdated" });
  expect(run).toHaveBeenCalledOnce();
  run
    .mockImplementationOnce(help)
    .mockImplementationOnce((_file, _args, _opts, done) => done(new Error("private details")));
  expect(await f.prepare()).toEqual({ status: "failed" });
  const reveal = vi.fn();
  expect(await revealChromeExtension(f.locations, reveal, {})).toBe(false);
  expect(reveal).not.toHaveBeenCalled();
  run
    .mockImplementationOnce(help)
    .mockImplementationOnce((_file, _args, _opts, done) => done(null, { stdout: "/untrusted" }));
  await NodeFSP.mkdir(NodePath.join(f.folder, "scient"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(f.folder, "manifest.json"),
    JSON.stringify({ options_page: "scient/desktop.html" }),
  );
  await NodeFSP.writeFile(NodePath.join(f.folder, "scient", "desktop.html"), "Consent");
  await NodeFSP.writeFile(NodePath.join(f.folder, "background.js"), "");
  expect(await f.prepare()).toEqual({ status: "ready", folder: f.folder });
  expect(run).toHaveBeenLastCalledWith(
    f.binary,
    ["browser-relay", "install", "--no-chrome", "--dir", f.folder],
    expect.objectContaining({ cwd: f.root, env: { SCIENT_AGENT_ROOT: f.root } }),
    expect.any(Function),
  );
  expect(await revealChromeExtension(f.locations, reveal, {})).toBe(true);
  expect(reveal).toHaveBeenCalledExactlyOnceWith(f.folder);
});

it.each(["default", "configured root", "config directory"])(
  "reuses a standalone installation when Chrome is offline (%s)",
  async (kind) => {
    const f = await fixture();
    await f.activate();
    run.mockImplementationOnce((_file, _args, _opts, done) =>
      done(new Error("should reuse standalone")),
    );
    const root = NodePath.join(
      f.locations.homeDirectory,
      kind === "default" ? ".scient-agent" : "custom",
    );
    const env: NodeJS.ProcessEnv =
      kind === "configured root"
        ? { SCIENT_AGENT_ROOT: root }
        : kind === "config directory"
          ? { SCIENT_AGENT_CONFIG_DIR: "custom" }
          : {};
    const folder = NodePath.join(root, "browser-relay", "extension");
    await NodeFSP.mkdir(NodePath.join(folder, "scient"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(folder, "manifest.json"),
      JSON.stringify({ options_page: "scient/desktop.html" }),
    );
    await NodeFSP.writeFile(NodePath.join(folder, "background.js"), "");
    await NodeFSP.writeFile(NodePath.join(folder, "scient", "desktop.html"), "Consent");
    expect(await prepareChromeExtension(f.locations, env, new AbortController().signal)).toEqual({
      status: "ready",
      folder,
    });
    expect(run).not.toHaveBeenCalled();
    expect(await existingChromeExtension(f.locations, env)).toBe(folder);
    const reveal = vi.fn();
    expect(await revealChromeExtension(f.locations, reveal, env)).toBe(true);
    expect(reveal).toHaveBeenCalledExactlyOnceWith(folder);
  },
);

it("gives the Windows installer only the system search path for reg.exe", async () => {
  const f = await fixture("0.2.7", "win32");
  await f.activate();
  run
    .mockImplementationOnce((_file, _args, _opts, done) =>
      done(null, { stdout: "--dir --no-chrome" }),
    )
    .mockImplementationOnce((_file, _args, _opts, done) => done(new Error("synthetic stop")));
  const SystemRoot = "C:\\Windows";
  await prepareChromeExtension(
    f.locations,
    { SystemRoot, Path: "untrusted", PATHEXT: ".CMD", NODE_OPTIONS: "unused" },
    new AbortController().signal,
  );
  expect(run).toHaveBeenLastCalledWith(
    f.binary,
    ["browser-relay", "install", "--no-chrome", "--dir", f.folder],
    expect.objectContaining({
      env: {
        SCIENT_AGENT_ROOT: f.root,
        SystemRoot,
        PATH: SystemRoot + "\\System32",
        PATHEXT: ".EXE",
      },
    }),
    expect.any(Function),
  );
});
