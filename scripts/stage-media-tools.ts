#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-console -- standalone verified build tool.
/* oxlint-disable t3code/no-global-process-runtime -- standalone CLI runtime detection; pure helpers are exported for tests. */
/**
 * Builds Scient's audio-only FFmpeg and FFprobe from pinned sources, one archive per platform with
 * its licences. Only LGPL parts plus LAME; the component lists name exactly what Scient asks
 * FFmpeg for. Windows is cross-compiled with MinGW-w64. See docs/operations/media-tools.md.
 */

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const FFMPEG_VERSION = "9.0.3";
export const LAME_VERSION = "3.100";
/** Raise when the build changes without a new FFmpeg release, so installs tell the builds apart. */
export const MEDIA_TOOLS_BUILD = 1;
export const MEDIA_TOOLS_RELEASE = `${FFMPEG_VERSION}-scient${MEDIA_TOOLS_BUILD}`;
export const MEDIA_TOOLS_MACOS_DEPLOYMENT_TARGET = "12.0";

interface VerifiedSource {
  readonly fileName: string;
  readonly sha256: string;
  readonly url: string;
}

export const FFMPEG_SOURCE = {
  fileName: `ffmpeg-${FFMPEG_VERSION}.tar.gz`,
  sha256: "bc4cd8185468181af0179f1c036f1a0b2f4c66d9c17f7fd67fb2717160221134",
  url: `https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.gz`,
} as const satisfies VerifiedSource;

/** Debian's copy of the upstream LAME tarball: the same bytes as SourceForge, served reliably. */
export const LAME_SOURCE = {
  fileName: `lame_${LAME_VERSION}.orig.tar.gz`,
  sha256: "ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e",
  url: `https://deb.debian.org/debian/pool/main/l/lame/lame_${LAME_VERSION}.orig.tar.gz`,
} as const satisfies VerifiedSource;

export type MediaToolsPlatform = "linux" | "mac" | "win";
export type MediaToolsArch = "arm64" | "x64";

/** Every container transcription accepts, plus the subtitle files a recording may carry. */
export const FFMPEG_DEMUXERS = [
  "aac",
  "ac3",
  "aiff",
  "amr",
  "amrnb",
  "amrwb",
  "ape",
  "asf",
  "ass",
  "au",
  "avi",
  "caf",
  "dts",
  "eac3",
  "flac",
  "flv",
  "loas",
  "matroska",
  "mlp",
  "mov",
  "mp3",
  "mpegps",
  "mpegts",
  "ogg",
  "pcm_f32le",
  "pcm_s16le",
  "srt",
  "truehd",
  "tta",
  "w64",
  "wav",
  "webvtt",
  "wv",
  "xwma",
] as const;

/** Audio decoders for those containers and the text subtitle formats Scient reads. */
export const FFMPEG_DECODERS = [
  "aac",
  "aac_latm",
  "ac3",
  "adpcm_g722",
  "adpcm_g726",
  "adpcm_ima_qt",
  "adpcm_ima_wav",
  "adpcm_ms",
  "alac",
  "als",
  "amrnb",
  "amrwb",
  "ape",
  "ass",
  "dca",
  "eac3",
  "flac",
  "gsm",
  "gsm_ms",
  "mlp",
  "movtext",
  "mp1",
  "mp1float",
  "mp2",
  "mp2float",
  "mp3",
  "mp3float",
  "nellymoser",
  "opus",
  "pcm_alaw",
  "pcm_bluray",
  "pcm_dvd",
  "pcm_f32be",
  "pcm_f32le",
  "pcm_f64le",
  "pcm_mulaw",
  "pcm_s16be",
  "pcm_s16le",
  "pcm_s24be",
  "pcm_s24daud",
  "pcm_s24le",
  "pcm_s32le",
  "pcm_s8",
  "pcm_u8",
  "qdm2",
  "qdmc",
  "speex",
  "srt",
  "ssa",
  "subrip",
  "text",
  "truehd",
  "tta",
  "vorbis",
  "wavpack",
  "webvtt",
  "wmalossless",
  "wmapro",
  "wmav1",
  "wmav2",
  "wmavoice",
] as const;

