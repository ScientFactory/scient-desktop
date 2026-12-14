import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { enabledByDefault, readLinuxTrayHost } from "./DesktopBackgroundDefault.ts";

/** What each command does: prints its stdout, is not installed, or never answers. */
type Answer = string | "missing" | "hangs";

const spawnerAnswering = (answers: Readonly<Record<string, Answer>>, ran: Array<string> = []) =>
  ChildProcessSpawner.make((command) => {
    // A piped command has no single name; these queries are standard commands.
    const name = command._tag === "StandardCommand" ? command.command : "";
    ran.push(name);
    const answer = answers[name] ?? "missing";
    if (answer === "hangs") return Effect.never;
    if (answer === "missing")
      return Effect.fail(
        PlatformError.systemError({ _tag: "NotFound", module: "ChildProcess", method: "spawn" }),
      );
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(answer)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

const read = (answers: Readonly<Record<string, Answer>>, ran?: Array<string>) =>
  readLinuxTrayHost.pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawnerAnswering(answers, ran)),
  );

describe("readLinuxTrayHost", () => {
  it.effect("reads whether a status notifier host is registered", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* read({ gdbus: "(<true>,)\n" }));
      const ran: Array<string> = [];
      assert.isFalse(yield* read({ gdbus: "(<false>,)\n", "dbus-send": "boolean true" }, ran));
      // gdbus answered, so dbus-send is not asked.
      assert.deepEqual(ran, ["gdbus"]);
    }),
  );

  it.effect("asks dbus-send where gdbus is missing", () =>
    Effect.gen(function* () {
      const reply =
        "method return time=1 sender=:1.9 -> destination=:1.80\n   variant       boolean true\n";
      assert.isTrue(yield* read({ gdbus: "missing", "dbus-send": reply }));
    }),
  );

  // Stock GNOME runs no watcher: the call fails with nothing on stdout.
  it.effect("counts no watcher, and no D-Bus tools, as no tray area", () =>
    Effect.gen(function* () {
      assert.isFalse(yield* read({ gdbus: "", "dbus-send": "" }));
      assert.isFalse(yield* read({}));
    }),
  );

  it.effect("gives up after two seconds rather than hold startup", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(read({ gdbus: "hangs" }));
      yield* TestClock.adjust("2 seconds");
      assert.isFalse(yield* Fiber.join(fiber));
    }),
  );
});

describe("enabledByDefault", () => {
  it("is on for macOS and Windows, and on Linux only with a tray area", () => {
    assert.isTrue(enabledByDefault("darwin", false));
    assert.isTrue(enabledByDefault("win32", false));
    assert.isTrue(enabledByDefault("linux", true));
    assert.isFalse(enabledByDefault("linux", false));
    assert.isFalse(enabledByDefault("freebsd", true));
  });
});
