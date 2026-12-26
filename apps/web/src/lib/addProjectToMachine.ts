import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectCloneSnapshot } from "@t3tools/contracts/projectClone";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { ProjectWriteFileInput } from "@t3tools/contracts/project";
import { type M, getMessages, msg, plural, part, type Msg } from "gt-react";
import { create } from "zustand";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { suggestAppAccessForRemote } from "../components/sourceControlAppAccessToast";
import { environmentProjectClonesAtom } from "../state/projectClones";
import { projectEnvironment } from "../state/projects";
import { sourceControlEnvironment } from "../state/sourceControl";

/** Matches the server's read cap: a larger file would arrive truncated. */
export const COPYABLE_FILE_MAX_BYTES = 1024 * 1024;
// A connected destination can still use the original write limit.
const isWritableFilePath = Schema.is(
  ProjectWriteFileInput.fields.relativePath.check(Schema.isMaxLength(512)),
);

/** The server lists at most this many ignored files, so one pick never exceeded it. */
export const COPIED_FILES_MAX_COUNT = 200;

function isCopyRelativePath(path: string): boolean {
  return (
    isWritableFilePath(path) &&
    path.trim() === path &&
    !/[:\\]/u.test(path) &&
    Array.from(path).every((character) => {
      const code = character.charCodeAt(0);
      return code > 31 && code !== 127;
    }) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

// SCIENT-FORK:START — cross-machine file transfer always requires an explicit selection.
/** Ignored files can hold credentials; none are selected on the user's behalf. */
export function isDefaultCopiedFile(_path: string): boolean {
  return false;
}
// SCIENT-FORK:END

/**
 * A complete read decodes a leading UTF-8 BOM away; it is the only way the text can come out
 * exactly 3 bytes shorter than the bytes read, since decoding is strict.
 */
export function withDecodedBom(read: {
  readonly contents: string;
  readonly byteLength: number;
}): string {
  const missingBytes = read.byteLength - new TextEncoder().encode(read.contents).length;
  return missingBytes === 3 ? `\uFEFF${read.contents}` : read.contents;
}

export interface AddProjectToMachineInput {
  readonly source: { readonly environmentId: EnvironmentId; readonly cwd: string };
  /** Where the source project sits below its repository root, or "". */
  readonly subdirectory: string;
  readonly target: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly projectId: ProjectId;
  readonly title: string;
  readonly remoteUrl: string;
  readonly destinationPath: string;
  readonly files: ReadonlyArray<string>;
  /** Both servers carry exact bytes. Otherwise only text files copy. */
  readonly base64: boolean;
}

function failureMessage(result: Parameters<typeof squashAtomCommandFailure>[0], m: M): string {
  const error = squashAtomCommandFailure(result);
  return thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
}

/**
 * Resolves when the clone finishes, or null once it is removed. A failed or
 * cancelled clone keeps waiting, since the composer offers a retry.
 */
function waitForClone(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  stopOnFailure: boolean,
  earlierStart: string | undefined,
) {
  return new Promise<ProjectCloneSnapshot | null>((resolve) => {
    const atom = environmentProjectClonesAtom(environmentId);
    let seen = false;
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    const check = (clones: ReadonlyArray<ProjectCloneSnapshot>) => {
      if (settled) return;
      const clone = clones.find(
        (candidate) => candidate.projectId === projectId && candidate.startedAt !== earlierStart,
      );
      if (clone) seen = true;
      const result =
        clone?.phase === "done" || (stopOnFailure && clone && clone.phase !== "running")
          ? clone
          : !clone && seen
            ? null
            : undefined;
      if (result === undefined) return;
      settled = true;
      unsubscribe?.();
      resolve(result);
    };
    unsubscribe = appAtomRegistry.subscribe(atom, check);
    if (settled) unsubscribe();
    else check(appAtomRegistry.get(atom));
  });
}

export type ProjectFileCopy =
  | { readonly phase: "copying" }
  | {
      readonly phase: "failed";
      /** A `msg()`, resolved where it is shown so it follows the UI language. */
      readonly title: string | Msg;
      readonly failures: ReadonlyArray<string>;
    };

/** Ignored-file copies still owed to a cloned project, keyed by its scoped project key. */
const useFileCopies = create<{ copies: Readonly<Record<string, ProjectFileCopy>> }>(() => ({
  copies: {},
}));

function setFileCopy(key: string, copy: ProjectFileCopy | null) {
  useFileCopies.setState(({ copies }) => {
    const { [key]: _previous, ...rest } = copies;
    return { copies: copy === null ? rest : { ...rest, [key]: copy } };
  });
}

/** The composer holds sends until the copy lands, and shows a failed copy until dismissed. */
export function useProjectFileCopy(ref: ScopedProjectRef | null): ProjectFileCopy | null {
  return useFileCopies((state) => (ref ? (state.copies[scopedProjectKey(ref)] ?? null) : null));
}

export function dismissProjectFileCopy(ref: ScopedProjectRef) {
  setFileCopy(scopedProjectKey(ref), null);
}

/**
 * Clones onto another machine and relays ignored files through this client.
 * A handoff waits for setup to finish before it uses the project.
 */
export async function addProjectToMachine(
  input: AddProjectToMachineInput,
  options?: { readonly waitUntilReady: true },
): Promise<ProjectId> {
  const subdirectory = input.subdirectory;
  const files = [...input.files];
  if (
    files.length > 0 &&
    ((subdirectory !== "" && !isCopyRelativePath(subdirectory)) ||
      files.some(
        (path) =>
          !isCopyRelativePath(path) ||
          !isWritableFilePath(subdirectory ? `${subdirectory}/${path}` : path),
      ))
  ) {
    throw new Error(
      (await getMessages())(
        msg("Files to copy must stay inside the selected workspace and repository."),
      ),
    );
  }
  const { base64 } = input;
  const encoding = base64 ? ({ encoding: "base64" } as const) : {};
  // Read first, so the copy reflects the files as they were when the user asked.
  const reads = await Promise.all(
    files.map(async (relativePath) => {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({
          environmentId: input.source.environmentId,
          input: { cwd: input.source.cwd, relativePath, ...encoding },
        }),
        { label: "Read file to copy", reportFailure: false, refresh: true },
      );
      const m = await getMessages();
      if (result._tag === "Failure")
        throw new Error(`${relativePath}: ${failureMessage(result, m)}`);
      if (result.value.exists === false)
        throw new Error(m(msg`${{ path: relativePath }}: File no longer exists.`));
      if (result.value.outsideWorkspace)
        throw new Error(m(msg`${{ path: relativePath }}: File is outside the selected workspace.`));
      if (result.value.relativePath !== relativePath)
        throw new Error(m(msg`${{ path: relativePath }}: The source file path changed.`));
      if (result.value.truncated || result.value.byteLength > COPYABLE_FILE_MAX_BYTES)
        throw new Error(m(msg`${{ path: relativePath }}: Too large to copy.`));
      const contents = base64 ? result.value.contents : withDecodedBom(result.value);
      const bytes = base64
        ? Uint8Array.from(atob(contents), (character) => character.charCodeAt(0))
        : new TextEncoder().encode(contents);
      // The server decodes non-fatally but hashes original bytes. A size check
      // alone misses equally sized UTF-8 replacement characters. A BOM the read
      // decoded away is restored first; any other change to the bytes is refused.
      if (
        bytes.byteLength !== result.value.byteLength ||
        (!base64 && bytes.includes(0)) ||
        `sha256:${bytesToHex(sha256(bytes))}` !== result.value.revision
      ) {
        throw new Error(
          m(msg`${{ path: relativePath }}: Cannot copy without changing the original bytes.`),
        );
      }
      return { relativePath, contents };
    }),
  );

  const requestedRef = { environmentId: input.target.environmentId, projectId: input.projectId };
  const requestedKey = scopedProjectKey(requestedRef);
  if (reads.length > 0) setFileCopy(requestedKey, { phase: "copying" });
  // A reused project's earlier clone can still be listed when the start reply arrives.
  const earlierClones = appAtomRegistry.get(
    environmentProjectClonesAtom(input.target.environmentId),
  );
  const started = await runAtomCommand(
    appAtomRegistry,
    sourceControlEnvironment.startProjectClone,
    {
      environmentId: input.target.environmentId,
      input: {
        projectId: input.projectId,
        title: input.title,
        createdAt: new Date().toISOString(),
        remoteUrl: input.remoteUrl,
        destinationPath: input.destinationPath,
        ...(subdirectory ? { subdirectory } : {}),
      },
    },
    { label: "Add project to machine", reportFailure: false },
  );
  if (started._tag === "Failure") {
    setFileCopy(requestedKey, null);
    throw new Error(failureMessage(started, await getMessages()));
  }
  // The server clones for the existing project when one already owns the empty destination.
  const { projectId } = started.value;
  const earlierStart = earlierClones.find((clone) => clone.projectId === projectId)?.startedAt;
  const targetRef = { environmentId: input.target.environmentId, projectId };
  const copyKey = scopedProjectKey(targetRef);
  if (projectId !== input.projectId) {
    if (reads.length > 0) {
      setFileCopy(copyKey, { phase: "copying" });
      setFileCopy(requestedKey, null);
    }
  }
  void suggestAppAccessForRemote(input.target.environmentId, input.remoteUrl);
  if (reads.length === 0 && !options) return projectId;

  const finish = async () => {
    const clone = await waitForClone(
      input.target.environmentId,
      projectId,
      options !== undefined,
      earlierStart,
    );
    if (clone?.phase !== "done") {
      setFileCopy(copyKey, null);
      if (options)
        throw new Error(clone?.error ?? (await getMessages())(msg("Could not start the clone.")));
      return;
    }
    const failed: Array<string> = [];
    for (const read of reads) {
      const { contents } = read;
      const write = (cwd: string, relativePath: string) =>
        runAtomCommand(
          appAtomRegistry,
          projectEnvironment.writeFile,
          {
            environmentId: input.target.environmentId,
            input: { cwd, relativePath, contents, createOnly: true, ...encoding },
          },
          { label: "Copy file to machine", reportFailure: false },
        );
      const { cwd } = started.value;
      let written = await write(subdirectory ? `${cwd}/${subdirectory}` : cwd, read.relativePath);
      // The project stays at the repository root when the clone lacks the subdirectory.
      if (written._tag === "Failure" && subdirectory) {
        const atRoot = await write(cwd, `${subdirectory}/${read.relativePath}`);
        if (atRoot._tag === "Success") written = atRoot;
      }
      if (written._tag === "Failure")
        failed.push(`${read.relativePath}: ${failureMessage(written, await getMessages())}`);
    }
    setFileCopy(
      copyKey,
      failed.length === 0
        ? null
        : {
            phase: "failed",
            title: msg`Could not copy ${plural(
              { count: failed.length },
              {
                one: part`${{ count: failed.length }} file`,
                other: part`${{ count: failed.length }} files`,
              },
            )} to ${{ target: input.target.label }}`,
            failures: failed,
          },
    );
    if (options && failed.length > 0) throw new Error(failed.join("\n"));
  };
  if (options) await finish();
  else
    void finish().catch(async () => {
      const m = await getMessages();
      setFileCopy(copyKey, {
        phase: "failed",
        title: msg`Could not finish copying files to ${{ target: input.target.label }}`,
        failures: [
          m(msg("The file transfer was interrupted. Check the destination before sending.")),
        ],
      });
    });
  return projectId;
}
