// oxlint-disable effecttsgo/node-builtin-import -- Scient's own library folder, or a project's own environment through uv.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";

import { ComputeRuntimeError } from "@scientfactory/compute";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { ExecutionProcessPort } from "@scientfactory/execution";
import { runtimeFilesystem } from "@scientfactory/provider-runtime";
import {
  installerStepFailure,
  markPackageInstallFailure as marked,
} from "../../telemetry/PackageInstallAnalytics.ts";
import { privateKernelDirectory } from "./KernelSpecs.ts";
import {
  managedPythonProvisioningEnvironment,
  runOwnedProcess,
} from "./ManagedPythonProvisioner.ts";
import {
  MAXIMUM_REQUIREMENT_FILES,
  normalizedName,
  parseRequirements,
  readProjectRequirements,
  requirementAddition,
} from "./pythonRequirements.ts";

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
 * Lists what a kernel can import, in its lookup order: `name<TAB>version` per package, and a pin
 * at each servable public version. Path and URL installs are pinned too: conda builds most
 * packages that way, and unpinned they let the resolver pick versions the plan then refused.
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

const PIN = /^([A-Za-z0-9][A-Za-z0-9._-]*)==(\S+)$/u;
/** A package the project takes from a URL or a folder, which has no version to compare. */
const DIRECT = /^([A-Za-z0-9][A-Za-z0-9._-]*) @ \S+$/u;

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
    const direct = DIRECT.exec(line.trim());
    if (direct !== null && !have.has(normalizedName(direct[1]!))) missing.push(line.trim());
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

const UvSyncPlan = Schema.Struct({
  sync: Schema.Struct({
    changes: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        version: Schema.optional(Schema.NullOr(Schema.String)),
        action: Schema.String,
      }),
    ),
  }),
});
const decodeUvSyncPlan = Schema.decodeEffect(Schema.fromJsonString(UvSyncPlan));

/**
 * What `uv sync --dry-run` would do: packages it adds, and those it would replace or remove. A
 * package reinstalled at its own version (the project itself, after its manifest changed) is
 * neither.
 */
export const planSync = (changes: typeof UvSyncPlan.Type.sync.changes) => {
  const next = new Map(
    changes
      .filter((change) => change.action !== "uninstalled")
      .map((change) => [normalizedName(change.name), change.version ?? "another build"] as const),
  );
  const replaced: Array<string> = [];
  for (const { name, version, action } of changes) {
    if (action !== "uninstalled") continue;
    const to = next.get(normalizedName(name));
    next.delete(normalizedName(name));
    if (to === undefined) replaced.push(`${name} ${version ?? ""} would be removed`);
    else if (to !== version) replaced.push(`${name} ${version ?? ""} would become ${to}`);
  }
  return { missing: [...next].map(([name, version]) => `${name}==${version}`), replaced };
};

/** Where an added package goes; `auto` lets Scient choose from the Python's environment. */
export type PythonPackageRequest = "auto" | "environment" | "scient";

