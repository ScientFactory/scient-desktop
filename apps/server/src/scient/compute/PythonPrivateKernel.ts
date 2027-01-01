// oxlint-disable effecttsgo/node-builtin-import -- installs into Scient's own folder, never the person's.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

import { ComputeRuntimeError } from "@scientfactory/compute";
import type { ExecutionProcessPort } from "@scientfactory/execution";
import {
  runtimeFilesystem,
  tryAcquireManagedRuntimeMutationLock,
  type ManagedRuntimeMutationLock,
} from "@scientfactory/provider-runtime";
import * as Effect from "effect/Effect";

import { markComputeFailure } from "../../telemetry/ComputeFailures.ts";
import { isInstallerNetworkFailure } from "../../telemetry/PackageInstallAnalytics.ts";
import { privateKernelDirectory } from "./KernelSpecs.ts";
import {
  managedPythonProvisioningEnvironment,
  runOwnedProcess,
} from "./ManagedPythonProvisioner.ts";

function kernelError(message: string, cause?: unknown): ComputeRuntimeError {
  return new ComputeRuntimeError({
    operation: "prepare",
    message: message.slice(0, 4096),
    ...(cause === undefined ? {} : { cause }),
  });
}

/** What the private kernel's starter imports; a folder without them cannot start a kernel. */
const KERNEL_FILES = [
  NodePath.join("ipykernel", "__init__.py"),
  NodePath.join("ipykernel", "kernelapp.py"),
];

const kernelPresent = (directory: string) =>
  Promise.all(
    KERNEL_FILES.map((file) =>
      NodeFSP.stat(NodePath.join(directory, file)).then(
        (info) => info.isFile(),
        () => false,
      ),
    ),
  ).then((present) => present.every(Boolean));

const PUBLICATION_ATTEMPTS = 600;
const PUBLICATION_RETRY_MS = 50;
/** Per move, of which there are at most three, so they end before another server stops waiting. */
const PUBLICATION_MOVE_BUDGET_MS = 8_000;

/** One folder per interpreter and version, since compiled packages are built for one. */
export function makePythonPrivateKernels(input: {
  readonly computeDir: string;
  readonly processes: ExecutionProcessPort;
  readonly environment: Readonly<Record<string, string>>;
  readonly uv: (signal: AbortSignal) => Promise<string>;
  /** Takes the lock servers publish a kernel folder under; undefined while another holds it. */
  readonly tryLock?: (lockPath: string) => Promise<ManagedRuntimeMutationLock | undefined>;
  /** Moves folders, waiting out the brief locks Windows takes on files uv just wrote. */
  readonly filesystem?: Pick<typeof runtimeFilesystem, "rename">;
}) {
  const installing = new Map<string, Promise<void>>();
  const tryLock = input.tryLock ?? tryAcquireManagedRuntimeMutationLock;
  const { rename } = input.filesystem ?? runtimeFilesystem;

  // Publishing takes milliseconds; a lock left by a server that exited is reclaimed at once.
  const lockPublication = async (directory: string, signal: AbortSignal) => {
    for (let attempt = 0; attempt < PUBLICATION_ATTEMPTS; attempt += 1) {
      const held = await tryLock(`${directory}.lock`);
      if (held !== undefined) return held;
      await NodeTimersPromises.setTimeout(PUBLICATION_RETRY_MS, undefined, { signal });
    }
    throw new Error("Another Scient server is still adding this kernel. Try again.");
  };

  const install = async (executable: string, directory: string, signal: AbortSignal) => {
    const staging = `${directory}.new-${NodeCrypto.randomUUID()}`;
    await NodeFSP.mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      const { UV_MANAGED_PYTHON: _ignored, ...environment } = managedPythonProvisioningEnvironment(
        input.environment,
        {
          targetRoot: staging,
          projectRoot: staging,
          cacheRoot: NodePath.join(input.computeDir, "cache", "python"),
        },
      );
      await Effect.runPromise(
        runOwnedProcess(input.processes, {
          runId: `scient-python-kernel-${NodeCrypto.randomUUID()}`,
          executable: await input.uv(signal),
          args: [
            "pip",
            "install",
            "--python",
            executable,
            "--target",
            staging,
            "--no-config",
            "--no-progress",
            "--system-certs",
            "--color",
            "never",
            "ipykernel",
          ],
          cwd: staging,
          environment,
        }),
        { signal },
      );
      // Other servers share this folder: publish under its lock, keeping a kernel one finished first.
      const held = await lockPublication(directory, signal);
      try {
        if (await kernelPresent(directory)) return;
        // A lock taken over no longer keeps others out, so nothing here may be moved.
        held.signal.throwIfAborted();
        // On Windows a folder cannot be renamed while any file in it is open, and antivirus
        // scanning reads the files uv just wrote, so each move retries through that.
        const windowsRetryBudgetMs = PUBLICATION_MOVE_BUDGET_MS;
        const moving = { signal: AbortSignal.any([signal, held.signal]), windowsRetryBudgetMs };
        const previous = `${directory}.previous-${NodeCrypto.randomUUID()}`;
        const replaced = await rename(directory, previous, moving).then(
          () => true,
          (cause: NodeJS.ErrnoException) => {
            if (cause.code !== "ENOENT") throw cause;
            return false;
          },
        );
        await rename(staging, directory, moving).catch(async (cause: unknown) => {
          if (replaced)
            await rename(previous, directory, { windowsRetryBudgetMs }).catch(() => undefined);
          throw cause;
        });
        if (replaced)
          await NodeFSP.rm(previous, { recursive: true, force: true }).catch(() => undefined);
      } finally {
        await held.release();
      }
    } finally {
      await NodeFSP.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  /** The folder that holds this Python's kernel, added the first time it is needed. */
  const ensure = (executable: string, realExecutable: string, version: string) => {
    const directory = privateKernelDirectory(input.computeDir, "python", realExecutable, version);
    return Effect.tryPromise({
      try: async (signal) => {
        if (await kernelPresent(directory)) return directory;
        const pending =
          installing.get(directory) ??
          install(executable, directory, signal).finally(() => installing.delete(directory));
        installing.set(directory, pending);
        await pending;
        return directory;
      },
      catch: (cause) => {
        const detail = cause instanceof Error ? cause.message : String(cause);
        // Adding the kernel is Scient's own step, whoever's Python it is for.
        return markComputeFailure(
          kernelError(`Scient could not add a kernel for this Python: ${detail}`, cause),
          {
            problem: "kernel-install",
            attribution: isInstallerNetworkFailure(detail)
              ? { failureOwner: "external", failureCategory: "network" }
              : { failureOwner: "scient", failureCategory: "installer-unavailable" },
          },
        );
      },
    });
  };

  return { ensure };
}

export type PythonPrivateKernels = ReturnType<typeof makePythonPrivateKernels>;