/** Audio parsers, and video parsers so FFprobe can describe a video's other streams. */
export const FFMPEG_PARSERS = [
  "aac",
  "aac_latm",
  "ac3",
  "amr",
  "av1",
  "dca",
  "flac",
  "gsm",
  "h264",
  "hevc",
  "mlp",
  "mpeg4video",
  "mpegaudio",
  "mpegvideo",
  "opus",
  "vorbis",
  "vp8",
  "vp9",
] as const;

export const FFMPEG_MUXERS = [
  "ass",
  "mp3",
  "null",
  "pcm_f32le",
  "pcm_s16le",
  "srt",
  "wav",
  "webvtt",
] as const;

export const FFMPEG_ENCODERS = [
  "ass",
  "libmp3lame",
  "pcm_f32le",
  "pcm_s16le",
  "srt",
  "ssa",
  "subrip",
  "text",
  "webvtt",
] as const;

/** What the CLI inserts for -ss, -t, -ac and -ar. */
export const FFMPEG_FILTERS = [
  "acopy",
  "aformat",
  "anull",
  "anullsink",
  "aresample",
  "asetpts",
  "atrim",
  "copy",
  "format",
  "null",
  "nullsink",
  "setpts",
  "trim",
] as const;

export const FFMPEG_PROTOCOLS = ["file", "pipe"] as const;

interface StageOptions {
  readonly arch: MediaToolsArch;
  readonly output: string;
  readonly platform: MediaToolsPlatform;
  readonly verbose: boolean;
}

export function platformKey(platform: MediaToolsPlatform, arch: MediaToolsArch): string {
  return `${platform === "mac" ? "darwin" : platform === "win" ? "win32" : "linux"}-${arch}`;
}

export function executableNames(platform: MediaToolsPlatform) {
  const suffix = platform === "win" ? ".exe" : "";
  return { ffmpeg: `ffmpeg${suffix}`, ffprobe: `ffprobe${suffix}` };
}

/** The archive the server pins for this platform. */
export function archiveName(platform: MediaToolsPlatform, arch: MediaToolsArch): string {
  return `scient-media-tools-${MEDIA_TOOLS_RELEASE}-${platformKey(platform, arch)}.tar.gz`;
}

const MINGW_PREFIX = { x64: "x86_64-w64-mingw32-" } as const;

/** Windows is built on Linux; every other target builds on its own runner. */
export function crossPrefix(platform: MediaToolsPlatform, arch: MediaToolsArch): string | null {
  if (platform !== "win") return null;
  if (arch !== "x64") throw new Error("Windows media tools are built for x64 only.");
  return MINGW_PREFIX.x64;
}

export function lameConfigureArguments(input: {
  readonly platform: MediaToolsPlatform;
  readonly arch: MediaToolsArch;
  readonly prefix: string;
}): string[] {
  const cross = crossPrefix(input.platform, input.arch);
  return [
    `--prefix=${input.prefix}`,
    "--disable-shared",
    "--enable-static",
    "--disable-frontend",
    "--disable-decoder",
    "--disable-gtktest",
    "--enable-nasm=no",
    ...(cross ? [`--host=${cross.slice(0, -1)}`] : []),
  ];
}

