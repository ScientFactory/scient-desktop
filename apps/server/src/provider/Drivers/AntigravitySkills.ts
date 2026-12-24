import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { compareEntryNames, resolveEntryType } from "@t3tools/shared/directoryEntries";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { quoteColonPlainScalars } from "./skillFrontmatter.ts";

/** Match Python os.path.expanduser: USERPROFILE, then HOMEDRIVE+HOMEPATH on Windows; HOME elsewhere. */
export function resolveAntigravityUserHome(
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
  home: string,
): string {
  if (platform === "win32") {
    if (environment.USERPROFILE) return environment.USERPROFILE;
    if (environment.HOMEDRIVE && environment.HOMEPATH) {
      return `${environment.HOMEDRIVE}${environment.HOMEPATH}`;
    }
    return home;
  }
  return environment.HOME || home;
}

/** Global ~/.gemini skill directories; ~/.agents/skills is ignored because .agents/skills is project-only. */
export function antigravityUserSkillDirectories(
  path: Path.Path,
  geminiHome: string,
): readonly [configSkills: string, cliSkills: string] {
  return [
    path.join(geminiHome, "config", "skills"),
    path.join(geminiHome, "antigravity-cli", "skills"),
  ];
}

/** Scope of the skills agy bundles. agy activates only some of them, and lists those as commands. */
export const ANTIGRAVITY_BUILTIN_SKILL_SCOPE = "system";

const MAX_SKILL_BYTES = 1_000_000;
const MAX_SCAN_BYTES = 8_000_000;
const MAX_SCAN_ENTRIES = 10_000;
const MAX_INHERIT_DEPTH = 10;
// Typical frontmatter fits in one chunk, so most skills cost about this much of the scan budget.
const SKILL_READ_CHUNK_BYTES = 1024;

const SkillFrontmatter = Schema.Struct({
  name: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeSkillFrontmatter = Schema.decodeUnknownSync(SkillFrontmatter);
// SCIENT-FORK:START — discover documented plugin skill components without their other authority.
// agy reads only the first manifest present, and skips the plugin when that one does not parse.
export const ANTIGRAVITY_PLUGIN_MANIFEST_PATHS = [
  [".antigravity-plugin", "plugin.json"],
  [".gemini-plugin", "plugin.json"],
  ["plugin.json"],
] as const;
// agy ignores `skills` in an Agent Plugins manifest while its enable-agent-plugins-spec flag is on.
const AGENT_PLUGINS_SCHEMA_PREFIX = "https://agent-plugins.org/schemas/";
const decodePluginManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      $schema: Schema.optional(Schema.Unknown),
      disabled: Schema.optional(Schema.Boolean),
      skills: Schema.optional(
        Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
      ),
    }),
  ),
);
const SkillConfigEntry = Schema.Struct({
  path: Schema.String,
  include_only: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  exclude: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
});
const decodeSkillsConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      inherits: Schema.optional(Schema.NullOr(Schema.Array(SkillConfigEntry))),
      entries: Schema.optional(Schema.NullOr(Schema.Array(SkillConfigEntry))),
    }),
  ),
);
const decodePluginPreferences = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      plugins: Schema.optional(
        Schema.Record(Schema.String, Schema.Struct({ enabled: Schema.optional(Schema.Boolean) })),
      ),
    }),
  ),
);

/** Global plugins loaded by Antigravity 2.0 and the standalone IDE. */
function antigravityUserPluginDirectory(path: Path.Path, geminiHome: string): string {
  return path.join(geminiHome, "config", "plugins");
}

// SCIENT-FORK:END
export class AntigravitySkillsProbeError extends Schema.TaggedError<AntigravitySkillsProbeError>()(
  "AntigravitySkillsProbeError",
  {
    reason: Schema.Literals(["scan-budget-exhausted", "filesystem-error"]),
    path: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "scan-budget-exhausted"
      ? `Antigravity skill discovery exceeded its scan limit at '${this.path}'.`
      : `Antigravity could not read skills at '${this.path}'.`;
  }
}

