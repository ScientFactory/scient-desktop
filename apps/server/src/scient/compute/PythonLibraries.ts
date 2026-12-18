// @effect-diagnostics nodeBuiltinImport:off -- Scient's own library folder, or a project's own environment through uv.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import { ComputeRuntimeError } from "@scientfactory/compute";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { ExecutionProcessPort } from "@scientfactory/execution";
import { privateKernelDirectory } from "./KernelSpecs.ts";
import {
  managedPythonProvisioningEnvironment,
  runOwnedProcess,
} from "./ManagedPythonProvisioner.ts";

/** A package name as an index lists it: no versions, extras, URLs or options. */
const DISTRIBUTION_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/u;

/** `python -c` reads the current folder first, which a kernel's packages do not include. */
const WITHOUT_CWD = "if sys.path and sys.path[0] in ('', '.'): del sys.path[0]";

/**
 * The environment a Python runs in, as the runtime probe reads it: `prefix` keys Scient's folder,
 * `real` keys a private kernel, and a venv (prefix unlike base) or conda environment can be a
 * project's own.
 */
const ENVIRONMENT_SCRIPT = [
  "import json, os, platform, sys",
  "print(json.dumps({'prefix': sys.prefix, 'basePrefix': sys.base_prefix, 'version': platform.python_version(), 'real': os.path.realpath(sys.executable), 'conda': os.path.isdir(os.path.join(sys.prefix, 'conda-meta'))}))",
].join("\n");

const PythonEnvironment = Schema.Struct({
  prefix: Schema.String,
  basePrefix: Schema.String,
  version: Schema.String,
  real: Schema.String,
  conda: Schema.Boolean,
});
const decodeEnvironment = Schema.decodeEffect(Schema.fromJsonString(PythonEnvironment));

/**
 * Lists what a kernel can import, in its lookup order (environment with user site, private kernel
 * folder, each addition): `name<TAB>version` for every package, and a constraint for each version
 * an index can serve, a local build by its public version. A package installed from a path or URL
 * is pinned too: conda builds most packages that way, and leaving them free let the resolver pick
 * newer versions, which the plan then had to refuse.
 */
export const INSTALLED_SCRIPT = [
  "import importlib.metadata as metadata, re, sys",
  WITHOUT_CWD,
  "served = re.compile(r'^(\\d+!)?\\d+(\\.\\d+)*((a|b|rc)\\d+)?(\\.post\\d+)?(\\.dev\\d+)?$')",
  "seen = {}",
  "for dist in [*metadata.distributions(), *metadata.distributions(path=sys.argv[3:])]:",
  "    name = dist.metadata['Name']",
  "    if not name:",
  "        continue",
  "    key = re.sub(r'[-_.]+', '-', name).lower()",
  "    if key not in seen:",
  "        version = dist.version or ''",
  "        public = version.split('+', 1)[0]",
  "        seen[key] = (version, name + '==' + public if served.match(public) else None)",
  "with open(sys.argv[1], 'w', encoding='utf-8') as out:",
  "    out.write(''.join(pin + '\\n' for _, pin in seen.values() if pin))",
  "with open(sys.argv[2], 'w', encoding='utf-8') as out:",
  "    out.write(''.join(key + '\\t' + version + '\\n' for key, (version, _) in seen.items()))",
].join("\n");

const normalizedName = (name: string) => name.replace(/[-_.]+/gu, "-").toLowerCase();
const PIN = /^([A-Za-z0-9][A-Za-z0-9._-]*)==(\S+)$/u;

/** `name<TAB>version` lines, as the installed script writes them, keyed by normalized name. */
const presentVersions = (present: string): ReadonlyMap<string, string> =>
  new Map(
    present
      .split(/\r?\n/u)
      .filter((line) => line.includes("\t"))
      .map((line) => line.split("\t", 2) as [string, string]),
  );

/**
 * Splits a resolution into what to install and what conflicts: a package the kernel already has
 * must be the version resolved (a local build by its public version), or the addition would run
 * against a version it was not resolved for.
 */