export interface PythonEnvironmentFacts {
  /** Resolved paths. */
  readonly prefix: string;
  readonly basePrefix: string;
  readonly conda: boolean;
  /** Under Scient's own compute folder: managed Python and what is built for it. */
  readonly scientOwned: boolean;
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
 * Chooses where a package goes. Only a virtual environment directly in the project folder is the
 * project's to change. Any other Python is left alone and gets the package in Scient's own folder,
 * even a venv further down, which another project may use: a project can be a whole home folder.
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
  const inProjectFolder = inProject && relative !== "" && !relative.includes(path.sep);
  const venv = key(python.prefix) !== key(python.basePrefix);
  const owned = !python.scientOwned && !python.conda && venv && inProjectFolder;
  const kind = python.scientOwned
    ? "Scient's own managed Python"
    : python.conda
      ? inProject
        ? "a conda or pixi environment, which its own manager keeps"
        : "a conda environment"
      : !venv
        ? "the Python installation itself"
        : "a virtual environment that is not directly in this project's folder";
  if (requested === "scient")
    return { into: "scient", because: "you asked Scient to leave it as it is" };
  if (!owned) {
    return requested === "auto"
      ? { into: "scient", because: `it is ${kind}` }
      : {
          refused: `Scient installs only into a virtual environment directly in the project folder, and this Python is ${kind}. Omit \`into\` to add the package in Scient's own folder for it.`,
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

/** Puts what an agent can act on before uv's own words, which can be long. */
export function explainInstallFailure(
  distribution: string,
  message: string,
  into: "environment" | "scient" = "scient",
): string {
  const hint = /not found in the package registry/u.test(message)
    ? `The package index has no package named ${distribution}. Pass the name pip installs, which can differ from the import name (pymupdf for fitz, pyyaml for yaml).`
    : /network was disabled|Failed to fetch|error sending request|dns error|tcp connect error/iu.test(
          message,
        )
      ? "The package index could not be reached. Check the network or proxy, then try again."
      : /Access is denied|os error 5\b|being used by another process/u.test(message)
        ? "Windows keeps the files of packages a running session imported in use. Stop the session, add the package, then run again."
        : /No solution found/u.test(message)
          ? conflictHint(distribution, into)
          : null;
  return hint === null ? message : `${hint}\n${message}`;
}

const conflictHint = (distribution: string, into: "environment" | "scient") =>
  into === "environment"
    ? `${distribution} needs versions that conflict with what this project pins or already has installed, which Scient keeps as they are. If they may change, change them in the project first, restart the session, then add it.`
    : `${distribution} needs versions that conflict with packages this Python already has, which Scient keeps as they are. A project environment, or Scient-managed Python, can hold it.`;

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

const isWithin = (root: string, path: string) => {
  const relative = NodePath.relative(root, path);
  return !NodePath.isAbsolute(relative) && relative.split(NodePath.sep)[0] !== "..";
};

/** What an add did, in terms an agent can report and act on. */
export interface PythonPackageAddition {
  readonly package: string;
  /** The interpreter and version the package was added for. */
  readonly python: string;
  readonly pythonVersion: string;
  readonly into: "environment" | "scient";
  /** `name==version` for each package newly importable. */
  readonly installed: ReadonlyArray<string>;
  /** The project files that now declare the package, or null when nothing does. */
  readonly recorded: string | null;
  readonly note: string;
}

/** An installer step's failure as an error, marked with the step for telemetry. */
type StepFailure = (
  step: "inspect" | "resolve" | "download",
) => (cause: { readonly message: string }) => ComputeRuntimeError;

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
  readonly filesystem?: Pick<typeof runtimeFilesystem, "rename">;
}) {
  const filesystem = input.filesystem ?? runtimeFilesystem;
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
    stdoutOnly = false,
  ) =>
    runOwnedProcess(input.processes, {
      runId: `scient-python-${runId}-${NodeCrypto.randomUUID()}`,
      executable,
      args,
      cwd,
      environment,
      stdoutOnly,
    });

