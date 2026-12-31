// oxlint-disable effecttsgo/node-builtin-import -- converters are stood in for by writes to the real temp folder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { MediaTools, type MediaToolPaths } from "../media/MediaTools.ts";
import { conversionFor, makeOutgoingMedia } from "./outgoingMedia.ts";

it("converts only what WhatsApp can't show inline", () => {
  expect([".heic", ".MOV", ".gif", ".jpg", ".mp4", ".pdf"].map((e) => conversionFor(e))).toEqual([
    "photo",
    "video",
    "video",
    undefined,
    undefined,
    undefined,
  ]);
  expect(conversionFor(".mp3", "voice")).toBe("voice");
  expect([".png", ".webp"].map((e) => conversionFor(e, "sticker"))).toEqual(["sticker", undefined]);
});

const tools = (source: MediaToolPaths["source"]) =>
  Option.some({ ffmpeg: "/tools/ffmpeg", ffprobe: "/tools/ffprobe", source });

it.effect.each([
  // macOS reads its own photos; when that fails, FFmpeg gets its turn.
  {
    platform: "darwin",
    kind: "photo",
    tools: tools("system"),
    fails: ["sips"],
    ran: ["sips", "ffmpeg"],
    converted: true,
  },
  {
    platform: "linux",
    kind: "video",
    tools: tools("system"),
    fails: [],
    ran: ["ffmpeg"],
    converted: true,
  },
  // Scient's own FFmpeg only reads audio, so it is never asked.
  {
    platform: "linux",
    kind: "video",
    tools: tools("scient"),
    fails: [],
    ran: [],
    converted: false,
  },
  {
    platform: "darwin",
    kind: "voice",
    tools: Option.none<MediaToolPaths>(),
    fails: [],
    ran: [],
    converted: false,
  },
] as const)("$platform converts a $kind with $ran", (row) =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-wa-media-"))),
      (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
    );
    const ran: string[] = [];
    const convert = yield* makeOutgoingMedia(async (command, args) => {
      const name = NodePath.basename(command);
      ran.push(name);
      if ((row.fails as readonly string[]).includes(name)) throw new Error("can't read it");
      NodeFS.writeFileSync(args.find((arg) => arg.includes("converted")) ?? "", "converted");
      return { stdout: "", stderr: "" };
    });
    const target = yield* convert(row.kind, NodePath.join(dir, "file"), dir);
    expect(ran).toEqual(row.ran);
    expect(target !== undefined && NodeFS.existsSync(target)).toBe(row.converted);
  }).pipe(
    Effect.scoped,
    Effect.provideService(HostProcess.Platform, row.platform),
    Effect.provide(
      Layer.merge(
        NodeServices.layer,
        Layer.succeed(MediaTools, {
          installable: true,
          current: Effect.succeed(row.tools),
          ensure: Effect.never,
        }),
      ),
    ),
  ),
);