export const planInstall = (present: string, resolved: string) => {
  const have = presentVersions(present);
  const missing: Array<string> = [];
  const conflicts: Array<string> = [];
  for (const line of resolved.split(/\r?\n/u)) {
    const match = PIN.exec(line.trim());
    if (match === null) continue;
    const [pin, name, version] = match as unknown as [string, string, string];
    const installed = have.get(normalizedName(name));
    if (installed === undefined) missing.push(pin);
    else if (installed !== version && installed.split("+")[0] !== version)
      conflicts.push(`${name} ${version}, but this environment has ${installed}`);
  }
  return { missing, conflicts };
};

/** What an install changed in an environment: new packages, and versions a live kernel may hold. */
export const environmentChanges = (before: string, after: string) => {
  const previous = presentVersions(before);
  const added: Array<string> = [];
  const changed: Array<string> = [];
  for (const [name, version] of presentVersions(after)) {
    const old = previous.get(name);
    if (old === undefined) added.push(`${name}==${version}`);
    else if (old !== version) changed.push(`${name} ${old} -> ${version}`);
  }
  return { added, changed };
};

/** Where an added package goes; `auto` lets Scient choose from the Python's environment. */
export type PythonPackageRequest = "auto" | "environment" | "scient";

export interface PythonEnvironmentFacts {
  /** Resolved paths. */
  readonly prefix: string;
  readonly basePrefix: string;
  readonly conda: boolean;
}

export interface PythonProjectFacts {
  /** Resolved path. */
  readonly root: string;
  readonly pyproject: boolean;
  readonly uvLock: boolean;
  readonly requirements: boolean;
}

export type PythonPackagePlan =
  | {
      readonly into: "environment";
      /** `uv add` for a uv project's own `.venv`; `uv pip install` for any other project venv. */
      readonly manager: "uv-add" | "uv-pip";
      readonly records: "pyproject.toml and uv.lock" | "requirements.txt" | null;
    }
  | { readonly into: "scient"; readonly because: string }
  | { readonly refused: string };

/**
 * Chooses where a package goes. Only a virtual environment inside the project is the project's to
 * change, through uv like a person would, and recorded in its manifest. Anything else (the Python
 * installation itself, conda, a venv the person keeps elsewhere) is theirs: Scient never writes
 * into it, and adds the package in its own folder for that Python instead.
 */
export function planPackageDestination(
  python: PythonEnvironmentFacts,
  project: PythonProjectFacts,
  requested: PythonPackageRequest,
  path: Pick<typeof NodePath, "relative" | "isAbsolute" | "join" | "sep"> = NodePath,
  caseInsensitive = NodeProcess.platform === "win32",
): PythonPackagePlan {
  const key = (value: string) => (caseInsensitive ? value.toLowerCase() : value);
  const relative = path.relative(key(project.root), key(python.prefix));
  const inProject =
    !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
  const venv = key(python.prefix) !== key(python.basePrefix);
  const owned = !python.conda && venv && inProject;
  const kind = python.conda
    ? inProject
      ? "a conda or pixi environment, which its own manager keeps"
      : "a conda environment"
    : !venv
      ? "the Python installation itself"
      : "a virtual environment outside this project";
  if (requested === "scient")
    return { into: "scient", because: "you asked Scient to leave it as it is" };
  if (!owned) {
    return requested === "auto"
      ? { into: "scient", because: `it is ${kind}` }
      : {
          refused: `Scient installs only into a virtual environment inside the project, and this Python is ${kind}. Omit \`into\` to add the package in Scient's own folder for it.`,
        };
  }
  const uvProject =
    project.pyproject &&
    project.uvLock &&
    key(python.prefix) === key(path.join(project.root, ".venv"));
  return uvProject
    ? { into: "environment", manager: "uv-add", records: "pyproject.toml and uv.lock" }
    : {
        into: "environment",
        manager: "uv-pip",
        records: project.requirements ? "requirements.txt" : null,
      };
}

/**
 * Adds `name>=version` to requirements text unless it already names the package, keeping the
 * file's line endings. Returns null when nothing needs to change.
 */
export function withRequirement(text: string, distribution: string, version: string | null) {
  const wanted = normalizedName(distribution);
  const listed = text
    .split(/\r?\n/u)
    .some(
      (line) =>
        normalizedName(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/u.exec(line)?.[1] ?? "") === wanted,
    );
  if (listed) return null;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const separator = text.length === 0 || text.endsWith("\n") ? "" : newline;
  return `${text}${separator}${distribution}${version === null ? "" : `>=${version.split("+")[0]}`}${newline}`;
}

