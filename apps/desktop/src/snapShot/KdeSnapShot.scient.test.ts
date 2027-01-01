// oxlint-disable effecttsgo/node-builtin-import -- Isolated helper installation fixtures, never the user's data directory.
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
import { KdeCaptureSetup, kdeCapturePaths } from "./KdeSnapShot.ts";

let directory: string;
let paths: { bundle: string; dataHome: string };
let setup: KdeCaptureSetup;
let denial = false;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const window = {
  title: "Document",
  appName: "Kate",
  appIdentifier: "org.kde.kate",
  processId: 123,
  bounds: { x: 20, y: 10, width: 800, height: 600 },
  clientBounds: { x: 20, y: 39, width: 800, height: 571 },
};

beforeEach(async () => {
  directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-kde-test-"));
  paths = {
    bundle: NodePath.join(directory, "bundled-helper"),
    dataHome: NodePath.join(directory, "user data"),
  };
  await NodeFSP.writeFile(paths.bundle, "bundled executable");
  setup = new KdeCaptureSetup(paths);
  denial = false;
  startEffects.mockReset();
  startEffects.mockResolvedValue(undefined);
  execute.mockReset();
  execute.mockImplementation(
    (
      executable: string,
      args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (args[0] === "capture") {
        void NodeFSP.writeFile(NodePath.join(args[1]!, "capture.png"), png).then(() =>
          callback(null, JSON.stringify({ window }), ""),
        );
      } else if (args[0] === "check" && denial)
        callback(new Error("Denied"), "", "org.kde.KWin.ScreenShot2.Error.NoAuthorized");
      else
        callback(
          null,
          executable === "kbuildsycoca6" ? "" : '{"ready":true,"feedbackAvailable":true}',
          "",
        );
    },
  );
});
afterEach(async () => {
  await NodeFSP.rm(directory, { recursive: true, force: true });
});

it("installs under the Scient name and replaces a helper installed under T3's name", async () => {
  const { executable, desktop } = kdeCapturePaths(paths);
  expect(NodePath.basename(executable)).toBe("scient-kde-snap-shot");
  const legacy = NodePath.join(NodePath.dirname(executable), "t3-kde-snap-shot");
  const legacyEntry = [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Scient SnapShots",
    "NoDisplay=true",
    `Exec="${legacy}" check`,
    "X-KDE-DBUS-Restricted-Interfaces=org.kde.KWin.ScreenShot2",
    "X-Scient-Capture-Helper=true",
    "",
  ].join("\n");
  await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
  await NodeFSP.mkdir(NodePath.dirname(desktop), { recursive: true });
  await NodeFSP.writeFile(legacy, "bundled executable", { mode: 0o755 });
  await NodeFSP.writeFile(desktop, legacyEntry);
  expect((await setup.state()).status).toBe("update-required");
  await setup.perform("install-kde-helper");
  expect(await NodeFSP.readdir(NodePath.dirname(executable))).toEqual([
    NodePath.basename(executable),
  ]);
  expect(await NodeFSP.readFile(desktop, "utf8")).toBe(legacyEntry.replace(legacy, executable));
  expect((await setup.state()).status).toBe("ready");
  await NodeFSP.writeFile(legacy, "bundled executable");
  await setup.perform("remove-kde-helper");
  expect(await NodeFSP.readdir(NodePath.dirname(executable))).toEqual([]);
});
