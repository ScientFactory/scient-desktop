/** Managed folders use the configured Scratch root or the named project location.
 * Each Scratch thread gets its own folder; Scient projects use the standard project initializer.
 * @module ManagedProjectFolders
 */
import { CommandId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { GitCommandError } from "@t3tools/contracts/git";
import type { ProjectScript } from "@t3tools/contracts/project";
import { foldLatinDiacritics, newProjectFolderName } from "@t3tools/shared/path";
// SCIENT-FORK:START — product admission policy.
import { stageScratch, publishProject, verifyProjectFiles } from "./ProjectTransfer.ts";
import { stageProjectZip } from "./ProjectZip.ts";
import { initializeScientProject } from "@scientfactory/project-init";
import { isScientProjectName } from "@t3tools/shared/path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
// SCIENT-FORK:END
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProjectService from "./ProjectService.ts";
// SCIENT-FORK:START — configured Scratch filesystem authority.
import {
  isGitMissing,
  isConfiguredScratchRootOutsideGit,
} from "../scient/projectScope/scratchWorkspace.ts";
// SCIENT-FORK:END

export class ScratchUnavailableError extends Schema.TaggedError<ScratchUnavailableError>()(
  "ScratchUnavailableError",
  {
    baseDir: Schema.String,
    repositoryRoot: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.repositoryRoot === undefined) {
      return "Threads without a project are not available on this environment.";
    }
    return `Threads without a project are off because the Scient data folder ${this.baseDir} is inside the Git repository ${this.repositoryRoot}. If that repository was created by mistake, move ${this.repositoryRoot}/.git out of the way; otherwise point SCIENT_NEXT_HOME (or --base-dir) at a folder outside it. Then restart Scient.`;
  }
}

export class ScratchFolderError extends Schema.TaggedError<ScratchFolderError>()(
  "ScratchFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the folder for threads without a project.";
  }
}

export class ScratchProjectError extends Schema.TaggedError<ScratchProjectError>()(
  "ScratchProjectError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project for threads without a project.";
  }
}

// SCIENT-FORK: No project folders live at ServerConfig.scratchWorkspaceRoot.

// The receipt of this command is what identifies the No project after its folder moved.
const scratchProjectCommandId = (projectId: string) =>
  CommandId.make(`scratch-project:${projectId}`);

export type ScratchError = ScratchUnavailableError | ScratchFolderError | ScratchProjectError;

// The spawner checks cwd before spawning, so NotFound from spawn itself means a missing executable.
const isMissingExecutable = (cause: unknown) =>
  PlatformError.isPlatformError(cause) &&
  cause.reason._tag === "NotFound" &&
  cause.reason.method === "spawn";

const isGitCommandError = Schema.is(GitCommandError);

export class NamedProjectFolderError extends Schema.TaggedError<NamedProjectFolderError>()(
  "NamedProjectFolderError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return isGitCommandError(this.cause) && isMissingExecutable(this.cause.cause)
      ? "Git isn't installed on this machine. Install Git to create a project."
      : "Failed to create the project folder.";
  }
}

export class NamedProjectCreateError extends Schema.TaggedError<NamedProjectCreateError>()(
  "NamedProjectCreateError",
  {
    workspaceRoot: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to create the project.";
  }
}

// SCIENT-FORK:START — name-only project admission error.
export class NamedProjectUnavailableError extends Schema.TaggedError<NamedProjectUnavailableError>()(
  "NamedProjectUnavailableError",
  {},
) {
  override get message(): string {
    return "Starting a project from just a name is not available on this environment.";
  }
}

// SCIENT-FORK:END

