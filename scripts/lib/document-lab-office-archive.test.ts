// oxlint-disable effecttsgo/node-builtin-import -- Uses real temporary files and runs the real command line.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import * as YAML from "yaml";

import {
  OFFICE_TOOLCHAIN,
  officePlatformArch,
} from "../../apps/server/src/scient/documents/docxJob/officeToolchainManifest.ts";
import { checkMirrorFiles, obtainArchive } from "./document-lab-office-archive.ts";

const BYTES = Buffer.from("the pinned archive's bytes");
const asset = {
  fileName: "Office.dmg",
  url: `https://${OFFICE_TOOLCHAIN.allowedHosts[0]}/libreoffice/Office.dmg`,
  sha256: NodeCrypto.createHash("sha256").update(BYTES).digest("hex"),
  sizeBytes: BYTES.length,
};
const MIRROR = `${OFFICE_TOOLCHAIN.mirror.baseUrl}/Office.dmg`;
const SIGNED = "https://release-assets.githubusercontent.com/asset?jwt=signed-token";
const repoRoot = NodePath.resolve(import.meta.dirname, "../..");

let root: string;
let cache: string;
beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-office-archive-test-"));
  cache = NodePath.join(root, "cache");
});
afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }));

type Reply = (signal: AbortSignal) => Response | Promise<Response>;
const ok =
  (bytes: Uint8Array<ArrayBuffer> = BYTES) =>
  () =>
    new Response(bytes);
const status = (code: number) => () => new Response("no", { status: code });
const redirect = (location: string) => () =>
  new Response(null, { status: 302, headers: { location } });

/** Serves each URL's replies in order, repeating the last. Any other URL fails the test. */
function network(replies: Record<string, ReadonlyArray<Reply>>) {
  const requests: string[] = [];
  const inits: RequestInit[] = [];
  const waits: number[] = [];
  const warnings: string[] = [];
  return {
    requests,
    inits,
    waits,
    warnings,
    options: {
      fetch: async (url: URL, init: RequestInit) => {
        const queue = replies[url.href];
        if (queue === undefined) throw new Error(`Unexpected request to ${url.href}`);
        const seen = requests.filter((href) => href === url.href).length;
        requests.push(url.href);
        inits.push(init);
        return queue[Math.min(seen, queue.length - 1)]!(init.signal!);
      },
      sleep: async (ms: number) => void waits.push(ms),
      warn: (message: string) => void warnings.push(message),
    },
  };
}

const cachedFiles = () => NodeFS.readdirSync(cache);
const cachedBytes = () => NodeFS.readFileSync(NodePath.join(cache, asset.fileName));