  const ensureUv = Effect.tryPromise({
    try: (signal) => input.uv(signal),
    catch: (cause) =>
      marked(
        librariesError("Scient's package installer is unavailable.", cause),
        "installer-unavailable",
        "resolve",
      ),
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
        catch: (cause) =>
          marked(
            librariesError("Scient could not prepare a working folder.", cause),
            "filesystem",
            "inspect",
          ),
      }),
      use,
      (work) =>
        Effect.promise(() =>
          NodeFSP.rm(work, { recursive: true, force: true }).catch(() => undefined),
        ),
    );

  const readResolution = (path: string) =>
    Effect.tryPromise({
      try: () => NodeFSP.readFile(path, "utf8"),
      catch: (cause) =>
        marked(
          librariesError("Scient could not read the resolved packages.", cause),
          "filesystem",
          "resolve",
        ),
    });

  /** Lists what the Python can import, with the `paths` after its own: a constraints file and text. */
  const listInstalled = Effect.fn("PythonLibraries.listInstalled")(function* (
    executable: string,
    work: string,
    paths: ReadonlyArray<string>,
    failed: StepFailure,
  ) {
    const id = NodeCrypto.randomUUID();
    const constraints = NodePath.join(work, `constraints-${id}.txt`);
    const present = NodePath.join(work, `present-${id}.txt`);
    yield* run(
      "installed",
      executable,
      ["-c", INSTALLED_SCRIPT, constraints, present, ...paths],
      input.computeDir,
      input.environment,
    ).pipe(Effect.mapError(failed("inspect")));
    const presentText = yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(present, "utf8"),
      catch: (cause) =>
        marked(
          librariesError("Scient could not read the installed packages.", cause),
          "filesystem",
          "inspect",
        ),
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

  interface EnvironmentTarget {
    readonly executable: string;
    readonly root: string;
    readonly prefix: string;
    readonly distribution: string;
  }
  const environmentFailure =
    ({ distribution }: EnvironmentTarget): StepFailure =>
    (step) =>
    (cause) =>
      marked(
        librariesError(
          `${distribution} could not be added: ${explainInstallFailure(distribution, cause.message, "environment")}`,
          cause,
        ),
        installerStepFailure(step, cause.message),
        step,
      );
  const projectOptions = (executable: string) => [
    "--python",
    executable,
    "--color",
    "never",
    "--system-certs",
  ];

  /**
   * Installs into the project's own virtual environment with uv, and only what it lacks: the
   * resolution is constrained by what is installed and by the versions the project names, so
   * nothing the researcher has is replaced, under a live kernel or not.
   */
  const installInEnvironment = Effect.fn("PythonLibraries.installInEnvironment")(function* (
    target: EnvironmentTarget & { readonly requirements: boolean },
  ) {
    const { executable, root, distribution } = target;
    const failed = environmentFailure(target);
    const file = NodePath.join(root, "requirements.txt");
    return yield* scratch((work) =>
      Effect.gen(function* () {
        const project = target.requirements
          ? yield* Effect.tryPromise({
              try: () => readProjectRequirements(root, file),
              catch: (cause) =>
                marked(
                  librariesError(
                    `Scient could not check all the package pins. Use up to ${MAXIMUM_REQUIREMENT_FILES} readable files inside the project, including requirements.txt.`,
                    cause,
                  ),
                  "filesystem",
                  "validate",
                ),
            })
          : { texts: [], constraintTexts: [], keep: null };
        const { listed, constraints, options } = parseRequirements(
          project.texts,
          distribution,
          project.constraintTexts,
        );
        const files = {
          request: NodePath.join(work, "request.in"),
          pins: NodePath.join(work, "pins.txt"),
          resolved: NodePath.join(work, "resolved.txt"),
          install: NodePath.join(work, "install.txt"),
        };
        const write = (path: string, lines: ReadonlyArray<string>) =>
          Effect.tryPromise({
            try: () => NodeFSP.writeFile(path, `${lines.join("\n")}\n`),
            catch: (cause) =>
              marked(
                librariesError("Scient could not prepare the install.", cause),
                "filesystem",
                "resolve",
              ),
          });
        yield* write(files.request, [...options, ...(listed.length > 0 ? listed : [distribution])]);
        yield* write(files.pins, constraints);
        const installed = yield* listInstalled(executable, work, [], failed);
        const uv = yield* ensureUv;
        yield* run(
          "project-resolve",
          uv,
          [
            "pip",
            "compile",
            files.request,
            "--constraint",
            installed.constraints,
            "--constraint",
            files.pins,
            "--output-file",
            files.resolved,
            "--no-header",
            "--no-annotate",
            "--quiet",
            ...projectOptions(executable),
          ],
          root,
          projectEnvironment(),
        ).pipe(Effect.mapError(failed("resolve")));
        const resolvedText = yield* readResolution(files.resolved);
        const { missing, conflicts } = planInstall(installed.present, resolvedText);
        if (conflicts.length > 0)
          return yield* marked(
            librariesError(
              `${distribution} was not added, and nothing was changed: it needs ${conflicts.join("; ")}. ${conflictHint(distribution, "environment")}`,
            ),
            "package-conflict",
            "resolve",
          );
        const wanted = normalizedName(distribution);
        const pin = missing.find((line) => normalizedName(line.split(/==| @ /u)[0]!) === wanted);
        const present = presentVersions(installed.present).get(wanted);
        if (pin === undefined && present === undefined)
          return yield* marked(
            librariesError(
              `The resolver did not select ${distribution} for this Python. Check the environment markers in the project requirements.`,
            ),
            "package-conflict",
            "resolve",
          );
        if (missing.length > 0) {
          yield* write(files.install, [...options, ...missing]);
          yield* run(
            "project-install",
            uv,
            ["pip", "install", "--no-deps", "-r", files.install, ...projectOptions(executable)],
            root,
            projectEnvironment(),
          ).pipe(Effect.mapError(failed("download")));
        }
        const version = pin?.split("==")[1] ?? present ?? null;
        const record = Effect.tryPromise({
          try: async () => {
            if (project.keep !== null) return project.keep;
            const current = await readProjectRequirements(root, file);
            if (current.keep !== null) return current.keep;
            if (!NodeUtil.isDeepStrictEqual(current, project))
              return "the project requirements changed during installation";
            const text = current.texts[0]!;
            // Appends, so every byte the person wrote stays.
            await NodeFSP.appendFile(file, requirementAddition(text, distribution, version));
            return null;
          },
          catch: (cause) => librariesError("requirements.txt could not be updated.", cause),
          // The package is installed either way; the note then says nothing records it.
        }).pipe(Effect.orElseSucceed(() => "it could not be written"));
        const kept = !target.requirements || listed.length > 0 ? null : yield* record;
        return {
          missing,
          version,
          recorded: target.requirements && kept === null ? "requirements.txt" : null,
          recordNote: !target.requirements
            ? "No requirements.txt or uv project records it: add it to the project's dependencies so the code runs elsewhere."
            : listed.length > 0
              ? "requirements.txt already lists it."
              : kept === null
                ? "It is recorded in requirements.txt."
                : `Scient left requirements.txt alone because ${kept}: record ${distribution} where the project keeps its dependencies.`,
        };
      }),
    );
  });

  /** Resolve against a copy before publishing either project file. */
  const addToUvProject = Effect.fn("PythonLibraries.addToUvProject")(function* (
    target: EnvironmentTarget,
  ) {
    const { executable, root, distribution } = target;
    const failed = environmentFailure(target);
    const uv = yield* ensureUv;
    const options = projectOptions(executable);
    const wouldChange = (cwd: string) =>
      run(
        "project-check",
        uv,
        [
          "sync",
          "--inexact",
          "--frozen",
          "--dry-run",
          "--quiet",
          "--output-format",
          "json",
          ...options,
        ],
        cwd,
        { ...projectEnvironment(), UV_PROJECT_ENVIRONMENT: target.prefix },
        true,
      ).pipe(
        Effect.mapError(failed("resolve")),
        Effect.flatMap((json) =>
          decodeUvSyncPlan(json).pipe(
            Effect.mapError((cause) =>
              marked(
                librariesError("uv gave an unexpected answer, so nothing was changed.", cause),
                undefined,
                "resolve",
              ),
            ),
          ),
        ),
        Effect.map((plan) => planSync(plan.sync.changes)),
      );
    const before = yield* wouldChange(root);
    if (before.replaced.length > 0)
      return yield* marked(
        librariesError(
          `${distribution} was not added, and nothing was changed: this environment differs from the project's uv.lock, and uv would sync it (${before.replaced.join("; ")}). Run uv sync, or record those versions with uv add, then add it again.`,
        ),
        "package-conflict",
        "resolve",
      );
    return yield* scratch((work) =>
      Effect.gen(function* () {
        const manifests = yield* Effect.tryPromise({
          try: async () => {
            const config = NodePath.join(root, "uv.toml");
            if (await exists(config))
              await NodeFSP.copyFile(config, NodePath.join(work, "uv.toml"));
            const snapshots = [];
            for (const name of ["pyproject.toml", "uv.lock"]) {
              const path = NodePath.join(root, name);
              const staged = NodePath.join(work, name);
              const stat = await NodeFSP.lstat(path);
              if (!stat.isFile()) throw new Error("Expected a regular project file.");
              const original = await NodeFSP.readFile(path);
              await NodeFSP.writeFile(staged, original);
              snapshots.push({ path, staged, original, mode: stat.mode });
            }
            return snapshots;
          },
          catch: (cause) =>
            marked(
              librariesError(
                "Scient could not copy pyproject.toml and uv.lock to check the addition.",
                cause,
              ),
              "filesystem",
              "resolve",
            ),
        });
        yield* run(
          "project-add",
          uv,
          ["add", "--no-sync", ...options, distribution],
          work,
          projectEnvironment(),
        ).pipe(Effect.mapError(failed("resolve")));
        const plan = yield* wouldChange(work);
        if (plan.replaced.length > 0)
          return yield* marked(
            librariesError(
              `${distribution} was not added, and nothing was changed: ${plan.replaced.join("; ")}. ${conflictHint(distribution, "environment")}`,
            ),
            "package-conflict",
            "resolve",
          );
        const files = yield* Effect.forEach(manifests, (file) =>
          Effect.tryPromise({
            try: async () => ({ ...file, proposed: await NodeFSP.readFile(file.staged) }),
            catch: (cause) =>
              marked(
                librariesError("Scient could not read the proposed uv project.", cause),
                "filesystem",
                "resolve",
              ),
          }),
        );
        type Manifest = (typeof files)[number];
        const published: Array<Manifest> = [];
        const replace = async (file: Manifest, restore: boolean) => {
          const temporary = file.path + "." + NodeCrypto.randomUUID() + ".tmp";
          try {
            await NodeFSP.writeFile(temporary, restore ? file.original : file.proposed, {
              flag: "wx",
              mode: file.mode,
            });
            const current = await NodeFSP.readFile(file.path);
            if (!current.equals(restore ? file.proposed : file.original))
              throw new Error("File changed during installation.");
            await filesystem.rename(temporary, file.path);
          } finally {
            await NodeFSP.unlink(temporary).catch(() => undefined);
          }
        };
        const publish = Effect.tryPromise({
          try: async () => {
            for (const file of files) {
              if (!(await NodeFSP.readFile(file.path)).equals(file.original))
                throw new Error("File changed during installation.");
            }
            for (const file of files) {
              if (file.original.equals(file.proposed)) continue;
              await replace(file, false);
              published.push(file);
            }
          },
          catch: (cause) =>
            marked(
              librariesError(
                "The project's pyproject.toml or uv.lock changed or could not be updated. Check both files and try again.",
                cause,
              ),
              "filesystem",
              "resolve",
            ),
        });
        const restore = Effect.tryPromise({
          try: async () => {
            let incomplete = false;
            for (const file of published) {
              try {
                await replace(file, true);
              } catch {
                incomplete = true;
              }
            }
            if (incomplete) throw new Error("Could not restore both manifests.");
          },
          catch: (cause) =>
            marked(
              librariesError(
                "The install failed and Scient could not restore all project files. Check pyproject.toml and uv.lock before running uv again.",
                cause,
              ),
              "filesystem",
              "resolve",
            ),
        }).pipe(Effect.uninterruptible);
        yield* publish.pipe(
          Effect.uninterruptible,
          Effect.andThen(
            run(
              "project-sync",
              uv,
              ["sync", "--inexact", "--frozen", ...options],
              root,
              projectEnvironment(),
            ).pipe(Effect.mapError(failed("download"))),
          ),
          Effect.tapError(() => restore),
          Effect.onInterrupt(() =>
            restore.pipe(Effect.catch((failure) => Effect.logWarning(failure.message))),
          ),
        );
        const pin = plan.missing.find(
          (entry) => normalizedName(entry.split("==")[0]!) === normalizedName(distribution),
        );
        return {
          missing: plan.missing,
          version: pin?.split("==")[1] ?? null,
          recorded: "pyproject.toml and uv.lock",
          recordNote: "It is recorded in pyproject.toml and uv.lock.",
        };
      }),
    );
  });

  /** Adds the package to the project's own environment and says what records it. */
  const addToEnvironment = Effect.fn("PythonLibraries.addToEnvironment")(function* (
    target: EnvironmentTarget & {
      readonly manager: "uv-add" | "uv-pip";
      readonly records: "pyproject.toml and uv.lock" | "requirements.txt" | null;
    },
  ) {
    const { distribution } = target;
    const { missing, version, recorded, recordNote } =
      target.manager === "uv-add"
        ? yield* addToUvProject(target)
        : yield* installInEnvironment({
            ...target,
            requirements: target.records === "requirements.txt",
          });
    const where = NodePath.relative(target.root, target.prefix);
    const name = version === null ? distribution : `${distribution} ${version}`;
    return {
      into: "environment" as const,
      installed: missing,
      recorded,
      note: [
        missing.length === 0
          ? `${distribution} was already installed in the project environment ${where}.`
          : `Installed ${name} into the project environment ${where} with uv.`,
        recordNote,
        "The session's next run finds it.",
      ].join(" "),
    };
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
    const failed: StepFailure = (step) => (cause) =>
      marked(
        librariesError(
          `${distribution} could not be added: ${explainInstallFailure(distribution, cause.message)}`,
          cause,
        ),
        installerStepFailure(step, cause.message),
        step,
      );
    const fileError = (cause: unknown) =>
      marked(
        librariesError(`Scient could not write ${distribution} to its library folder.`, cause),
        "filesystem",
        "publish",
      );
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
      ).pipe(Effect.mapError(failed("resolve")));
      const resolvedText = yield* readResolution(files.resolved);
      const { missing, conflicts } = planInstall(installed.present, resolvedText);
      if (conflicts.length > 0)
        return yield* marked(
          librariesError(
            `${distribution} needs ${conflicts.join("; ")}. Scient keeps the versions this Python has; a project environment, or Scient-managed Python, can hold it.`,
          ),
          "package-conflict",
          "resolve",
        );
      if (missing.length === 0) return missing;
      yield* run(
        "library",
        uv,
        ["pip", "install", "--target", files.staged, "--no-deps", ...uvOptions, ...missing],
        work,
        environment,
      ).pipe(Effect.mapError(failed("download")));
      // One rename publishes the whole addition; a kernel appends it before its next cell.
      const name = `${yield* Clock.currentTimeMillis}-${NodeCrypto.randomUUID().slice(0, 8)}`;
      yield* Effect.tryPromise({
        // Antivirus may still be reading files uv just wrote, so Windows locks are waited out.
        try: (signal) =>
          filesystem.rename(files.staged, NodePath.join(directory, name), { signal }),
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
      return yield* marked(
        librariesError(`"${distribution}" is not a package name.`),
        "invalid-package-name",
        "validate",
      );
    const python = yield* identify(executable).pipe(
      Effect.mapError((error) => marked(error, "runtime-changed", "identify")),
    );
    const directory = folderFor(python.prefix, python.version);
    if (target.launched !== undefined && target.launched.folder !== directory)
      return yield* marked(
        librariesError(
          "This Python changed since the session started. Restart the session, then add the package again.",
        ),
        "runtime-changed",
        "identify",
      );
    const facts = yield* Effect.promise(async () => {
      const root = await resolved(target.projectRoot);
      const [compute, prefix, basePrefix, pyproject, uvLock, requirements] = await Promise.all([
        resolved(input.computeDir),
        resolved(python.prefix),
        resolved(python.basePrefix),
        exists(NodePath.join(root, "pyproject.toml")),
        exists(NodePath.join(root, "uv.lock")),
        exists(NodePath.join(root, "requirements.txt")),
      ]);
      return {
        python: {
          prefix,
          basePrefix,
          conda: python.conda,
          scientOwned: isWithin(compute, prefix),
        },
        project: { root, pyproject, uvLock, requirements },
      };
    });
    const plan = planPackageDestination(facts.python, facts.project, target.into);
    const result =
      "refused" in plan
        ? yield* marked(librariesError(plan.refused), "destination-refused", "validate")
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