export class ScientProjectStartError extends Schema.TaggedError<ScientProjectStartError>()(
  "ScientProjectStartError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}
export type NamedProjectError =
  | ScientProjectStartError
  | NamedProjectFolderError
  | NamedProjectCreateError
  // SCIENT-FORK:START — expose the product admission refusal.
  | NamedProjectUnavailableError;
// SCIENT-FORK:END

export class ManagedProjectFolders extends Context.Service<
  ManagedProjectFolders,
  {
    readonly scratchRoot: Effect.Effect<Option.Option<string>>;
    /** Like scratchRoot, but waits out failed Git checks until Git answers. */
    readonly settledScratchRoot: Effect.Effect<Option.Option<string>>;
    /**
     * Points the No project and its threads at today's scratch folder when the data folder was
     * moved or renamed, even if a symlink keeps the old path working. Settles once per process; a
     * failed move, or one waiting for Scratch to be available, is tried again by the next caller.
     */
    readonly relocateScratchProject: Effect.Effect<void>;
    readonly ensureScratchProject: Effect.Effect<{ readonly projectId: ProjectId }, ScratchError>;
    readonly isScratchProject: (projectId: ProjectId) => Effect.Effect<boolean>;
    readonly folderForThread: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<Option.Option<string>, ScratchFolderError>;
    readonly namedProjectsRoot: string;
    /** Publishes prepared Scient folders before registration. Never removes a published project. */
    readonly createNamedProject: (
      input: {
        readonly name: string;
        readonly parentDirectory?: string;
        readonly zipPath?: string;
        readonly startingPoint?: "blank" | "study" | "research";
        readonly scripts?: readonly ProjectScript[];
      },
      scratchSource?: string,
    ) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly workspaceRoot: string;
        readonly commitError?: string;
      },
      NamedProjectError
    >;
  }
>()("t3/project/ManagedProjectFolders") {}

const folderWords = (text: string) =>
  foldLatinDiacritics(text)
    .toLowerCase()
    .replace(/['‘’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/, "");

const ICON_BACKGROUNDS = [
  "#dc2626",
  "#ea580c",
  "#d97706",
  "#16a34a",
  "#059669",
  "#0d9488",
  "#0891b2",
  "#0284c7",
  "#2563eb",
  "#4f46e5",
  "#7c3aed",
  "#9333ea",
  "#c026d3",
  "#db2777",
  "#e11d48",
] as const;

const MAX_NAMED_FOLDER_ATTEMPTS = 100;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ProjectFaviconResolver finds assets/icon.svg on every clone.
function namedProjectIconSvg(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const initials =
    words
      .slice(0, 2)
      .map((word) => Array.from(word)[0] ?? "")
      .join("")
      .toUpperCase() ||
    Array.from(name.trim())[0] ||
    "?";
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  const background = ICON_BACKGROUNDS[hash % ICON_BACKGROUNDS.length];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`,
    `  <rect width="64" height="64" rx="14" fill="${background}"/>`,
    `  <text x="32" y="32" dy="0.35em" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${initials.length > 1 ? 26 : 32}" font-weight="600" fill="#ffffff">${escapeXml(initials)}</text>`,
    `</svg>`,
    "",
  ].join("\n");
}

function namedProjectReadme(name: string): string {
  return [
    `<img src="assets/icon.svg" width="64" height="64" alt="">`,
    "",
    `# ${name}`,
    "",
    "Created in [Scient](https://github.com/ScientFactory/Scient).",
    "",
  ].join("\n");
}

function describeCommitFailure(stderr: string): string {
  if (/identity unknown|tell me who you are|no (name|email) was given/i.test(stderr)) {
    return "Git has no name or email on this machine. Set user.name and user.email, then commit.";
  }
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? "Git could not make the first commit.";
}

const settledProbeRetry = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(1))),
  ),
);

