// oxlint-disable effecttsgo/node-builtin-import -- Isolated installation/config fixtures; no user's desktop state.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
const execute = vi.hoisted(() => vi.fn());
const startEffects = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execute }));
vi.mock("./NativeCaptureFeedback.ts", () => ({ startNativeCaptureFeedback: startEffects }));
vi.mock("electron", () => ({
  nativeImage: {
    createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 2, height: 1 }) }),
  },
}));
import { HyprlandCaptureSetup, hyprlandCaptureExecutable } from "./HyprlandSnapShot.ts";

let directory: string;
let paths: { bundle: string; dataHome: string };
let setup: HyprlandCaptureSetup;
let denial: boolean;
let metadata: typeof window | null;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const window = {
  title: "Notes",
  appName: "editor",
  appIdentifier: "editor",
  processId: 123,
  bounds: { x: -1920, y: 20, width: 800, height: 600 },
  clientBounds: { x: -1920, y: 20, width: 800, height: 600 },
};
beforeEach(async () => {
  directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-hypr-test-"));
  paths = {
    bundle: NodePath.join(directory, "bundle"),
    dataHome: NodePath.join(directory, "user data"),
  };
  await NodeFSP.writeFile(paths.bundle, "bundled executable");
  setup = new HyprlandCaptureSetup(paths);
  denial = false;
  metadata = window;
  startEffects.mockReset().mockResolvedValue(undefined);
  execute
    .mockReset()
    .mockImplementation(
      (
        _file: string,
        args: string[],
        _options: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) => {
        if (args[0] === "capture") {
          if (denial) callback(new Error("Denied"), "", "Check screen-sharing permission.");
          else
            void NodeFSP.writeFile(NodePath.join(args[1]!, "capture.png"), png).then(() =>
              callback(null, JSON.stringify({ window: metadata }), ""),
            );
        } else callback(null, '{"feedbackAvailable":true}', "");
      },
    );
});
afterEach(async () => {
  await NodeFSP.rm(directory, { recursive: true, force: true });
});
it("installs under the Scient name and replaces a helper installed under T3's name", async () => {
  const executable = hyprlandCaptureExecutable(paths);
  expect(NodePath.basename(executable)).toBe("scient-hyprland-snap-shot");
  const legacy = NodePath.join(NodePath.dirname(executable), "t3-hyprland-snap-shot");
  await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
  await NodeFSP.writeFile(legacy, "bundled executable", { mode: 0o755 });
  expect((await setup.state()).status).toBe("update-required");
  await setup.perform("install-hyprland-helper");
  expect(await NodeFSP.readdir(NodePath.dirname(executable))).toEqual([
    NodePath.basename(executable),
  ]);
  expect((await setup.state()).status).toBe("ready");
  await NodeFSP.writeFile(legacy, "bundled executable");
  await setup.perform("remove-hyprland-helper");
  expect(await NodeFSP.readdir(NodePath.dirname(executable))).toEqual([]);
});