describe("obtaining the pinned LibreOffice archive", () => {
  it("downloads from the mirror through GitHub's asset host and keeps the verified file", async () => {
    const net = network({ [MIRROR]: [redirect(SIGNED)], [SIGNED]: [ok()] });
    const found = await obtainArchive(asset, cache, net.options);
    expect(found).toEqual({ file: NodePath.join(cache, asset.fileName), source: "mirror" });
    expect(net.requests).toEqual([MIRROR, SIGNED]);
    expect(cachedBytes()).toEqual(BYTES);
    expect(cachedFiles()).toEqual([asset.fileName]);
    for (const init of net.inits) {
      expect(init.redirect).toBe("manual");
      expect(init.credentials).toBe("omit");
      expect(Object.keys(init.headers!)).toEqual(["accept-encoding"]);
    }
  });

  it("uses a verified cached file without any request", async () => {
    NodeFS.mkdirSync(cache);
    NodeFS.writeFileSync(NodePath.join(cache, asset.fileName), BYTES);
    const net = network({});
    expect((await obtainArchive(asset, cache, net.options)).source).toBe("cache");
    expect(net.requests).toEqual([]);
  });

  it.each([
    ["truncated", (file: string) => NodeFS.writeFileSync(file, BYTES.subarray(1))],
    ["altered", (file: string) => NodeFS.writeFileSync(file, Buffer.alloc(BYTES.length))],
    ["a directory", (file: string) => NodeFS.mkdirSync(file)],
  ])("replaces a cached archive that is %s", async (_name, corrupt) => {
    NodeFS.mkdirSync(cache);
    corrupt(NodePath.join(cache, asset.fileName));
    const net = network({ [MIRROR]: [ok()] });
    expect((await obtainArchive(asset, cache, net.options)).source).toBe("mirror");
    expect(cachedBytes()).toEqual(BYTES);
    expect(net.warnings[0]).toContain("Discarding the cached archive");
  });

  it.each([
    ["is missing", status(404)],
    ["has other bytes", ok(Buffer.alloc(BYTES.length))],
    ["sends too many bytes", ok(Buffer.concat([BYTES, BYTES]))],
    ["redirects elsewhere", redirect("https://example.com/Office.dmg")],
    ["redirects without TLS", redirect(SIGNED.replace("https:", "http:"))],
    ["redirects to a user in the URL", redirect(SIGNED.replace("//", "//user:pass@"))],
    ["redirects to another port", redirect(SIGNED.replace(".com/", ".com:8443/"))],
    ["redirects back to github.com", redirect(MIRROR)],
  ])("falls back at once when the mirror %s", async (_name, reply) => {
    const net = network({ [MIRROR]: [reply], [asset.url]: [ok()] });
    expect((await obtainArchive(asset, cache, net.options)).source).toBe("official");
    expect(net.requests).toEqual([MIRROR, asset.url]);
    expect(net.waits).toEqual([]);
    expect(cachedFiles()).toEqual([asset.fileName]);
    expect(cachedBytes()).toEqual(BYTES);
  });

  it("follows one redirect only", async () => {
    const net = network({
      [MIRROR]: [redirect(SIGNED)],
      [SIGNED]: [redirect(SIGNED)],
      [asset.url]: [ok()],
    });
    expect((await obtainArchive(asset, cache, net.options)).source).toBe("official");
    expect(net.requests).toEqual([MIRROR, SIGNED, asset.url]);
  });

  it.each([
    ["a server error", status(503)],
    ["a rate limit", status(429)],
    ["a short file", ok(BYTES.subarray(1))],
    [
      "a dropped connection",
      () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    ],
  ])("tries the same source again after %s", async (_name, reply) => {
    const net = network({ [MIRROR]: [reply, ok()] });
    expect((await obtainArchive(asset, cache, net.options)).source).toBe("mirror");
    expect(net.requests).toEqual([MIRROR, MIRROR]);
    expect(net.waits).toEqual([2_000]);
  });

  it("stops after three attempts per source and leaves nothing in the cache", async () => {
    const net = network({ [MIRROR]: [status(500)], [asset.url]: [status(500)] });
    await expect(obtainArchive(asset, cache, net.options)).rejects.toThrow(
      "No source supplied the pinned archive (mirror: HTTP 500; official: HTTP 500).",
    );
    expect(net.requests).toEqual([MIRROR, MIRROR, MIRROR, asset.url, asset.url, asset.url]);
    expect(net.waits).toEqual([2_000, 8_000, 2_000, 8_000]);
    expect(cachedFiles()).toEqual([]);
  });

  it("refuses redirects and other bytes from the official archive", async () => {
    for (const reply of [redirect(SIGNED), ok(Buffer.alloc(BYTES.length))]) {
      const net = network({ [MIRROR]: [status(404)], [asset.url]: [reply] });
      await expect(obtainArchive(asset, cache, net.options)).rejects.toThrow("No source supplied");
      expect(net.requests).toEqual([MIRROR, asset.url]);
      expect(cachedFiles()).toEqual([]);
    }
  });

  it("gives up on a silent source and moves on", async () => {
    // Headers arrive, then one byte, then nothing until the request is aborted.
    const silent: Reply = (signal) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(BYTES.subarray(0, 1));
            signal.addEventListener("abort", () => controller.error(signal.reason));
          },
        }),
      );
    const stalls = network({ [MIRROR]: [silent], [asset.url]: [ok()] });
    const found = await obtainArchive(asset, cache, { ...stalls.options, stallTimeoutMs: 20 });
    expect(found.source).toBe("official");
    expect(stalls.requests).toEqual([MIRROR, MIRROR, MIRROR, asset.url]);
    expect(stalls.warnings[0]).toContain("the download stalled");

    // The source's own limit is not retried.
    NodeFS.rmSync(cache, { recursive: true });
    const slow = network({ [MIRROR]: [silent], [asset.url]: [silent] });
    await expect(
      obtainArchive(asset, cache, { ...slow.options, sourceTimeoutMs: 20 }),
    ).rejects.toThrow("time limit");
    expect(slow.requests).toEqual([MIRROR, asset.url]);
  });

  it("never prints a signed redirect target", async () => {
    const net = network({
      [MIRROR]: [redirect(SIGNED)],
      [SIGNED]: [
        () => {
          throw new TypeError(`failed ${SIGNED}`, { cause: { code: "ETIMEDOUT" } });
        },
      ],
      [asset.url]: [status(500)],
    });
    const error = await obtainArchive(asset, cache, net.options).catch((cause: Error) => cause);
    const printed = [...net.warnings, String(error)].join("\n");
    expect(printed).toContain("ETIMEDOUT");
    expect(printed).not.toContain("signed-token");
  });

  it("stops at a local disk error instead of trying another source", async () => {
    const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    const net = network({
      [MIRROR]: [
        () => {
          throw full;
        },
      ],
    });
    await expect(obtainArchive(asset, cache, net.options)).rejects.toBe(full);
    expect(net.requests).toEqual([MIRROR]);
  });
});

it("accepts files for the mirror only when each is the pinned archive", async () => {
  const named = (fileName: string) => ({ ...asset, fileName });
  const assets = ["good", "missing", "altered", "link"].map(named);
  NodeFS.writeFileSync(NodePath.join(root, "good"), BYTES);
  NodeFS.writeFileSync(NodePath.join(root, "altered"), Buffer.alloc(BYTES.length));
  // Windows needs a privilege for file links; a directory link is refused for the same reason.
  NodeFS.symlinkSync(root, NodePath.join(root, "link"), "junction");
  const checks = await checkMirrorFiles(root, assets);
  expect(checks.map(({ problem }) => problem)).toEqual([
    undefined,
    "The file is missing.",
    "The archive digest is not the pinned digest.",
    "It is not a regular file.",
  ]);
});

