// oxlint-disable effecttsgo/node-builtin-import -- Synthetic installer files and a fake Electron transport.
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeZlib from "node:zlib";
import { DownloadedUpdateHelper } from "electron-updater/out/DownloadedUpdateHelper.js";
import { NsisUpdater } from "electron-updater/out/NsisUpdater.js";
import { Provider } from "electron-updater/out/providers/Provider.js";
import { afterEach, expect, it, vi } from "vite-plus/test";

// Each character stands for one equal-sized block. Moving b and c between A and B
// makes a stale map observable even though the installers have exactly the same size.
const releases = { A: "abc", B: "bcd", C: "bce" };
type Version = keyof typeof releases;
const block = 65536;
const sha = (bytes: Buffer) => NodeCrypto.createHash("sha512").update(bytes).digest("base64");
const chunks = (version: Version) => [...releases[version]].map((c) => Buffer.alloc(block, c));
const installer = (version: Version) => Buffer.concat(chunks(version));
function blockmap(version: Version) {
  const data = chunks(version);
  return NodeZlib.gzipSync(
    JSON.stringify({
      version: "2",
      files: [
        { name: "file", offset: 0, sizes: data.map((b) => b.length), checksums: data.map(sha) },
      ],
    }),
  );
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const cache = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-update-base-"));
  dirs.push(cache);
  const baseFile = NodePath.join(cache, "installer.exe");
  const mapFile = NodePath.join(cache, "current.blockmap");
  NodeFS.writeFileSync(baseFile, installer("A"));
  const full = vi.fn();
  const verifySignature = vi.fn(async (): Promise<string | null> => null);
  const ranges: string[] = [];
  const fetchMap = vi.fn(async (version: Version) => blockmap(version));
  const versions = { A: "0.6.41", B: "0.6.42-beta.20261215.1", C: "0.6.42-beta.20261216.1" };
  const mapUrl = (v: Version) =>
    `https://example.invalid/releases/download/v${versions[v]}/Scient-${versions[v]}-x64.exe`;
  async function download(
    version: Version,
    running: Version = "A",
    disableDifferentialDownload = false,
  ) {
    const bytes = installer(version);
    const file = {
      url: new URL(mapUrl(version)),
      info: { url: mapUrl(version), size: bytes.length, sha512: sha(bytes) },
    };
    const provider = {
      resolveFiles: () => [file],
      getBlockMapFiles: Provider.prototype.getBlockMapFiles,
      isUseMultipleRangeRequest: false,
    };
    // Exercise the shipped NSIS cache, range planner, checksum and fallback with
    // a fresh updater per call. No Electron app, external requests or executable files.
    const updater = Object.assign(Object.create(NsisUpdater.prototype), {
      app: { version: versions[running] },
      downloadedUpdateHelper: new DownloadedUpdateHelper(cache),
      _logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      dispatchUpdateDownloaded: vi.fn(),
      addQuitHandler: vi.fn(),
      verifySignature,
      httpExecutor: {
        downloadToBuffer(url: URL) {
          for (const v of [running, version]) {
            if (url.href === mapUrl(v) + ".blockmap") return fetchMap(v);
          }
          throw new Error("Unexpected blockmap URL");
        },
        addErrorAndTimeoutHandlers: vi.fn(),
        createRequest(
          { headers }: { headers: { range: string } },
          respond: (body: NodeStream.Readable) => void,
        ) {
          return Object.assign(new NodeEvents.EventEmitter(), {
            end() {
              ranges.push(headers.range);
              const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.range)!;
              respond(
                Object.assign(
                  NodeStream.Readable.from([bytes.subarray(Number(start), Number(end) + 1)]),
                  {
                    statusCode: 206,
                  },
                ),
              );
            },
          });
        },
        async download(_url: URL, destination: string) {
          full(version);
          NodeFS.writeFileSync(destination, bytes);
        },
      },
    }) as { doDownloadUpdate(input: unknown): Promise<string[]> };
    const [filePath] = await updater.doDownloadUpdate({
      updateInfoAndProvider: { provider, info: { version: versions[version] } },
      disableWebInstaller: true,
      disableDifferentialDownload,
      cancellationToken: { cancelled: false },
    });
    expect(NodeFS.readFileSync(filePath!)).toEqual(bytes);
  }
  return { download, verifySignature, fetchMap, ranges, full, baseFile, mapFile };
}

it("uses A to download C when B was downloaded but never installed", async () => {
  const t = fixture();
  await t.download("B");
  await t.download("C");
  expect(t.full).not.toHaveBeenCalled();
  expect(t.ranges).toEqual(["bytes=131072-196607", "bytes=131072-196607"]);
});

it("reuses B's map locally after installing B", async () => {
  const t = fixture();
  await t.download("B");
  NodeFS.writeFileSync(t.baseFile, installer("B"));
  t.fetchMap.mockClear();
  await t.download("C", "B");
  expect(t.fetchMap.mock.calls.map(([v]) => v)).toEqual(["C"]);
  expect(t.ranges).toEqual(["bytes=131072-196607", "bytes=131072-196607"]);
  expect(t.full).not.toHaveBeenCalled();
});

