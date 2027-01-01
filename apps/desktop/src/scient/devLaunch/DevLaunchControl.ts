// oxlint-disable effecttsgo/node-builtin-import -- The controller talks to this channel over a local socket or named pipe.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";

/**
 * Open the dev-control channel only with both a controller address and one-launch token.
 * Ordinary/packaged launches lack that authority; quit through normal before-quit shutdown.
 */
const DEV_LAUNCH_CONTROL_ENV = "SCIENT_DEV_LAUNCH_CONTROL";
const DEV_LAUNCH_TOKEN_ENV = "SCIENT_DEV_LAUNCH_TOKEN";

const MAX_REQUEST_BYTES = 4 * 1024;
const REQUEST_TIMEOUT_MS = 5_000;

export interface DevLaunchControlConfig {
  readonly address: string;
  readonly token: string;
}

export type DevLaunchControlRequestType = "status" | "activate" | "quit";

export type DevLaunchControlResponse =
  | { readonly ok: true; readonly ready: boolean }
  | { readonly ok: false; readonly error: "invalid-request" | "unauthorized" };

export function readDevLaunchControlConfig(
  env: Readonly<Record<string, string | undefined>>,
): DevLaunchControlConfig | null {
  const address = env[DEV_LAUNCH_CONTROL_ENV]?.trim();
  const token = env[DEV_LAUNCH_TOKEN_ENV]?.trim();
  if (!address || !token || token.length < 32) return null;
  return { address, token };
}

function tokenMatches(expected: string, received: unknown): boolean {
  if (typeof received !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
}

function parseRequest(
  line: string,
  token: string,
): DevLaunchControlRequestType | DevLaunchControlResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, error: "invalid-request" };
  }
  if (typeof parsed !== "object" || parsed === null) return { ok: false, error: "invalid-request" };
  const request = parsed as { readonly token?: unknown; readonly type?: unknown };
  if (!tokenMatches(token, request.token)) return { ok: false, error: "unauthorized" };
  return request.type === "status" || request.type === "activate" || request.type === "quit"
    ? request.type
    : { ok: false, error: "invalid-request" };
}

export async function startDevLaunchControlServer(input: {
  readonly config: DevLaunchControlConfig;
  readonly isReady: () => boolean;
  readonly activate: () => void;
  readonly quit: () => void;
}): Promise<{ readonly close: () => Promise<void> }> {
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeNet.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
    let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const request = parseRequest(buffer.slice(0, newline), input.config.token);
      const respond = (response: DevLaunchControlResponse) =>
        socket.end(`${JSON.stringify(response)}\n`);
      if (typeof request !== "string") {
        respond(request);
        return;
      }
      if (request === "activate") input.activate();
      // Answer first: quitting closes this server.
      respond({ ok: true, ready: input.isReady() });
      if (request === "quit") input.quit();
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
  });

  // A Unix socket left by a crashed launch would block listen; the controller
  // gives every launch a fresh path inside its private runtime directory.
  const isNamedPipe = input.config.address.startsWith("\\\\.\\pipe\\");
  if (!isNamedPipe) await NodeFSP.rm(input.config.address, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.config.address, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  if (!isNamedPipe) await NodeFSP.chmod(input.config.address, 0o600);

  return {
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

class DevLaunchControlStartError extends Schema.TaggedError<DevLaunchControlStartError>()(
  "DevLaunchControlStartError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The development launch control channel could not start.";
  }
}

const readyRendererIds = new Set<number>();

/** Called beside DesktopAppActivation.setRendererReady for each app window. */
export function noteDevLaunchRendererReady(ready: boolean, senderId: number | undefined): void {
  if (senderId === undefined) return;
  if (ready) readyRendererIds.add(senderId);
  else readyRendererIds.delete(senderId);
}

export const start = Effect.gen(function* () {
  const config = readDevLaunchControlConfig(yield* HostProcess.Environment);
  if (config === null) return;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const runSync = Effect.runSyncWith(context);
  // A closed window's renderer never reports not ready; only live app windows count.
  const isRendererReady = () =>
    runSync(electronWindow.appWindows).some((window) =>
      readyRendererIds.has(window.webContents.id),
    );
  yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        startDevLaunchControlServer({
          config,
          isReady: isRendererReady,
          activate: () => void runPromise(desktopWindow.activate.pipe(Effect.ignoreCause)),
          quit: () => void runPromise(electronApp.quit),
        }),
      catch: (cause) => new DevLaunchControlStartError({ cause }),
    }),
    (server) => Effect.promise(() => server.close()),
  ).pipe(
    Effect.tap(() => Effect.logInfo("development launch control ready")),
    Effect.catchCause((cause) =>
      Effect.logWarning("development launch control unavailable", { cause }),
    ),
  );
});