interface FolderOptions {
  readonly namedProjectsEnabled: boolean;
  readonly scientProjects?: boolean;
}
const make = Effect.fnUntraced(function* (options: FolderOptions) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const projects = yield* ProjectService.ProjectService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const random = yield* SecureRandom.SecureRandom;

  // Non-recursive mkdir atomically claims a name; racers move on after AlreadyExists.
  const claimFreeFolder = Effect.fnUntraced(function* <E>(
    folderFor: (attempt: number) => Effect.Effect<Option.Option<string>, E>,
    onError: (folder: string, cause: PlatformError.PlatformError) => E,
    isOwned: (folder: string) => Effect.Effect<boolean, E> = () => Effect.succeed(false),
  ) {
    for (let attempt = 1; ; attempt++) {
      const folder = yield* folderFor(attempt);
      if (Option.isNone(folder)) return folder;
      const claimed = yield* fileSystem.makeDirectory(folder.value).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.mapError((cause) => onError(folder.value, cause)),
      );
      if (!claimed) continue;
      const release = fileSystem.remove(folder.value).pipe(Effect.ignoreCause);
      const owned = yield* isOwned(folder.value).pipe(Effect.onError(() => release));
      if (!owned) return folder;
      yield* release;
    }
  });

  // SCIENT-FORK:START — configured Scratch eligibility and revalidation.
  // The same configured root owns advertisement, RPC, MCP and launch allocation.
  // Missing Git uses canonical filesystem evidence; other probe failures stay closed.
  const configuredScratchRoot = ServerConfig.scratchWorkspaceRoot(config, path);
  const scratchParent = path.dirname(configuredScratchRoot);
  const verifyScratchRoot = isConfiguredScratchRootOutsideGit(config).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
  );
  const unavailable = () => new ScratchUnavailableError({ baseDir: scratchParent });
  // Scient re-probes while Scratch is unavailable, so say why once per repository.
  let warnedRepositoryRoot: string | undefined;
  const [probe, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    gitWorkflow.repositoryRoot(scratchParent).pipe(
      Effect.catchIf(isGitMissing, () => Effect.succeed(null)),
      Effect.flatMap(
        (
          repositoryRoot,
        ): Effect.Effect<
          Result.Result<string, ScratchUnavailableError>,
          PlatformError.PlatformError
        > => {
          if (repositoryRoot !== null) {
            const insideRepository = new ScratchUnavailableError({
              baseDir: scratchParent,
              repositoryRoot,
            });
            if (warnedRepositoryRoot === repositoryRoot) {
              return Effect.succeed(Result.fail(insideRepository));
            }
            warnedRepositoryRoot = repositoryRoot;
            return Effect.logWarning(insideRepository.message).pipe(
              Effect.as(Result.fail(insideRepository)),
            );
          }
          if (!SCIENT_DESKTOP_IDENTITY.projectlessThreadsEnabled) {
            return Effect.succeed(Result.fail(unavailable()));
          }
          return verifyScratchRoot.pipe(
            Effect.map((plain) =>
              plain ? Result.succeed(configuredScratchRoot) : Result.fail(unavailable()),
            ),
          );
        },
      ),
    ),
    // A failed git check (say, a timeout on a busy machine) is not an answer; ask again next time.
    (exit) =>
      Exit.isSuccess(exit) && Result.isSuccess(exit.value) ? Duration.infinity : Duration.zero,
  );
  const checkedProbe = (probing: typeof probe) =>
    probing.pipe(
      Effect.filterOrElse(Result.isFailure, (root) =>
        verifyScratchRoot.pipe(Effect.map((plain) => (plain ? root : Result.fail(unavailable())))),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed(Result.fail(unavailable())),
      ),
      Effect.onInterrupt(() => invalidate),
    );
  const scratchProbe = checkedProbe(probe);
  // A symlinked scratch folder lets the No project live at either the link or its target.
  const scratchProjectRoot = (root: string) =>
    fileSystem.realPath(root).pipe(
      Effect.flatMap((target) =>
        target === root
          ? Effect.succeed(root)
          : projects
              .getByWorkspaceRoot(target)
              .pipe(Effect.map((project) => (Option.isSome(project) ? target : root))),
      ),
      Effect.orElseSucceed(() => root),
    );
  const rootFromProbe = (probed: Result.Result<string, ScratchUnavailableError>) =>
    Result.isSuccess(probed)
      ? scratchProjectRoot(probed.success).pipe(Effect.asSome)
      : Effect.succeedNone;
  const scratchRoot = scratchProbe.pipe(Effect.flatMap(rootFromProbe));
  // Waits out failed Git checks until Git answers; a refusal is an answer.
  const settledScratchRoot = checkedProbe(
    probe.pipe(Effect.retry({ schedule: settledProbeRetry })),
  ).pipe(Effect.flatMap(rootFromProbe));

  // SCIENT-FORK:END

  const makeScratchFolder = Effect.fn("ManagedProjectFolders.makeScratchFolder")(
    function* (folder: string) {
      // SCIENT-FORK:START — revalidate before allocating inside Scratch.
      if (!(yield* verifyScratchRoot)) {
        return yield* new ScratchFolderError({
          folder,
          cause: "Scratch must be a canonical plain folder.",
        });
      }
      // SCIENT-FORK:END
      yield* fileSystem.makeDirectory(folder, { recursive: true });
    },
    (effect, folder) =>
      effect.pipe(Effect.mapError((cause) => new ScratchFolderError({ folder, cause }))),
  );

  const isMissing = (folder: string) =>
    fileSystem.stat(folder).pipe(
      Effect.as(false),
      Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound")),
    );

  // A rename can leave a symlink at the old name. A project already at the current folder or its
  // real path is the one scratchProjectRoot uses, so nothing may move onto it.
  const isOldNameOf = Effect.fnUntraced(function* (previousRoot: string, root: string) {
    const target = yield* fileSystem.realPath(root).pipe(Effect.option);
    const previousTarget = yield* fileSystem.realPath(previousRoot).pipe(Effect.option);
    if (Option.isNone(target) || !Option.contains(previousTarget, target.value)) return false;
    const current = yield* projectStore.list({ workspaceRoots: [root, target.value] });
    return current.length === 0;
  });

  /** False when a needed move did not happen and can be tried again. */
  const relocateIfMoved = Effect.fn("ManagedProjectFolders.relocateIfMoved")(
    function* (project: ProjectStore.ProjectRow, root: string) {
      const previousRoot = project.workspaceRoot;
      if (previousRoot === root || path.basename(previousRoot) !== path.basename(root)) return true;
      const receipt = yield* receipts.getProjectByCommandId(
        scratchProjectCommandId(project.projectId),
      );
      if (!Option.exists(receipt, ({ status }) => status === "accepted")) return true;
      const missing = yield* isMissing(previousRoot);
      if (!missing && !(yield* isOldNameOf(previousRoot, root))) return true;
      if (Result.isFailure(yield* scratchProbe)) return false;
      yield* makeScratchFolder(root);
      yield* projects.update({
        commandId: CommandId.make(`scratch-project-relocate:${yield* random.uuidV4()}`),
        projectId: project.projectId,
        workspaceRoot: root,
        ...(missing ? { expectedMissingWorkspaceRoot: previousRoot } : {}),
        moveThreadFolders: true,
      });
      return true;
    },
    // Another project already owns the new folder, so trying again cannot help.
    Effect.catchTags({ ProjectConflictError: () => Effect.succeed(true) }),
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to move the No project to the current data folder.", cause).pipe(
        Effect.as(false),
      ),
    ),
  );

  const [relocateOnce] = yield* Effect.cachedInvalidateWithTTL(
    projectStore.list().pipe(
      Effect.flatMap(Effect.forEach((project) => relocateIfMoved(project, configuredScratchRoot))),
      Effect.map((settled) => settled.every(Boolean)),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to look for a moved No project.", cause).pipe(Effect.as(false)),
      ),
      // An interrupted caller must not leave its interruption cached for the others.
      Effect.uninterruptible,
      Effect.withSpan("ManagedProjectFolders.relocateScratchProject"),
    ),
    // A move that did not happen, remembered as done, would let a second No project in.
    Exit.match({
      onSuccess: (settled) => (settled ? Duration.infinity : Duration.zero),
      onFailure: () => Duration.zero,
    }),
  );
  const relocateScratchProject = Effect.asVoid(relocateOnce);

  const ensureScratchProject: ManagedProjectFolders["Service"]["ensureScratchProject"] = Effect.gen(
    function* () {
      const probedRoot = yield* scratchProbe.pipe(Effect.flatMap(Effect.fromResult));
      yield* makeScratchFolder(probedRoot);
      if (!(yield* relocateOnce)) {
        return yield* new ScratchProjectError({
          workspaceRoot: probedRoot,
          cause: "The existing No project could not be moved to this folder.",
        });
      }
      const workspaceRoot = yield* scratchProjectRoot(probedRoot);
      const id = yield* random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      const bootstrapped = yield* projects
        .bootstrap({
          commandId: scratchProjectCommandId(id),
          projectId: ProjectId.make(id),
          title: "No project",
          workspaceRoot,
        })
        .pipe(
          // bootstrap reads before locking; racing creates return the winner in a conflict.
          Effect.catchTags({
            ProjectConflictError: (conflict) =>
              Effect.succeed({
                project: { id: conflict.conflictingProjectId },
                created: false,
              }),
          }),
          Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })),
        );
      if (bootstrapped.created) {
        // Set once at create, so a user's own icon choice is never overwritten.
        yield* projects
          .update({
            commandId: CommandId.make(`scratch-project-icon:${id}`),
            projectId: bootstrapped.project.id,
            projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
          })
          .pipe(Effect.mapError((cause) => new ScratchProjectError({ workspaceRoot, cause })));
      }
      return { projectId: bootstrapped.project.id };
    },
  );

  const isScratchRoot = (projectId: ProjectId, root: string) =>
    projects.getById(projectId).pipe(
      Effect.map(
        Option.exists((project) => path.resolve(project.workspaceRoot) === path.resolve(root)),
      ),
      Effect.orElseSucceed(() => false),
    );

  const isScratchProject: ManagedProjectFolders["Service"]["isScratchProject"] = (projectId) =>
    scratchRoot.pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(false),
          onSome: (root) => isScratchRoot(projectId, root),
        }),
      ),
    );

  const folderForThread: ManagedProjectFolders["Service"]["folderForThread"] = Effect.fn(
    "ManagedProjectFolders.folderForThread",
  )(function* (input) {
    const root = yield* scratchRoot;
    if (Option.isNone(root)) {
      // SCIENT-FORK:START — never fall back to the shared root when Scratch becomes unsafe.
      if (yield* isScratchRoot(input.projectId, configuredScratchRoot)) {
        return yield* new ScratchFolderError({
          folder: configuredScratchRoot,
          cause: "Scratch is unavailable.",
        });
      }
      // SCIENT-FORK:END
      return Option.none();
    }
    if (!(yield* isScratchRoot(input.projectId, root.value))) return Option.none();
    const date = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
    const words = folderWords(input.text);
    const id = input.threadId.toLowerCase().replace(/[^a-z0-9]/g, "");
    const folderFor = (idPart: string) =>
      path.join(root.value, [date, words, idPart].filter(Boolean).join("-"));
    yield* makeScratchFolder(root.value);
    const fullFolder = folderFor(id);
    return yield* claimFreeFolder(
      (attempt) =>
        attempt === 1
          ? Effect.succeedSome(folderFor(id.slice(-8)))
          : attempt === 2
            ? Effect.succeedSome(fullFolder)
            : random.uuidV4().pipe(
                Effect.map((uuid) => Option.some(`${fullFolder}-${uuid.slice(0, 8)}`)),
                Effect.mapError((cause) => new ScratchFolderError({ folder: fullFolder, cause })),
              ),
      (folder, cause) => new ScratchFolderError({ folder, cause }),
    );
  });

  const namedProjectsRoot = options.scientProjects
    ? path.resolve(yield* HostProcess.HomeDirectory, "Scient Projects")
    : path.resolve(config.baseDir, "projects");

  const claimNamedFolder = Effect.fn("ManagedProjectFolders.claimNamedFolder")(function* (
    name: string,
  ) {
    yield* fileSystem
      .makeDirectory(namedProjectsRoot, { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new NamedProjectFolderError({ folder: namedProjectsRoot, cause }),
        ),
      );
    const folderName = newProjectFolderName(name);
    const claimed = yield* claimFreeFolder(
      (attempt) =>
        Effect.succeed(
          attempt > MAX_NAMED_FOLDER_ATTEMPTS
            ? Option.none()
            : Option.some(
                path.join(
                  namedProjectsRoot,
                  attempt === 1 ? folderName : `${folderName}-${attempt}`,
                ),
              ),
        ),
      (folder, cause) => new NamedProjectFolderError({ folder, cause }),
      // A project whose folder was removed from disk still owns its path. Checked after the claim
      // because getByWorkspaceRoot fails on a missing folder.
      (folder) =>
        projects.getByWorkspaceRoot(folder).pipe(
          Effect.map(Option.isSome),
          Effect.mapError((cause) => new NamedProjectFolderError({ folder, cause })),
        ),
    );
    if (Option.isSome(claimed)) return claimed.value;
    return yield* new NamedProjectFolderError({
      folder: path.join(namedProjectsRoot, folderName),
      cause: `Every folder name for "${folderName}" is taken.`,
    });
  });

  const scaffoldRepository = Effect.fn("ManagedProjectFolders.scaffoldRepository")(function* (
    cwd: string,
    name: string,
  ) {
    const branch =
      (yield* git
        .readConfigValue(cwd, "init.defaultBranch")
        .pipe(Effect.orElseSucceed(() => null))) ?? "main";
    yield* git.execute({
      operation: "ManagedProjectFolders.init",
      cwd,
      args: ["init", `--initial-branch=${branch}`],
      timeoutMs: 10_000,
    });
    yield* fileSystem.writeFileString(path.join(cwd, "README.md"), namedProjectReadme(name));
    yield* fileSystem.makeDirectory(path.join(cwd, "assets"));
    yield* fileSystem.writeFileString(
      path.join(cwd, "assets", "icon.svg"),
      namedProjectIconSvg(name),
    );
    // Force explicit filenames so global ignore rules cannot drop them, and keep
    // core.safecrlf=true from refusing the LF files under CRLF conversion.
    yield* git.execute({
      operation: "ManagedProjectFolders.add",
      cwd,
      args: ["-c", "core.safecrlf=false", "add", "--force", "--", "README.md", "assets/icon.svg"],
      timeoutMs: 10_000,
    });
    return yield* git
      .execute({
        operation: "ManagedProjectFolders.commit",
        cwd,
        args: ["commit", "--message", "Initial commit"],
        allowNonZeroExit: true,
        timeoutMs: 30_000,
      })
      .pipe(
        Effect.map((result) =>
          result.exitCode === 0 ? undefined : describeCommitFailure(result.stderr),
        ),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
  });

  const createNamedProject: ManagedProjectFolders["Service"]["createNamedProject"] = Effect.fn(
    "ManagedProjectFolders.createNamedProject",
  )(function* (
    input: Parameters<ManagedProjectFolders["Service"]["createNamedProject"]>[0],
    scratchSource?: string,
  ) {
    // SCIENT-FORK:START — enforce admission before folder or Git work.
    if (!options.namedProjectsEnabled) return yield* new NamedProjectUnavailableError();
    // SCIENT-FORK:END
    // SCIENT-FORK:START — desktop and agent share host-side creation.
    if (options.scientProjects) {
      const name = input.name.trim();
      const parent = input.parentDirectory ?? namedProjectsRoot;
      if (!isScientProjectName(name) || !path.isAbsolute(parent)) {
        return yield* new ScientProjectStartError({
          detail: "Choose a valid project name and an absolute location.",
        });
      }
      const root = path.join(parent, name);
      if (!input.parentDirectory) {
        yield* fileSystem.makeDirectory(parent, { recursive: true }).pipe(
          Effect.mapError(
            () =>
              new ScientProjectStartError({
                detail: "Could not create Scient Projects. Choose a different location.",
              }),
          ),
        );
      }
      const parentPath = yield* fileSystem
        .realPath(parent)
        .pipe(
          Effect.mapError(
            () => new ScientProjectStartError({ detail: "Choose an existing location." }),
          ),
        );
      if (scratchSource) {
        const from = yield* fileSystem
          .realPath(scratchSource)
          .pipe(
            Effect.mapError(
              () => new ScientProjectStartError({ detail: "The original folder is missing." }),
            ),
          );
        const relative = path.relative(from, parentPath);
        if (
          !path.isAbsolute(relative) &&
          relative !== ".." &&
          !relative.startsWith(".." + path.sep)
        )
          return yield* new ScientProjectStartError({
            detail: "Choose a location outside the original folder.",
          });
      }
      const collision = () =>
        new ScientProjectStartError({
          detail: `This folder already exists. Open it or choose another name.\n${root}`,
        });
      if (yield* fileSystem.exists(root).pipe(Effect.orElseSucceed(() => false)))
        return yield* collision();
      const workspaceRoot = path.join(parentPath, name);
      // Keep setup private until the directory can be published in one rename.
      // Only the scoped staging directory can ever be recursively removed.
      const staging = yield* fileSystem
        .makeTempDirectoryScoped({
          directory: parentPath,
          prefix: ".scient-start-",
        })
        .pipe(
          Effect.mapError(
            () =>
              new ScientProjectStartError({
                detail: "Could not create this folder. Check the name and location.",
              }),
          ),
        );
      const pending = path.join(staging, "project");
      const prepared =
        input.zipPath && !scratchSource
          ? yield* stageProjectZip(input.zipPath, pending).pipe(
              Effect.provideService(Path.Path, path),
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.mapError((error) => new ScientProjectStartError({ detail: error.message })),
            )
          : pending;
      if (scratchSource) {
        yield* Effect.tryPromise({
          try: () => stageScratch(scratchSource, prepared),
          catch: () =>
            new ScientProjectStartError({
              detail:
                "Could not move all files. Check for unsupported files or relative links outside the folder. The original is unchanged.",
            }),
        });
      } else if (!input.zipPath) {
        yield* fileSystem
          .makeDirectory(prepared)
          .pipe(
            Effect.mapError(
              () =>
                new ScientProjectStartError({ detail: "Could not prepare the project folder." }),
            ),
          );
      }
      const setup = yield* Effect.tryPromise({
        try: () =>
          initializeScientProject({
            root: prepared,
            title: name,
            ...(input.startingPoint ? { startingPoint: input.startingPoint } : {}),
          }),
        catch: () =>
          new ScientProjectStartError({
            detail: "Could not finish project setup. Check the location and try again.",
          }),
      });
      if (setup.state !== "initialized")
        return yield* new ScientProjectStartError({
          detail:
            "The original files conflict with Scient project setup. Check the project files and try again.",
        });
      if (scratchSource) {
        yield* Effect.tryPromise({
          try: () => verifyProjectFiles(scratchSource, prepared),
          catch: () =>
            new ScientProjectStartError({
              detail: "Files changed during setup. The original is unchanged. Try again.",
            }),
        });
      }
      const platform = yield* HostProcess.Platform;
      yield* Effect.tryPromise({
        try: () => publishProject(prepared, workspaceRoot, platform),
        catch: (error) =>
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error.code === "EEXIST" || error.code === "ENOTEMPTY")
            ? collision()
            : new ScientProjectStartError({
                detail: "Could not create this folder. Check the name and location.",
              }),
      });
      const registrationError = () =>
        new ScientProjectStartError({
          detail: `The folder is ready. Use Open folder to add it to Scient.\n${root}`,
        });
      const id = yield* random.uuidV4().pipe(Effect.mapError(registrationError));
      const project = yield* projects
        .create({
          commandId: CommandId.make(`named-project:${id}`),
          projectId: ProjectId.make(id),
          title: name,
          workspaceRoot,
          ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
        })
        .pipe(Effect.mapError(registrationError));
      return { projectId: project.id, workspaceRoot: project.workspaceRoot };
    }
    // SCIENT-FORK:END
    if (scratchSource || input.zipPath) return yield* new NamedProjectUnavailableError();
    const workspaceRoot = yield* claimNamedFolder(input.name);
    const removeFolder = fileSystem
      .remove(workspaceRoot, { recursive: true })
      .pipe(Effect.ignoreCause);
    const prepared = yield* Effect.all([
      scaffoldRepository(workspaceRoot, input.name).pipe(
        Effect.mapError((cause) => new NamedProjectFolderError({ folder: workspaceRoot, cause })),
      ),
      random
        .uuidV4()
        .pipe(Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause }))),
    ]).pipe(Effect.onError(() => removeFolder));
    const [commitError, id] = prepared;
    const project = yield* projects
      .create({
        commandId: CommandId.make(`named-project:${id}`),
        projectId: ProjectId.make(id),
        title: input.name,
        workspaceRoot,
        ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
      })
      .pipe(
        // Re-check ownership (deleted projects included) before removing the folder; interruption after commit can leave an owner.
        Effect.onExit((exit) =>
          Exit.isSuccess(exit) ||
          Option.exists(
            Cause.findErrorOption(exit.cause),
            (error) => error._tag === "ProjectConflictError",
          )
            ? Effect.void
            : projects.getByWorkspaceRoot(workspaceRoot, { includeDeleted: true }).pipe(
                Effect.flatMap((owner) => (Option.isNone(owner) ? removeFolder : Effect.void)),
                Effect.ignoreCause,
              ),
        ),
        Effect.mapError((cause) => new NamedProjectCreateError({ workspaceRoot, cause })),
      );
    return {
      projectId: project.id,
      workspaceRoot,
      ...(commitError === undefined ? {} : { commitError }),
    };
  }, Effect.scoped);

  return ManagedProjectFolders.of({
    scratchRoot,
    settledScratchRoot,
    relocateScratchProject,
    ensureScratchProject,
    isScratchProject,
    folderForThread,
    namedProjectsRoot,
    createNamedProject,
  });
});

// SCIENT-FORK:START — product policy and isolated mechanics-test construction.
/** Service construction for isolated folder-mechanics tests; the product uses its fixed policy. */
export const layerWithOptions = (options: FolderOptions) =>
  Layer.effect(ManagedProjectFolders, make(options)).pipe(
    Layer.provide(Layer.merge(ProjectStore.layer, CommandReceiptStore.layer)),
  );

export const layer = layerWithOptions({
  namedProjectsEnabled: SCIENT_DESKTOP_IDENTITY.createProjectFromNameEnabled,
  scientProjects: true,
});
// SCIENT-FORK:END