/** Puts what an agent can act on before uv's own words, which can be long. */
export function explainInstallFailure(distribution: string, message: string): string {
  const hint = /not found in the package registry/u.test(message)
    ? `The package index has no package named ${distribution}. Pass the name pip installs, which can differ from the import name (pymupdf for fitz, pyyaml for yaml).`
    : /network was disabled|Failed to fetch|error sending request|dns error|tcp connect error/iu.test(
          message,
        )
      ? "The package index could not be reached. Check the network or proxy, then try again."
      : /Access is denied|os error 5\b|being used by another process/u.test(message)
        ? "Windows keeps the files of packages a running session imported in use. Stop the session, add the package, then run again."
        : /No solution found/u.test(message)
          ? `${distribution} needs versions that conflict with packages this Python already has, which Scient keeps as they are. A project environment, or Scient-managed Python, can hold it.`
          : null;
  return hint === null ? message : `${hint}\n${message}`;
}

/** Each finished addition, in the order kernels append them. */
const additionFolders = async (directory: string) =>
  (await NodeFSP.readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => NodePath.join(directory, entry.name))
    .sort();

const librariesError = (message: string, cause?: unknown) =>
  new ComputeRuntimeError({
    operation: "prepare",
    message: message.slice(0, 4096),
    ...(cause === undefined ? {} : { cause }),
  });

const isDistributionName = (name: string) => DISTRIBUTION_NAME.test(name);

const exists = (path: string) =>
  NodeFSP.stat(path).then(
    () => true,
    () => false,
  );

/** Resolves links and short names, so two spellings of one folder compare equal. */
const resolved = (path: string) => NodeFSP.realpath(path).catch(() => NodePath.resolve(path));

/** What an add did, in terms an agent can report and act on. */
export interface PythonPackageAddition {
  readonly package: string;
  /** The interpreter and version the package was added for. */
  readonly python: string;
  readonly pythonVersion: string;
  readonly into: "environment" | "scient";
  /** `name==version` for each package newly importable. */
  readonly installed: ReadonlyArray<string>;
  /** Versions an install replaced; a running kernel keeps the old ones until it restarts. */
  readonly changed: ReadonlyArray<string>;
  /** The project files that now declare the package, or null when nothing does. */
  readonly recorded: string | null;
  readonly note: string;
}

/**
 * Adds packages for a Python. A project's own virtual environment gets them through uv, recorded
 * in its manifest, so the code runs the same outside Scient. Any other Python stays untouched:
 * packages go in a folder of Scient's own per environment and version, since compiled packages are
 * built for one, which a kernel reads after the person's own packages, so their versions win.
 */