interface ScanBudget {
  remainingBytes: number;
  remainingEntries: number;
}

// A symlink loop (ELOOP, mapped to BadResource) resolves nowhere, like a dangling link.
const isSymlinkLoop = ({ reason }: PlatformError.PlatformError) =>
  reason._tag === "BadResource" &&
  typeof reason.cause === "object" &&
  reason.cause !== null &&
  "code" in reason.cause &&
  reason.cause.code === "ELOOP";

const readIfPresent = <A, R>(
  effect: Effect.Effect<A, PlatformError.PlatformError, R>,
  path: string,
) =>
  effect.pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound" || isSymlinkLoop(cause)
          ? Effect.undefined
          : Effect.fail(
              new AntigravitySkillsProbeError({ reason: "filesystem-error", path, cause }),
            ),
    }),
  );

type ParseYamlDocument = typeof import("yaml").parse;

function parseSkillFrontmatter(
  contents: string,
  fileName: string,
  parseYamlDocument: ParseYamlDocument,
) {
  const start = contents.indexOf("---");
  if (start === -1) return undefined;
  const end = contents.indexOf("---", start + 3);
  if (end === -1) return undefined;
  const yaml = contents.slice(start + 3, end).trim();
  // Antigravity reads plain scalar names and descriptions as text.
  const parse = (source: string) =>
    parseYamlDocument(source, { schema: "failsafe", customTags: ["null"] }) ?? {};
  try {
    let document: unknown;
    try {
      document = parse(yaml);
    } catch {
      // agy loads plain scalars containing ': ', which YAML rejects.
      document = parse(quoteColonPlainScalars(yaml));
    }
    const frontmatter = decodeSkillFrontmatter(document);
    const name = frontmatter.name || fileName.slice(0, -3);
    const description = frontmatter.description?.trim();
    // Native names are not trimmed. Do not rename one to fit the picker contract.
    if (!name || name !== name.trim()) return undefined;
    return { name, ...(description ? { description } : {}) };
  } catch {
    return undefined;
  }
}