it("recovers from an unlabelled legacy map even if it belongs to another same-sized installer", async () => {
  const t = fixture();
  NodeFS.writeFileSync(t.mapFile, blockmap("B"));
  await t.download("C");
  expect(t.fetchMap.mock.calls.map(([v]) => v)).toEqual(["C", "A"]);
  expect(t.ranges).toEqual(["bytes=131072-196607"]);
  expect(t.full).not.toHaveBeenCalled();
});

it("uses a full download if the base map cannot be recovered", async () => {
  const t = fixture();
  t.fetchMap.mockImplementation(async (version) => {
    if (version === "A") throw new Error("unavailable");
    return blockmap(version);
  });
  await t.download("C");
  expect(t.ranges).toEqual([]);
  expect(t.full).toHaveBeenCalledExactlyOnceWith("C");
});

it("reuses a verified pending download without another transfer", async () => {
  const t = fixture();
  await t.download("B");
  t.fetchMap.mockClear();
  t.ranges.length = 0;
  await t.download("B");
  expect(t.fetchMap).not.toHaveBeenCalled();
  expect(t.full).not.toHaveBeenCalled();
  expect(t.ranges).toEqual([]);
});

it("recovers a damaged map from the provider", async () => {
  const t = fixture();
  NodeFS.writeFileSync(t.mapFile, "broken");
  await t.download("C");
  expect(t.fetchMap.mock.calls.map(([v]) => v)).toEqual(["C", "A"]);
  expect(t.full).not.toHaveBeenCalled();
});

it.each(["missing", "truncated"])(
  "falls back before range requests for a %s installer",
  async (condition) => {
    const t = fixture();
    if (condition === "missing") NodeFS.unlinkSync(t.baseFile);
    else NodeFS.truncateSync(t.baseFile, block);
    await t.download("C");
    expect(t.ranges).toEqual([]);
    expect(t.full).toHaveBeenCalledExactlyOnceWith("C");
  },
);

it("rejects incorrect reconstructed bytes from a wrong same-size provider map", async () => {
  const t = fixture();
  t.fetchMap.mockImplementation(async (v) => blockmap(v === "A" ? "B" : v));
  await t.download("C");
  expect(t.ranges).toEqual(["bytes=131072-196607"]);
  expect(t.full).toHaveBeenCalledExactlyOnceWith("C");
  expect(t.verifySignature).toHaveBeenCalledTimes(1);
});

it("rejects a failed signature check after a recovered differential download", async () => {
  const t = fixture();
  await t.download("B");
  t.verifySignature.mockResolvedValueOnce("rejected");
  await expect(t.download("C")).rejects.toMatchObject({ code: "ERR_UPDATER_INVALID_SIGNATURE" });
  expect(t.full).not.toHaveBeenCalled();
});

it("keeps a usable legacy map when an older release has left the mirror", async () => {
  const t = fixture();
  NodeFS.writeFileSync(t.mapFile, blockmap("A"));
  t.fetchMap.mockImplementation(async (v) => {
    if (v === "A") throw new Error("status 404");
    return blockmap(v);
  });
  await t.download("C");
  expect(t.ranges).toEqual(["bytes=131072-196607"]);
  expect(t.full).not.toHaveBeenCalled();
});

it("never retries a known mismatched map when the older release has left the mirror", async () => {
  const t = fixture();
  await t.download("B");
  t.ranges.length = 0;
  t.fetchMap.mockImplementation(async (v) => {
    if (v === "A") throw new Error("status 404");
    return blockmap(v);
  });
  await t.download("C");
  expect(t.ranges).toEqual([]);
  expect(t.full).toHaveBeenCalledExactlyOnceWith("C");
});

it("falls back if the only legacy map available reconstructs the wrong bytes", async () => {
  const t = fixture();
  NodeFS.writeFileSync(t.mapFile, blockmap("B"));
  t.fetchMap.mockImplementation(async (v) => {
    if (v === "A") throw new Error("status 404");
    return blockmap(v);
  });
  await t.download("C");
  expect(t.ranges).toEqual(["bytes=131072-196607"]);
  expect(t.full).toHaveBeenCalledExactlyOnceWith("C");
});

it("leaves full-only downloads alone", async () => {
  const t = fixture();
  await t.download("C", "A", true);
  expect(t.fetchMap).not.toHaveBeenCalled();
  expect(t.ranges).toEqual([]);
  expect(t.full).toHaveBeenCalledExactlyOnceWith("C");
  expect(t.verifySignature).toHaveBeenCalledTimes(1);
});

it("recovers a tagged map that cannot cover the installer even when its tag matches", async () => {
  const t = fixture();
  NodeFS.writeFileSync(
    t.mapFile,
    NodeZlib.gzipSync(
      JSON.stringify({
        scientInstallerSha512: sha(installer("A")),
        files: [{ name: "file", offset: 0, sizes: [block], checksums: [sha(chunks("A")[0]!)] }],
        version: "2",
      }),
    ),
  );
  await t.download("C");
  expect(t.fetchMap.mock.calls.map(([v]) => v)).toEqual(["C", "A"]);
  expect(t.full).not.toHaveBeenCalled();
});