export function makePythonLibraries(input: {
  readonly computeDir: string;
  readonly processes: ExecutionProcessPort;
  readonly environment: Readonly<Record<string, string>>;
  readonly uv: (signal: AbortSignal) => Promise<string>;
}) {
  /** Keyed by `sys.prefix`, so two virtual environments on one Python keep their own. */
  const folderFor = (prefix: string, version: string) =>
    privateKernelDirectory(input.computeDir, "python-libraries", prefix, version);
  /** One install at a time per environment, so two cannot write the same files. */
  const installing = new Map<string, Semaphore.Semaphore>();
  const installLock = (directory: string) => {
    let lock = installing.get(directory);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      installing.set(directory, lock);
    }
    return lock;
  };

  /** The folder for this Python, made if missing so a kernel can watch it from its start. */
  const folder = (prefix: string, version: string) =>
    Effect.tryPromise({
      try: async () => {
        const directory = folderFor(prefix, version);
        await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
        return directory;
      },
      catch: (cause) => librariesError("Scient could not prepare its library folder.", cause),
    });

  const identify = Effect.fn("PythonLibraries.identify")(function* (executable: string) {
    const stdout = yield* runOwnedProcess(input.processes, {
      runId: `scient-python-environment-${NodeCrypto.randomUUID()}`,
      executable,
      args: ["-I", "-c", ENVIRONMENT_SCRIPT],
      cwd: input.computeDir,
      environment: input.environment,
      stdoutOnly: true,
    }).pipe(
      Effect.timeout("20 seconds"),
      Effect.mapError((cause) => librariesError(`${executable} could not be checked.`, cause)),
    );
    return yield* decodeEnvironment(stdout.trim().split("\n").at(-1) ?? "").pipe(
      Effect.mapError((cause) => librariesError(`${executable} gave an unexpected answer.`, cause)),
    );
  });

  const run = (
    runId: string,
    executable: string,
    args: ReadonlyArray<string>,
    cwd: string,
    environment: Readonly<Record<string, string>>,
  ) =>
    runOwnedProcess(input.processes, {
      runId: `scient-python-${runId}-${NodeCrypto.randomUUID()}`,
      executable,
      args,
      cwd,
      environment,
    });

  const ensureUv = Effect.tryPromise({
    try: (signal) => input.uv(signal),
    catch: (cause) => librariesError("Scient's package installer is unavailable.", cause),
  });

  /** A scratch folder for one add, removed when it ends. */
  const scratch = <A, E, R>(use: (work: string) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.tryPromise({
        try: async () => {
          const work = NodePath.join(input.computeDir, "tmp", `add-${NodeCrypto.randomUUID()}`);
          await NodeFSP.mkdir(work, { recursive: true, mode: 0o700 });
          return work;
        },
        catch: (cause) => librariesError("Scient could not prepare a working folder.", cause),
      }),
      use,
      (work) =>
        Effect.promise(() =>
          NodeFSP.rm(work, { recursive: true, force: true }).catch(() => undefined),
        ),
    );

  /** Lists what the Python can import, with the `paths` after its own: a constraints file and text. */
  const listInstalled = (
    executable: string,
    work: string,
    paths: ReadonlyArray<string>,
    failed: (cause: { readonly message: string }) => ComputeRuntimeError,
  ) =>
    Effect.gen(function* () {
      const id = NodeCrypto.randomUUID();
      const constraints = NodePath.join(work, `constraints-${id}.txt`);
      const present = NodePath.join(work, `present-${id}.txt`);
      yield* run(
        "installed",
        executable,
        ["-c", INSTALLED_SCRIPT, constraints, present, ...paths],
        input.computeDir,
        input.environment,
      ).pipe(Effect.mapError(failed));
      const presentText = yield* Effect.tryPromise({
        try: () => NodeFSP.readFile(present, "utf8"),
        catch: (cause) => librariesError("Scient could not read the installed packages.", cause),
      });
      return { constraints, present: presentText };
    });

  /**
   * The person's own environment for uv run on their behalf: their uv settings and indexes apply,
   * as when they run uv in the project, but never an interpreter download.
   */
  const projectEnvironment = () => {
    const {
      VIRTUAL_ENV: _venv,
      UV_PROJECT_ENVIRONMENT: _projectEnvironment,
      UV_PYTHON: _python,
      ...environment
    } = input.environment;
    return {
      ...environment,
      PYTHONUTF8: "1",
      UV_NO_PROGRESS: "1",
      UV_PYTHON_DOWNLOADS: "never",
    };
  };

  /** Installs into the project's own virtual environment with uv and records it. */
  const addToEnvironment = Effect.fn("PythonLibraries.addToEnvironment")(function* (target: {
    readonly executable: string;
    readonly root: string;
    readonly prefix: string;
    readonly distribution: string;
    readonly manager: "uv-add" | "uv-pip";
    readonly records: "pyproject.toml and uv.lock" | "requirements.txt" | null;
  }) {
    const { executable, root, distribution } = target;
    const failed = (cause: { readonly message: string }) =>
      librariesError(
        `${distribution} could not be added: ${explainInstallFailure(distribution, cause.message)}`,
        cause,
      );
    return yield* scratch((work) =>
      Effect.gen(function* () {
        const before = yield* listInstalled(executable, work, [], failed);
        const uv = yield* ensureUv;
        const options = ["--python", executable, "--color", "never", "--system-certs"];
        yield* run(
          target.manager === "uv-add" ? "project-add" : "project-install",
          uv,
          target.manager === "uv-add"
            ? ["add", ...options, distribution]
            : ["pip", "install", ...options, distribution],
          root,
          projectEnvironment(),
        ).pipe(Effect.mapError(failed));
        const after = yield* listInstalled(executable, work, [], failed);
        const { added, changed } = environmentChanges(before.present, after.present);
        const version = presentVersions(after.present).get(normalizedName(distribution)) ?? null;
        let recorded: string | null = target.records;
        if (target.records === "requirements.txt") {
          const file = NodePath.join(root, "requirements.txt");
          recorded = yield* Effect.tryPromise({
            try: async () => {
              const next = withRequirement(
                await NodeFSP.readFile(file, "utf8"),
                distribution,
                version,
              );
              if (next !== null) await NodeFSP.writeFile(file, next);
              return "requirements.txt";
            },
            catch: (cause) => cause,
          }).pipe(Effect.orElseSucceed(() => null));
        }
        const where = NodePath.relative(root, target.prefix) || ".";
        const name = version === null ? distribution : `${distribution} ${version}`;
        const notes = [
          added.length === 0 && changed.length === 0
            ? `${distribution} was already installed in the project environment ${where}.`
            : `Installed ${name} into the project environment ${where} with uv.`,
          recorded === null
            ? "No requirements.txt or uv project records it: add it to the project's dependencies so the code runs elsewhere."
            : `It is recorded in ${recorded}.`,
          changed.length === 0
            ? "The session's next run finds it."
            : `This also changed ${changed.join(", ")}: restart the session if it already imported them.`,
        ];
        return {
          into: "environment" as const,
          installed: added,
          changed,
          recorded,
          note: notes.join(" "),
        };
      }),
    );
  });

  /**
   * Adds one package, and only what it needs that the kernel cannot already import, as one new
   * folder in the Python's library folder. It resolves against what is installed, so the person's
   * versions stay in charge and are never downloaded again, and publishes the finished addition
   * with one rename, so a kernel never sees part of it.
   */
  const addToScient = Effect.fn("PythonLibraries.addToScient")(function* (target: {
    readonly executable: string;
    readonly directory: string;
    readonly privateFolder: string | null;
    readonly distribution: string;
    readonly because: string;
  }) {
    const { executable, directory, distribution } = target;
    const { UV_MANAGED_PYTHON: _ignored, ...environment } = managedPythonProvisioningEnvironment(
      input.environment,
      {
        targetRoot: directory,
        projectRoot: directory,
        cacheRoot: NodePath.join(input.computeDir, "cache", "python"),
      },
    );
    const work = `${directory}.install`;
    const files = {
      request: NodePath.join(work, "request.in"),
      resolved: NodePath.join(work, "resolved.txt"),
      staged: NodePath.join(work, "staged"),
    };
    const uvOptions = [
      "--python",
      executable,
      "--no-config",
      "--no-progress",
      "--system-certs",
      "--color",
      "never",
    ];
    const failed = (cause: { readonly message: string }) =>
      librariesError(
        `${distribution} could not be added: ${explainInstallFailure(distribution, cause.message)}`,
        cause,
      );
    const fileError = (cause: unknown) =>
      librariesError(`Scient could not write ${distribution} to its library folder.`, cause);
    const added = Effect.gen(function* () {
      const additions = yield* Effect.tryPromise({
        try: async () => {
          await NodeFSP.rm(work, { recursive: true, force: true });
          await NodeFSP.mkdir(work, { recursive: true, mode: 0o700 });
          await NodeFSP.writeFile(files.request, `${distribution}\n`);
          await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
          return await additionFolders(directory);
        },
        catch: fileError,
      });
      const installed = yield* listInstalled(
        executable,
        work,
        [...(target.privateFolder === null ? [] : [target.privateFolder]), ...additions],
        failed,
      );
      const uv = yield* ensureUv;
      yield* run(
        "resolve",
        uv,
        [
          "pip",
          "compile",
          files.request,
          "--constraint",
          installed.constraints,
          "--output-file",
          files.resolved,
          "--no-header",
          "--no-annotate",
          "--quiet",
          ...uvOptions,
        ],
        work,
        environment,
      ).pipe(Effect.mapError(failed));
      const resolvedText = yield* Effect.tryPromise({
        try: () => NodeFSP.readFile(files.resolved, "utf8"),
        catch: (cause) => librariesError("Scient could not read the resolved packages.", cause),
      });
      const { missing, conflicts } = planInstall(installed.present, resolvedText);
      if (conflicts.length > 0)
        return yield* librariesError(
          `${distribution} needs ${conflicts.join("; ")}. Scient keeps the versions this Python has; a project environment, or Scient-managed Python, can hold it.`,
        );
      if (missing.length === 0) return missing;
      yield* run(
        "library",
        uv,
        ["pip", "install", "--target", files.staged, "--no-deps", ...uvOptions, ...missing],
        work,
        environment,
      ).pipe(Effect.mapError(failed));
      // One rename publishes the whole addition; a kernel appends it before its next cell.
      const name = `${yield* Clock.currentTimeMillis}-${NodeCrypto.randomUUID().slice(0, 8)}`;
      yield* Effect.tryPromise({
        try: () => NodeFSP.rename(files.staged, NodePath.join(directory, name)),
        catch: fileError,
      });
      return missing;
    });
    const missing = yield* installLock(directory).withPermits(1)(
      added.pipe(
        Effect.ensuring(
          Effect.promise(() =>
            NodeFSP.rm(work, { recursive: true, force: true }).catch(() => undefined),
          ),
        ),
      ),
    );
    const pin = missing.find(
      (entry) => normalizedName(entry.split("==")[0]!) === normalizedName(distribution),
    );
    return {
      into: "scient" as const,
      installed: missing,
      changed: [],
      recorded: null,
      note:
        missing.length === 0
          ? `${distribution} is already importable from this Python.`
          : `Added ${pin?.replace("==", " ") ?? distribution} for this Python in Scient's own folder, leaving the Python unchanged because ${target.because}. Scient sessions on this Python find it on their next run. Nothing in the project records it, and outside Scient the code still needs it installed.`,
    };
  });

  /**
   * Adds a package for the Python a session runs. `launched` names the folders a live kernel
   * started with; the add refuses if the interpreter now maps elsewhere (a retargeted link, say).
   */
  const add = Effect.fn("PythonLibraries.add")(function* (target: {
    readonly executable: string;
    readonly projectRoot: string;
    readonly distribution: string;
    readonly into: PythonPackageRequest;
    readonly launched?: { readonly folder: string; readonly privateFolder: string | null };
  }) {
    const { executable, distribution } = target;
    if (!isDistributionName(distribution))
      return yield* librariesError(`"${distribution}" is not a package name.`);
    const python = yield* identify(executable);
    const directory = folderFor(python.prefix, python.version);
    if (target.launched !== undefined && target.launched.folder !== directory)
      return yield* librariesError(
        "This Python changed since the session started. Restart the session, then add the package again.",
      );
    const facts = yield* Effect.promise(async () => {
      const root = await resolved(target.projectRoot);
      const [prefix, basePrefix, pyproject, uvLock, requirements] = await Promise.all([
        resolved(python.prefix),
        resolved(python.basePrefix),
        exists(NodePath.join(root, "pyproject.toml")),
        exists(NodePath.join(root, "uv.lock")),
        exists(NodePath.join(root, "requirements.txt")),
      ]);
      return {
        python: { prefix, basePrefix, conda: python.conda },
        project: { root, pyproject, uvLock, requirements },
      };
    });
    const plan = planPackageDestination(facts.python, facts.project, target.into);
    const result =
      "refused" in plan
        ? yield* librariesError(plan.refused)
        : plan.into === "environment"
          ? yield* installLock(directory).withPermits(1)(
              addToEnvironment({
                executable,
                root: facts.project.root,
                prefix: facts.python.prefix,
                distribution,
                manager: plan.manager,
                records: plan.records,
              }),
            )
          : yield* addToScient({
              executable,
              directory,
              // A live kernel names the folder it reads; an ended session's Python, the one it would.
              privateFolder:
                target.launched !== undefined
                  ? target.launched.privateFolder
                  : yield* Effect.promise(async () => {
                      const kernel = privateKernelDirectory(
                        input.computeDir,
                        "python",
                        python.real,
                        python.version,
                      );
                      return (await exists(kernel)) ? kernel : null;
                    }),
              distribution,
              because: plan.because,
            });
    return {
      package: distribution,
      python: executable,
      pythonVersion: python.version,
      ...result,
    } satisfies PythonPackageAddition;
  });

  return { folder, add };
}

export type PythonLibraries = ReturnType<typeof makePythonLibraries>;