export function ffmpegConfigureArguments(input: {
  readonly platform: MediaToolsPlatform;
  readonly arch: MediaToolsArch;
  readonly prefix: string;
  readonly lamePrefix: string;
}): string[] {
  const cross = crossPrefix(input.platform, input.arch);
  const mac =
    input.platform === "mac" ? ` -mmacosx-version-min=${MEDIA_TOOLS_MACOS_DEPLOYMENT_TARGET}` : "";
  const staticLink = input.platform === "mac" ? "" : " -static";
  return [
    `--prefix=${input.prefix}`,
    `--extra-version=scient${MEDIA_TOOLS_BUILD}`,
    "--disable-everything",
    "--disable-autodetect",
    "--disable-network",
    "--disable-doc",
    "--disable-debug",
    "--disable-ffplay",
    "--disable-avdevice",
    "--disable-swscale",
    "--disable-x86asm",
    "--disable-shared",
    "--enable-static",
    "--enable-ffmpeg",
    "--enable-ffprobe",
    "--enable-libmp3lame",
    `--enable-protocol=${FFMPEG_PROTOCOLS.join(",")}`,
    `--enable-demuxer=${FFMPEG_DEMUXERS.join(",")}`,
    `--enable-decoder=${FFMPEG_DECODERS.join(",")}`,
    `--enable-parser=${FFMPEG_PARSERS.join(",")}`,
    `--enable-muxer=${FFMPEG_MUXERS.join(",")}`,
    `--enable-encoder=${FFMPEG_ENCODERS.join(",")}`,
    `--enable-filter=${FFMPEG_FILTERS.join(",")}`,
    `--extra-cflags=-I${input.lamePrefix}/include${mac}`,
    `--extra-ldflags=-L${input.lamePrefix}/lib${mac}${staticLink}`,
    ...(input.platform === "linux" ? ["--pkg-config-flags=--static"] : []),
    ...(cross
      ? [
          "--enable-cross-compile",
          "--target-os=mingw32",
          "--arch=x86_64",
          `--cross-prefix=${cross}`,
        ]
      : []),
  ];
}

/** A Linux build must not need the computer's libraries; a dynamic one would not run everywhere. */
export function assertStaticLinuxProgramHeaders(programHeaders: string): void {
  if (/\bINTERP\b/u.test(programHeaders)) {
    throw new Error("Staged Linux media tool is dynamically linked.");
  }
}

/** The first line `ffmpeg -version` prints for this build. */
export function versionBanner(program: "ffmpeg" | "ffprobe"): string {
  return `${program} version ${MEDIA_TOOLS_RELEASE}`;
}

export function assertVersionOutput(program: "ffmpeg" | "ffprobe", output: string): void {
  if (!output.startsWith(versionBanner(program))) {
    throw new Error(`${program} reported an unexpected version: ${output.split("\n", 1)[0]}`);
  }
  if (!output.includes("--enable-libmp3lame") || output.includes("--enable-gpl")) {
    throw new Error(`${program} was not built with the pinned LGPL configuration.`);
  }
}

/** A mono 16-bit WAV of a 440 Hz tone, so the smoke test needs no audio file. */
export function sineWave(seconds: number, sampleRate = 16_000): Buffer {
  const samples = Math.round(seconds * sampleRate);
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    data.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 12_000),
      index * 2,
    );
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function run(
  command: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly verbose?: boolean;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, [...args], {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.env ? { env: options.env } : {}),
      shell: false,
      stdio: options.verbose ? "inherit" : ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    if (!options.verbose && child.stderr) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-16_384);
      });
    }
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            `${command} failed (${signal ? `signal ${signal}` : `exit ${String(code)}`})${stderr.trim() ? `: ${stderr.trim()}` : "."}`,
          ),
        );
    });
  });
}

function capture(command: string, args: readonly string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolve(Buffer.concat(chunks))
        : reject(new Error(`${command} exited ${String(code)}: ${stderr.trim()}`)),
    );
  });
}

async function sha256File(filePath: string): Promise<string> {
  return NodeCrypto.createHash("sha256")
    .update(await NodeFSP.readFile(filePath))
    .digest("hex");
}