/** The native loader orders child paths with Go's URL.EscapedPath encoding. */
function skillPathSortKey(entry: string) {
  return encodeURI(entry).replace(
    /[!'()*?#]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

const DASH = 0x2d;

/** Finds the byte offset after the second `---`, as parseSkillFrontmatter's indexOf calls do. */
function makeFrontmatterEndFinder() {
  let bytesSeen = 0;
  let dashes = 0;
  let markers = 0;
  return (chunk: Uint8Array) => {
    for (const byte of chunk) {
      bytesSeen += 1;
      dashes = byte === DASH ? dashes + 1 : 0;
      if (dashes === 3) {
        dashes = 0;
        markers += 1;
        if (markers === 2) return bytesSeen;
      }
    }
    return undefined;
  };
}

/** Reads through the frontmatter only, so skill bodies do not spend the scan budget. */
const readSkillFrontmatter = Effect.fn("readAntigravitySkill")(function* (
  skillPath: string,
  budget: ScanBudget,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* readIfPresent(fileSystem.stat(skillPath), skillPath);
  if (info?.type !== "File") return undefined;

  const byteLimit = Math.min(MAX_SKILL_BYTES, budget.remainingBytes);
  const findFrontmatterEnd = makeFrontmatterEndFinder();
  let frontmatterEnd: number | undefined;
  const chunks = yield* readIfPresent(
    fileSystem
      .stream(skillPath, { bytesToRead: byteLimit + 1, chunkSize: SKILL_READ_CHUNK_BYTES })
      .pipe(
        Stream.takeUntil((chunk) => (frontmatterEnd = findFrontmatterEnd(chunk)) !== undefined),
        Stream.runCollect,
      ),
    skillPath,
  );
  if (chunks === undefined) return undefined;
  const bytes = Buffer.concat(chunks);
  budget.remainingBytes -= bytes.byteLength;
  if ((frontmatterEnd ?? bytes.byteLength) > byteLimit) {
    return yield* new AntigravitySkillsProbeError({
      reason: "scan-budget-exhausted",
      path: skillPath,
    });
  }
  return bytes.toString("utf8", 0, frontmatterEnd);
});

interface SkillEntryFilter {
  readonly includeGroups: ReadonlyArray<ReadonlyArray<string>>;
  readonly excludeNames: ReadonlyArray<string>;
}

const EMPTY_SKILL_FILTER: SkillEntryFilter = {
  includeGroups: [],
  excludeNames: [],
};

function matchesSkillFilter(entry: string, filter: SkillEntryFilter): boolean {
  for (const group of filter.includeGroups) {
    if (!group.includes(entry)) return false;
  }
  return !filter.excludeNames.includes(entry);
}

function narrowSkillFilter(
  parent: SkillEntryFilter,
  entry: typeof SkillConfigEntry.Type,
): SkillEntryFilter {
  const includeGroups =
    entry.include_only && entry.include_only.length > 0
      ? [...parent.includeGroups, entry.include_only]
      : parent.includeGroups;
  const excludeNames =
    entry.exclude && entry.exclude.length > 0
      ? [...parent.excludeNames, ...entry.exclude]
      : parent.excludeNames;
  return { includeGroups, excludeNames };
}

/**
 * agy 1.5.30+ expands `~` and `~<separator>` to the home folder; `~name` stays relative. `home` is
 * unset for an older agy, and for a workspace config: agy loads nothing outside the workspace from one.
 */
function resolveSkillsConfigPath(
  path: Path.Path,
  rawPath: string,
  baseDir: string,
  home: string | undefined,
): string {
  if (
    home !== undefined &&
    (rawPath === "~" ||
      rawPath.startsWith("~/") ||
      (path.sep === "\\" && rawPath.startsWith("~\\")))
  ) {
    return path.join(home, rawPath.slice(1));
  }
  return path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(baseDir, rawPath);
}

/** Keep read errors typed so workspace snapshots cannot cache partial results.
 * The first valid same-name skill wins; loose roots load only immediate children,
 * and plugin skills retain their manifest namespace. */
export const discoverAntigravitySkills = Effect.fn("discoverAntigravitySkills")(function* (input: {
  readonly cwd?: string;
  readonly userHome: string;
  /** The instance's GEMINI_HOME, where agy loads plugins from. */
  readonly profileDirectory: string;
  /** Whether this agy expands a leading `~` in the user's skills.json (1.5.30+). */
  readonly expandsHome: boolean;
}): Effect.fn.Return<
  ReadonlyArray<ServerProviderSkill>,
  AntigravitySkillsProbeError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const [configSkills, cliSkills] = antigravityUserSkillDirectories(
    path,
    path.join(input.userHome, ".gemini"),
  );
  const userGeminiHome = path.join(input.userHome, ".gemini");
  const globalPlugins = antigravityUserPluginDirectory(path, userGeminiHome);
  const [profileConfigSkills, profileCliSkills] = antigravityUserSkillDirectories(
    path,
    input.profileDirectory,
  );
  const userRoot = (directory: string) => ({ directory, scope: "user", agentRoot: false });
  const userSkillRoots = Effect.fn("antigravityUserSkillRoots")(function* (
    profile: string,
    global: string,
  ) {
    const info = yield* readIfPresent(fileSystem.lstat(profile), profile);
    if (info?.type === "SymbolicLink") {
      const target = yield* readIfPresent(fileSystem.readLink(profile), profile);
      const root = target === undefined ? global : path.resolve(path.dirname(profile), target);
      // Before profile preparation, a custom link and the global root can both supply skills.
      if (root !== global) return [userRoot(root), userRoot(global)];
    }
    if (info?.type !== "Directory") return [userRoot(global)];
    const entries = yield* readIfPresent(fileSystem.readDirectory(profile), profile);
    return [userRoot(entries?.length ? profile : global)];
  });
  const roots = [
    ...(yield* userSkillRoots(profileConfigSkills, configSkills)),
    // SCIENT-FORK:START — a machine-wide scan has no project, so only the user roots apply.
    ...(input.cwd
      ? [
          {
            directory: path.resolve(input.cwd, ".gemini", "skills"),
            scope: "project",
            agentRoot: false,
          },
        ]
      : []),
    // SCIENT-FORK:END
    ...(yield* userSkillRoots(profileCliSkills, cliSkills)),
    // SCIENT-FORK:START — a machine-wide scan has no project, so only the user roots apply.
    ...(input.cwd
      ? [
          {
            directory: path.resolve(input.cwd, ".agents", "skills"),
            scope: "project",
            agentRoot: true,
          },
          {
            directory: path.resolve(input.cwd, ".agent", "skills"),
            scope: "project",
            agentRoot: true,
          },
        ]
      : []),
    // SCIENT-FORK:END
  ];
  const budget: ScanBudget = {
    remainingBytes: MAX_SCAN_BYTES,
    remainingEntries: MAX_SCAN_ENTRIES,
  };
  const skillsByName = new Map<string, ServerProviderSkill>();
  // The profile's skills.json references the global roots again; names are first-wins, so rescanning
  // a directory already scanned unfiltered adds nothing and only spends the budget.
  const scannedDirectories = new Set<string>();

  const addSkillFile = Effect.fn("addAntigravitySkillFile")(function* (
    skillPath: string,
    scope: string,
    pluginName?: string,
  ) {
    const fileName = path.basename(skillPath);
    if (fileName.toLowerCase() !== "skill.md" || !fileName.endsWith(".md")) return;
    const contents = yield* readSkillFrontmatter(skillPath, budget);
    if (contents === undefined || !contents.includes("---")) return;
    const { parse: parseYamlDocument } = yield* Effect.promise(() => import("yaml"));
    const skill = parseSkillFrontmatter(contents, fileName, parseYamlDocument);
    if (!skill) return;
    // SCIENT-FORK:START — a plugin skill's manifest namespace is part of its name, so it neither
    // collides with nor hides a same-name user skill; the picker shows the same name.
    const name = pluginName ? `${pluginName}:${skill.name}` : skill.name;
    if (skillsByName.has(name)) return;
    skillsByName.set(name, {
      ...skill,
      name,
      path: skillPath,
      scope,
      enabled: true,
    });
    // SCIENT-FORK:END
  });

  const scanDirectory = Effect.fn("scanAntigravitySkillDirectory")(function* (
    directory: string,
    scope: string,
    mode: "directory" | "agent-root" | "child" | "manifest",
    filter: SkillEntryFilter = EMPTY_SKILL_FILTER,
    pluginName?: string,
    entryType: FileSystem.File.Type = "Unknown",
  ): Effect.fn.Return<void, AntigravitySkillsProbeError, FileSystem.FileSystem> {
    const type = yield* readIfPresent(
      resolveEntryType(fileSystem, directory, entryType),
      directory,
    );
    if (type === "File" && mode === "manifest") {
      if (budget.remainingEntries === 0) {
        return yield* new AntigravitySkillsProbeError({
          reason: "scan-budget-exhausted",
          path: directory,
        });
      }
      budget.remainingEntries -= 1;
      if (matchesSkillFilter(path.basename(path.dirname(directory)), filter)) {
        yield* addSkillFile(directory, scope, pluginName);
      }
      return;
    }
    if (type !== "Directory") return;
    if (pluginName === undefined && (mode === "directory" || mode === "manifest")) {
      const resolvedDirectory = path.resolve(directory);
      if (scannedDirectories.has(resolvedDirectory)) return;
      if (filter.includeGroups.length === 0 && filter.excludeNames.length === 0) {
        scannedDirectories.add(resolvedDirectory);
      }
    }
    const entries = yield* readIfPresent(fileSystem.readDirectoryEntries(directory), directory);
    if (entries === undefined) return;
    if (entries.length > budget.remainingEntries) {
      return yield* new AntigravitySkillsProbeError({
        reason: "scan-budget-exhausted",
        path: directory,
      });
    }
    budget.remainingEntries -= entries.length;

    const sortedEntries = entries.toSorted(compareEntryNames);
    const skillFileName = sortedEntries.find(({ name }) => name.toLowerCase() === "skill.md")?.name;
    // agy treats the automatic .agent(s)/skills roots as collections.
    if (skillFileName !== undefined && mode !== "agent-root") {
      if (matchesSkillFilter(path.basename(directory), filter)) {
        yield* addSkillFile(path.join(directory, skillFileName), scope, pluginName);
      }
      return;
    }
    if (mode !== "child") {
      const children = sortedEntries
        .filter(({ name, type }) => type !== "File" && matchesSkillFilter(name, filter))
        .map(({ name, type }) => ({ name, type, sortKey: skillPathSortKey(name) }))
        .sort((left, right) =>
          left.sortKey < right.sortKey ? -1 : left.sortKey > right.sortKey ? 1 : 0,
        );
      for (const { name, type } of children) {
        yield* scanDirectory(
          path.join(directory, name),
          scope,
          "child",
          EMPTY_SKILL_FILTER,
          pluginName,
          type,
        );
      }
    }
  });

  /** The manifest agy reads, with the skill folders it adds; undefined when agy skips the plugin. */
  const readPluginManifest = Effect.fn("readAntigravityPluginManifest")(function* (
    pluginDirectory: string,
  ): Effect.fn.Return<
    | {
        readonly name: string;
        readonly disabled: boolean;
        readonly skillPaths: ReadonlyArray<string>;
      }
    | undefined,
    AntigravitySkillsProbeError,
    FileSystem.FileSystem
  > {
    for (const segments of ANTIGRAVITY_PLUGIN_MANIFEST_PATHS) {
      const manifestPath = path.join(pluginDirectory, ...segments);
      const info = yield* readIfPresent(fileSystem.stat(manifestPath), manifestPath);
      if (info?.type !== "File") continue;
      if (info.size > BigInt(Math.min(MAX_SKILL_BYTES, budget.remainingBytes))) {
        return yield* new AntigravitySkillsProbeError({
          reason: "scan-budget-exhausted",
          path: manifestPath,
        });
      }
      const raw = yield* readIfPresent(fileSystem.readFileString(manifestPath), manifestPath);
      if (raw === undefined) return undefined;
      budget.remainingBytes -= Buffer.byteLength(raw, "utf8");
      const manifest = decodePluginManifest(raw.replace(/^\uFEFF/, ""));
      if (Option.isNone(manifest)) return undefined;
      const { name, $schema, disabled, skills } = manifest.value;
      const skillPaths =
        typeof $schema === "string" && $schema.startsWith(AGENT_PLUGINS_SCHEMA_PREFIX)
          ? []
          : (typeof skills === "string" ? [skills] : (skills ?? [])).map((entry) =>
              path.resolve(pluginDirectory, entry),
            );
      return { name, disabled: disabled === true, skillPaths };
    }
    return undefined;
  });

  const scanPluginDirectory = Effect.fn("scanAntigravityPluginDirectory")(function* (
    directory: string,
    // Each plugin's config.json switch, by directory or manifest name.
    switches: ReadonlyMap<string, boolean> = new Map(),
  ): Effect.fn.Return<void, AntigravitySkillsProbeError, FileSystem.FileSystem> {
    const info = yield* readIfPresent(fileSystem.stat(directory), directory);
    if (info?.type !== "Directory") return;
    const entries = yield* readIfPresent(fileSystem.readDirectoryEntries(directory), directory);
    if (entries === undefined) return;
    if (entries.length > budget.remainingEntries) {
      return yield* new AntigravitySkillsProbeError({
        reason: "scan-budget-exhausted",
        path: directory,
      });
    }
    budget.remainingEntries -= entries.length;

    for (const { name: entry, type } of entries.toSorted(compareEntryNames)) {
      if (switches.get(entry) === false) continue;
      const pluginDirectory = path.join(directory, entry);
      // A stray file such as .DS_Store is not a plugin; reading beneath it would fail the scan.
      const entryInfo = yield* readIfPresent(
        resolveEntryType(fileSystem, pluginDirectory, type),
        pluginDirectory,
      );
      if (entryInfo !== "Directory") continue;
      const manifest = yield* readPluginManifest(pluginDirectory);
      if (manifest === undefined) continue;
      const pluginName = manifest.name.trim();
      if (!pluginName || switches.get(pluginName) === false) continue;
      // agy skips a manifest-disabled plugin unless config.json enables it.
      if (manifest.disabled && switches.get(entry) !== true && switches.get(pluginName) !== true)
        continue;
      yield* scanDirectory(
        path.join(pluginDirectory, "skills"),
        "plugin",
        "directory",
        EMPTY_SKILL_FILTER,
        pluginName,
      );
      for (const skillPath of manifest.skillPaths) {
        yield* scanDirectory(skillPath, "plugin", "manifest", EMPTY_SKILL_FILTER, pluginName);
      }
    }
  });

  const scanSkillsConfig = Effect.fn("scanAntigravitySkillsConfig")(function* (
    configPath: string,
    baseDir: string,
    home: string | undefined,
    scope: string,
    filter: SkillEntryFilter,
    visitedConfigs: ReadonlySet<string>,
    depth: number,
  ): Effect.fn.Return<void, AntigravitySkillsProbeError, FileSystem.FileSystem> {
    if (depth > MAX_INHERIT_DEPTH) return;
    const resolvedConfigPath = path.resolve(configPath);
    if (visitedConfigs.has(resolvedConfigPath)) return;
    const configInfo = yield* readIfPresent(
      fileSystem.stat(resolvedConfigPath),
      resolvedConfigPath,
    );
    if (configInfo?.type !== "File") return;
    const byteLimit = Math.min(MAX_SKILL_BYTES, budget.remainingBytes);
    if (configInfo.size > BigInt(byteLimit)) {
      return yield* new AntigravitySkillsProbeError({
        reason: "scan-budget-exhausted",
        path: resolvedConfigPath,
      });
    }
    const raw = yield* readIfPresent(
      fileSystem.readFileString(resolvedConfigPath),
      resolvedConfigPath,
    );
    if (raw === undefined) return;
    budget.remainingBytes -= Buffer.byteLength(raw, "utf8");
    const parsed = decodeSkillsConfig(raw);
    if (parsed._tag === "None") return;

    const nextVisited = new Set(visitedConfigs);
    nextVisited.add(resolvedConfigPath);
    for (const inherited of parsed.value.inherits ?? []) {
      const inheritedPath = resolveSkillsConfigPath(path, inherited.path, baseDir, home);
      yield* scanSkillsConfig(
        inheritedPath,
        path.dirname(inheritedPath),
        home,
        scope,
        narrowSkillFilter(filter, inherited),
        nextVisited,
        depth + 1,
      );
    }
    for (const entry of parsed.value.entries ?? []) {
      const entryDirectory = resolveSkillsConfigPath(path, entry.path, baseDir, home);
      yield* scanDirectory(entryDirectory, scope, "manifest", narrowSkillFilter(filter, entry));
    }
  });

  for (const root of roots) {
    yield* scanDirectory(root.directory, root.scope, root.agentRoot ? "agent-root" : "directory");
  }

  const projectDirectory = input.cwd;
  for (const config of [
    // SCIENT-FORK: a machine-wide scan has no project, so only the user configs apply.
    ...(projectDirectory === undefined
      ? []
      : [
          {
            configPath: path.resolve(projectDirectory, ".agents", "skills.json"),
            baseDir: projectDirectory,
            home: undefined,
            scope: "project",
          },
          {
            configPath: path.resolve(projectDirectory, ".agent", "skills.json"),
            baseDir: projectDirectory,
            home: undefined,
            scope: "project",
          },
        ]),
    // agy loads this one (GEMINI_HOME); at launch it references ~/.gemini's skill roots and skills.json.
    {
      configPath: path.join(input.profileDirectory, "config", "skills.json"),
      baseDir: path.join(input.profileDirectory, "config"),
      home: input.expandsHome ? input.userHome : undefined,
      scope: "user",
    },
    {
      configPath: path.join(input.userHome, ".gemini", "config", "skills.json"),
      baseDir: path.join(input.userHome, ".gemini", "config"),
      home: input.expandsHome ? input.userHome : undefined,
      scope: "user",
    },
  ]) {
    yield* scanSkillsConfig(
      config.configPath,
      config.baseDir,
      config.home,
      config.scope,
      EMPTY_SKILL_FILTER,
      new Set(),
      0,
    );
  }

  // SCIENT-FORK:START — the instance profile is where a paired runtime loads plugins; Scient
  // keeps each plugin's manifest namespace there too and skips plugins a config turns off.
  // A config that cannot be read leaves out only the plugins whose switches it holds; the
  // other skills still load.
  const readPluginSwitches = Effect.fn("readAntigravityPluginSwitches")(function* (
    configDirectory: string,
  ) {
    const configPath = path.join(configDirectory, "config.json");
    const configInfo = yield* readIfPresent(fileSystem.stat(configPath), configPath).pipe(
      Effect.orElseSucceed(() => null),
    );
    const config =
      configInfo === null ||
      (configInfo?.type === "File" && configInfo.size > BigInt(MAX_SKILL_BYTES))
        ? null
        : configInfo?.type === "File"
          ? yield* readIfPresent(fileSystem.readFileString(configPath), configPath).pipe(
              Effect.orElseSucceed(() => null),
            )
          : undefined;
    if (config === null) return null;
    const preferences = config === undefined ? undefined : decodePluginPreferences(config);
    return new Map(
      Object.entries(
        (preferences?._tag === "Some" ? preferences.value.plugins : undefined) ?? {},
      ).flatMap(([name, plugin]) =>
        plugin.enabled === undefined ? [] : [[name, plugin.enabled] as const],
      ),
    );
  });
  // `agy plugin disable` records its switch in the user's config, not the instance profile.
  const userPluginSwitches = yield* readPluginSwitches(path.join(userGeminiHome, "config"));
  const profilePlugins = path.join(input.profileDirectory, "config", "plugins");
  const profilePluginEntries = yield* readIfPresent(
    fileSystem.readDirectory(profilePlugins),
    profilePlugins,
  );
  if (
    userPluginSwitches !== null &&
    profilePluginEntries !== undefined &&
    profilePluginEntries.length > 0
  ) {
    const profilePluginSwitches = yield* readPluginSwitches(
      path.join(input.profileDirectory, "config"),
    );
    if (profilePluginSwitches !== null) {
      // Either config turning a plugin off keeps it off.
      const switches = new Map(profilePluginSwitches);
      for (const [name, enabled] of userPluginSwitches) {
        if (switches.get(name) !== false) switches.set(name, enabled);
      }
      yield* scanPluginDirectory(profilePlugins, switches);
    }
  }
  if (userPluginSwitches !== null) yield* scanPluginDirectory(globalPlugins, userPluginSwitches);
  // SCIENT-FORK:END
  if (input.cwd) {
    yield* scanPluginDirectory(path.resolve(input.cwd, ".agents", "plugins"));
  }
  // agy unpacks its bundled skills into GEMINI_HOME. Scanned last so a user's skill of the same name
  // wins, and optional: one it cannot read, or a budget already spent, keeps the skills found so far.
  yield* scanDirectory(
    path.join(input.profileDirectory, "antigravity-acp", "builtin", "skills"),
    ANTIGRAVITY_BUILTIN_SKILL_SCOPE,
    "directory",
  ).pipe(Effect.catchTags({ AntigravitySkillsProbeError: () => Effect.void }));
  return [...skillsByName.values()].sort((left, right) => left.name.localeCompare(right.name));
});