describe("document-lab-office.mjs", () => {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- The spawned script reads the real host.
  const platformArch = officePlatformArch(process.platform, process.arch);
  /** Runs the real command line with a fetch that records its use and refuses. */
  const run = (...args: string[]) => {
    const requests = NodePath.join(root, "requests");
    const offline = `import { appendFileSync } from "node:fs"; globalThis.fetch = async (url) => { appendFileSync(${JSON.stringify(requests)}, url + "\\n"); return new Response(null, { status: 404 }); };`;
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(offline)}`,
        NodePath.join(repoRoot, "scripts/document-lab-office.mjs"),
        ...args,
      ],
      { encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "" }, timeout: 60_000 },
    );
    const seen = NodeFS.existsSync(requests) ? NodeFS.readFileSync(requests, "utf8") : "";
    return { ...result, requests: seen.split("\n").filter(Boolean) };
  };

  it.skipIf(platformArch === undefined)("refuses a wrong --archive without a download", () => {
    const archive = NodePath.join(root, "other.dmg");
    NodeFS.writeFileSync(archive, BYTES);
    const result = run("provision", "--dest", NodePath.join(root, "out"), "--archive", archive);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("The archive size is not the pinned size.");
    expect(result.requests).toEqual([]);
    // The user's file is not the cache's to delete.
    expect(NodeFS.readFileSync(archive)).toEqual(BYTES);
  });

  it.skipIf(platformArch === undefined)("tries the mirror, then the official archive", () => {
    const result = run("provision", "--dest", NodePath.join(root, "out"));
    const pinned = OFFICE_TOOLCHAIN.assets[platformArch!];
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.requests).toEqual([
      `https://github.com/ScientFactory/scient-toolchains/releases/download/libreoffice-26.2.4.2/${pinned.fileName}`,
      pinned.url,
    ]);
  });

  it.skipIf(platformArch === undefined)("keys the CI cache on the pinned digest", () => {
    const { sha256 } = OFFICE_TOOLCHAIN.assets[platformArch!];
    expect(run("archive-key").stdout).toBe(`key=document-lab-office-${sha256}\n`);
  });

  it("prints no upload command for files that are not the pinned archives", () => {
    const result = run("mirror-prepare", "--from", root);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Upload none of them.");
  });
});

it("restores the archive cache everywhere and saves it only from main, after verification", () => {
  type Step = {
    id?: string;
    if?: string;
    uses?: string;
    run?: string;
    with?: Record<string, string>;
    "continue-on-error"?: boolean;
  };
  const { jobs, permissions } = YAML.parse(
    NodeFS.readFileSync(
      NodePath.join(repoRoot, ".github/workflows/scient-document-lab-qualification.yml"),
      "utf8",
    ),
  ) as { jobs: { real_office: { steps: Step[] } }; permissions: Record<string, string> };
  expect(permissions).toEqual({ contents: "read" });
  const { steps } = jobs.real_office;
  const at = (match: (step: Step) => boolean) => steps.findIndex(match);
  const key = at((step) => step.id === "archive");
  const restore = at((step) => step.uses?.startsWith("actions/cache/restore@") ?? false);
  const provision = at((step) => step.id === "office");
  const save = at((step) => step.uses?.startsWith("actions/cache/save@") ?? false);
  // The plain action would save from every pull request.
  expect(steps.filter((step) => step.uses?.startsWith("actions/cache"))).toHaveLength(2);
  expect(key).toBeGreaterThan(-1);
  expect([restore, provision, save]).toEqual([restore, provision, save].toSorted((a, b) => a - b));
  expect(restore).toBeGreaterThan(key);

  expect(steps[key]!.run).toContain('archive-key >> "$GITHUB_OUTPUT"');
  expect(steps[provision]!.run).toContain('--archive-cache "$RUNNER_TEMP/office-archive"');
  for (const step of [steps[restore]!, steps[save]!]) {
    expect(step.with).toEqual({
      path: "${{ runner.temp }}/office-archive",
      key: "${{ steps.archive.outputs.key }}",
    });
    // A cache outage must not fail qualification.
    expect(step["continue-on-error"]).toBe(true);
  }
  // No status function, so a failed provision never reaches the save.
  expect(steps[save]!.if).not.toMatch(/always|cancelled|failure/);
  const condition = steps[save]!.if!.replaceAll(".cache-hit", '["cache-hit"]');
  for (const hit of ["", "true"])
    for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/pull/1/merge"])
      expect(
        NodeVM.runInNewContext(condition, {
          github: { ref },
          steps: { archive_cache: { outputs: { "cache-hit": hit } } },
        }),
        `${ref}, cache-hit "${hit}"`,
      ).toBe(ref === "refs/heads/main" && hit !== "true");
});