async function downloadVerified(source: VerifiedSource, destination: string): Promise<void> {
  const response = await fetch(source.url, { redirect: "follow" });
  if (!response.ok) throw new Error(`Could not download ${source.url}: HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  if (digest !== source.sha256) {
    throw new Error(
      `Checksum mismatch for ${source.fileName}: expected ${source.sha256}, received ${digest}.`,
    );
  }
  await NodeFSP.writeFile(destination, bytes, { flag: "wx" });
}

async function extractSource(source: VerifiedSource, workspace: string, directory: string) {
  const archive = NodePath.join(workspace, source.fileName);
  await downloadVerified(source, archive);
  await run("tar", ["-xzf", archive, "-C", workspace]);
  return NodePath.join(workspace, directory);
}

/**
 * Runs the staged programs the way the server does: decode to 16 kHz PCM, probe a duration,
 * write an MP3 and read it back. Windows output is checked on a Windows runner.
 */
export async function smokeTestMediaTools(directory: string, platform: MediaToolsPlatform) {
  const names = executableNames(platform);
  const ffmpeg = NodePath.join(directory, names.ffmpeg);
  const ffprobe = NodePath.join(directory, names.ffprobe);
  assertVersionOutput("ffmpeg", (await capture(ffmpeg, ["-version"])).toString("utf8"));
  assertVersionOutput("ffprobe", (await capture(ffprobe, ["-version"])).toString("utf8"));
  const workspace = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-media-smoke-"));
  try {
    const wav = NodePath.join(workspace, "tone.wav");
    await NodeFSP.writeFile(wav, sineWave(2));
    const pcm = await capture(ffmpeg, [
      "-nostdin",
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-i",
      wav,
      "-ss",
      "0.5",
      "-t",
      "1",
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-f",
      "s16le",
      "pipe:1",
    ]);
    if (pcm.length !== 32_000) throw new Error(`Decoded ${pcm.length} bytes instead of 32000.`);
    const mp3 = NodePath.join(workspace, "tone.mp3");
    await capture(ffmpeg, [
      "-nostdin",
      "-v",
      "error",
      "-i",
      wav,
      "-codec:a",
      "libmp3lame",
      "-b:a",
      "96k",
      mp3,
    ]);
    const duration = Number(
      (
        await capture(ffprobe, [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "csv=p=0",
          mp3,
        ])
      )
        .toString("utf8")
        .trim(),
    );
    if (!(Math.abs(duration - 2) < 0.1)) throw new Error(`The MP3 lasts ${duration} s, not 2 s.`);
  } finally {
    await NodeFSP.rm(workspace, { recursive: true, force: true });
  }
}

async function collectFiles(output: string) {
  const names = (await NodeFSP.readdir(output))
    .filter((name) => name !== "provenance.json")
    .toSorted();
  return Promise.all(
    names.map(async (file) => {
      const filePath = NodePath.join(output, file);
      return {
        file,
        sha256: await sha256File(filePath),
        size: (await NodeFSP.stat(filePath)).size,
      };
    }),
  );
}

export async function stageMediaTools(options: StageOptions): Promise<string> {
  const output = NodePath.resolve(options.output);
  const workspace = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-media-tools-"));
  const staged = NodePath.join(workspace, "staged");
  const log = (message: string) => options.verbose && console.log(`[media-tools] ${message}`);
  try {
    log(`Downloading ${FFMPEG_SOURCE.url}`);
    const ffmpegSource = await extractSource(FFMPEG_SOURCE, workspace, `ffmpeg-${FFMPEG_VERSION}`);
    log(`Downloading ${LAME_SOURCE.url}`);
    const lameSource = await extractSource(LAME_SOURCE, workspace, `lame-${LAME_VERSION}`);
    const jobs = String(Math.max(2, NodeOS.availableParallelism()));
    const macFlags =
      options.platform === "mac"
        ? `-mmacosx-version-min=${MEDIA_TOOLS_MACOS_DEPLOYMENT_TARGET}`
        : "";
    const lamePrefix = NodePath.join(workspace, "lame");
    await run("./configure", lameConfigureArguments({ ...options, prefix: lamePrefix }), {
      cwd: lameSource,
      verbose: options.verbose,
      env: { ...process.env, CFLAGS: `-O2 ${macFlags}`.trim() },
    });
    await run("make", ["-j", jobs], { cwd: lameSource, verbose: options.verbose });
    await run("make", ["install"], { cwd: lameSource, verbose: options.verbose });

    const prefix = NodePath.join(workspace, "ffmpeg");
    const configure = ffmpegConfigureArguments({ ...options, prefix, lamePrefix });
    await run("./configure", configure, { cwd: ffmpegSource, verbose: options.verbose });
    await run("make", ["-j", jobs], { cwd: ffmpegSource, verbose: options.verbose });

    await NodeFSP.mkdir(staged, { recursive: true });
    const names = executableNames(options.platform);
    for (const name of [names.ffmpeg, names.ffprobe]) {
      const target = NodePath.join(staged, name);
      await NodeFSP.copyFile(NodePath.join(ffmpegSource, name), target);
      if (options.platform === "linux") {
        assertStaticLinuxProgramHeaders(
          (await capture("readelf", ["-l", target])).toString("utf8"),
        );
      }
      if (options.platform !== "win") await NodeFSP.chmod(target, 0o755);
    }
    await NodeFSP.copyFile(
      NodePath.join(ffmpegSource, "COPYING.LGPLv2.1"),
      NodePath.join(staged, "LICENSE.ffmpeg.txt"),
    );
    await NodeFSP.copyFile(
      NodePath.join(lameSource, "COPYING"),
      NodePath.join(staged, "LICENSE.lame.txt"),
    );
    await NodeFSP.writeFile(
      NodePath.join(staged, "NOTICE.txt"),
      [
        `Scient media tools ${MEDIA_TOOLS_RELEASE} for ${platformKey(options.platform, options.arch)}`,
        "",
        `FFmpeg ${FFMPEG_VERSION} (LGPL-2.1-or-later): ${FFMPEG_SOURCE.url}`,
        `LAME ${LAME_VERSION} (LGPL-2.0-or-later): ${LAME_SOURCE.url}`,
        "",
        "Built unmodified by scripts/stage-media-tools.ts in https://github.com/ScientFactory/scient-desktop",
        "with this FFmpeg configuration:",
        "",
        configure.map((argument) => argument.replace(workspace, "<build>")).join(" \\\n  "),
        "",
      ].join("\n"),
    );
    if (options.platform !== "win") await smokeTestMediaTools(staged, options.platform);

    const receipt = {
      schemaVersion: 1,
      component: "media-tools",
      release: MEDIA_TOOLS_RELEASE,
      platformKey: platformKey(options.platform, options.arch),
      sources: { ffmpeg: FFMPEG_SOURCE, lame: LAME_SOURCE },
      files: await collectFiles(staged),
    };
    await NodeFSP.writeFile(
      NodePath.join(staged, "provenance.json"),
      `${JSON.stringify(receipt, null, 2)}\n`,
    );
    await NodeFSP.mkdir(output, { recursive: true });
    const archive = NodePath.join(output, archiveName(options.platform, options.arch));
    await NodeFSP.rm(archive, { force: true });
    // Files at the top level, so the server finds the programs where the manifest says.
    await run("tar", ["-czf", archive, "-C", staged, "."]);
    console.log(
      `[media-tools] ${archive} ${await sha256File(archive)} ${(await NodeFSP.stat(archive)).size}`,
    );
    return archive;
  } finally {
    await NodeFSP.rm(workspace, { recursive: true, force: true });
  }
}

function hostPlatform(): MediaToolsPlatform {
  if (process.platform === "darwin") return "mac";
  if (process.platform === "win32") return "win";
  return "linux";
}

function parseArguments(args: readonly string[]) {
  const values = new Map<string, string>();
  let verbose = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--verbose") {
      verbose = true;
      continue;
    }
    const value = args[index + 1];
    if (!argument?.startsWith("--") || !value)
      throw new Error(`Invalid argument ${argument ?? ""}.`);
    values.set(argument, value);
    index += 1;
  }
  const platform = (values.get("--platform") ?? hostPlatform()) as MediaToolsPlatform;
  const arch = (values.get("--arch") ?? process.arch) as MediaToolsArch;
  if (!["linux", "mac", "win"].includes(platform)) throw new Error("Invalid platform.");
  if (!["arm64", "x64"].includes(arch)) throw new Error("Invalid architecture.");
  const output = NodePath.resolve(values.get("--output") ?? "native/media-tools");
  return { platform, arch, output, verbose, smoke: values.get("--smoke") };
}

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
if (isEntrypoint) {
  const options = parseArguments(process.argv.slice(2));
  // `--smoke <directory>` checks an unpacked archive on the platform that will run it.
  const task = options.smoke
    ? smokeTestMediaTools(NodePath.resolve(options.smoke), options.platform)
    : stageMediaTools(options);
  task.catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
