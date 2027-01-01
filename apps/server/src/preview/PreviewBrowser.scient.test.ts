import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as PreviewBrowser from "./PreviewBrowser.ts";

// NTFS cannot enforce POSIX modes; choose the host platform.
const hostPlatform: NodeJS.Platform =
  HostProcess.Platform.defaultValue() === "win32" ? "win32" : "linux";
const executableName =
  hostPlatform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";

/** A machine that ran the older release, now pinned to a newer one. */
const makeUpdatedHarness = Effect.fn("test.makeUpdatedPreviewBrowser")(function* (options: {
  /** `hang` never answers; `corrupt` answers with bytes that fail the hash. */
  readonly download: "hang" | "corrupt";
  readonly backgroundUpdateAfter?: Duration.Input;
  /** False: the older release is installed later, with `installPrevious`. */
  readonly previousInstalled?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-preview-browser-update-" });
  const installRoot = path.join(baseDir, "tools", "chrome-headless-shell", "fixture");
  const previous = path.join(installRoot, "1.0.0", executableName);
  const installPrevious = Effect.gen(function* () {
    yield* fs.makeDirectory(path.dirname(previous), { recursive: true });
    yield* fs.writeFileString(previous, "#!/bin/sh\n");
    yield* fs.chmod(previous, 0o755);
  });
  if (options.previousInstalled !== false) yield* installPrevious;
  const requests: Array<string> = [];
  const browser = yield* PreviewBrowser.makePreviewBrowser({
    baseDir,
    release: {
      version: "2.0.0",
      platform: "fixture",
      url: "https://storage.googleapis.com/chrome-headless-shell-fixture.zip",
      bytes: 4,
      sha256: "0".repeat(64),
    },
    wait: "1 hour",
    ...(options.backgroundUpdateAfter === undefined
      ? {}
      : { backgroundUpdateAfter: options.backgroundUpdateAfter }),
  }).pipe(
    Effect.provideService(HostProcess.Platform, hostPlatform),
    Effect.provideService(HostProcess.Architecture, "x64"),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          requests.push(request.url);
          if (options.download === "hang") return Effect.never;
          const response = HttpClientResponse.fromWeb(request, new Response(null));
          return Effect.succeed(
            Object.defineProperty(response, "stream", { value: Stream.make(Buffer.from("bad!")) }),
          );
        }),
      ),
    ),
  );
  return { browser, previous, requests, installPrevious };
});

it.layer(NodeServices.layer)("PreviewBrowser updates (Scient)", (it) => {
  it.effect("keeps serving the installed release while the pinned one downloads", () =>
    Effect.gen(function* () {
      const { browser, previous, requests } = yield* makeUpdatedHarness({ download: "hang" });

      // The wait for an install is an hour here: only the older release can answer at once.
      expect(yield* browser.executable).toBe(previous);
      expect(yield* browser.executable).toBe(previous);
      // One download runs behind both answers.
      yield* Effect.promise(() => expect.poll(() => requests.length).toBe(1));
    }),
  );

  it.effect("keeps the installed release when the update fails", () =>
    Effect.gen(function* () {
      const { browser, previous, installPrevious } = yield* makeUpdatedHarness({
        download: "corrupt",
        previousInstalled: false,
      });
      // With nothing else installed, the failed download is the answer.
      expect((yield* Effect.flip(browser.executable))._tag).toBe("PreviewBrowserInstallError");

      // With an older release installed, a failed update leaves it in use.
      yield* installPrevious;
      expect(yield* browser.executable).toBe(previous);
    }),
  );

  it.effect("starts the update by itself after idle time, before any task opens a page", () =>
    Effect.gen(function* () {
      const { requests } = yield* makeUpdatedHarness({
        download: "hang",
        backgroundUpdateAfter: "2 minutes",
      });

      yield* TestClock.adjust("1 minute");
      expect(requests).toHaveLength(0);
      yield* TestClock.adjust("1 minute");
      yield* Effect.promise(() => expect.poll(() => requests.length).toBe(1));
    }),
  );
});
