/**
 * Edit only the provider-owned skill setting, preserving unrelated bytes and replacing atomically
 * through a sibling temporary file.
 */
import type { ClaudeSettings } from "@t3tools/contracts/settings";
import type { ServerProviderSkill, ServerProviderSlashCommand } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
// Direct Node imports use the public entry; CLI packaging selects its ESM closure.
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";

const CLAUDE_REPORTED_SKILL_PREFIX = "claude://skills/";

/** Write a settings file through a sibling temporary file and one rename. */
const writeSettingsFileAtomically = Effect.fn("ScientNativeSkills.writeSettingsFileAtomically")(
  function* (input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly directory: string;
    readonly filePath: string;
    readonly temporaryPrefix: string;
    readonly contents: string;
  }) {
    const { fileSystem } = input;
    yield* fileSystem.makeDirectory(input.directory, { recursive: true });
    const temporaryPath = yield* fileSystem.makeTempFile({
      directory: input.directory,
      prefix: input.temporaryPrefix,
    });
    yield* fileSystem
      .writeFileString(temporaryPath, input.contents)
      .pipe(
        Effect.andThen(fileSystem.rename(temporaryPath, input.filePath)),
        Effect.ensuring(fileSystem.remove(temporaryPath).pipe(Effect.ignore)),
      );
  },
);

/**
 * Whether Scient may switch a discovered Claude skill on or off, or why not.
 * Only a user-scoped skill without an override, or with a plain on/off user
 * override, is writable; plugin, project, managed-policy and invocation-mode
 * overrides stay read-only.
 */
export function claudeSkillEnabledControl(
  scope: "user" | "project",
  override: { readonly source: "user" | "project" | "managed"; readonly mode: string } | undefined,
  isPlugin = false,
): Pick<ServerProviderSkill, "canSetEnabled" | "enabledReadOnlyReason"> {
  if (isPlugin) return { enabledReadOnlyReason: "Managed by Claude" };
  return scope === "user" &&
    (override === undefined ||
      (override.source === "user" && (override.mode === "on" || override.mode === "off")))
    ? { canSetEnabled: true }
    : {
        enabledReadOnlyReason:
          scope === "project"
            ? "Managed in this project"
            : override?.source === "managed"
              ? "Managed by policy"
              : override?.source === "project"
                ? "Overridden by this project"
                : "Uses a Claude invocation mode",
      };
}

/**
 * Filesystem metadata supplies personal/project scope and overrides matching SDK entries. Unmatched
 * SDK skills may be bundled without stable paths; give them stable virtual identities.
 */
export function mergeClaudeReportedSkills(
  discoveredSkills: ReadonlyArray<ServerProviderSkill>,
  reportedSkills: ReadonlyArray<ServerProviderSlashCommand>,
): ReadonlyArray<ServerProviderSkill> {
  const skillsByName = new Map<string, ServerProviderSkill>();

  for (const skill of reportedSkills) {
    const name = skill.name.trim();
    if (!name) continue;
    skillsByName.set(name.toLowerCase(), {
      name,
      path: `${CLAUDE_REPORTED_SKILL_PREFIX}${encodeURIComponent(name)}`,
      scope: "app",
      enabled: true,
      enabledReadOnlyReason: "Managed by Claude",
      ...(skill.description ? { description: skill.description } : {}),
    });
  }

  for (const skill of discoveredSkills) {
    const key = skill.name.trim().toLowerCase();
    if (!key) continue;
    const reported = skillsByName.get(key);
    const { enabledReadOnlyReason: _reportedReadOnlyReason, ...reportedMetadata } = reported ?? {};
    skillsByName.set(key, {
      ...reportedMetadata,
      ...skill,
    });
  }

  return [...skillsByName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

const CLAUDE_SKILL_SETTINGS_ERROR_TAG = "ClaudeSkillSettingsError";
class ClaudeSkillSettingsError extends Schema.TaggedError<ClaudeSkillSettingsError>()(
  CLAUDE_SKILL_SETTINGS_ERROR_TAG,
  {
    cause: Schema.optional(Schema.Defect()),
    detail: Schema.String,
  },
) {}

/**
 * Persist one user-scoped Claude skill override without rewriting unrelated
 * JSONC settings or comments. Higher-precedence project and managed settings
 * remain authoritative and are caught by the shared refresh/readback gate.
 */
export const makeSetClaudeSkillEnabled = <R>(
  resolveClaudeConfigDirPath: (
    config: Pick<ClaudeSettings, "homePath">,
    environment: NodeJS.ProcessEnv,
    cwd?: string,
  ) => Effect.Effect<string, never, R>,
) =>
  Effect.fn("setClaudeSkillEnabled")(function* (input: {
    readonly config: Pick<ClaudeSettings, "homePath">;
    readonly environment: NodeJS.ProcessEnv;
    readonly cwd?: string | undefined;
    readonly name: string;
    readonly scope?: string | undefined;
    readonly enabled: boolean;
  }) {
    if (input.scope !== "user") {
      return yield* new ClaudeSkillSettingsError({
        detail: "Only user-scoped Claude skills can be changed from External skills.",
      });
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configDirPath = yield* resolveClaudeConfigDirPath(
      input.config,
      input.environment,
      input.cwd,
    );
    const settingsPath = path.join(configDirPath, "settings.json");
    const contents = yield* fileSystem.readFileString(settingsPath).pipe(
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeed("{}\n") : Effect.fail(error),
      }),
      Effect.mapError(
        (cause) =>
          new ClaudeSkillSettingsError({
            cause,
            detail: "Claude's user settings could not be read.",
          }),
      ),
    );

    const parseErrors: ParseError[] = [];
    const parsedSettings = parse(contents, parseErrors, {
      allowTrailingComma: true,
      disallowComments: false,
    });
    if (
      parseErrors.length > 0 ||
      typeof parsedSettings !== "object" ||
      parsedSettings === null ||
      Array.isArray(parsedSettings)
    ) {
      return yield* new ClaudeSkillSettingsError({
        detail: "Claude's user settings contain invalid JSON and were not changed.",
      });
    }

    const lineEnding = contents.includes("\r\n") ? "\r\n" : "\n";
    const updated = applyEdits(
      contents,
      modify(contents, ["skillOverrides", input.name], input.enabled ? "on" : "off", {
        formattingOptions: { insertSpaces: true, tabSize: 2, eol: lineEnding },
      }),
    );
    yield* writeSettingsFileAtomically({
      fileSystem,
      directory: configDirPath,
      filePath: settingsPath,
      temporaryPrefix: ".settings.json.scient-",
      contents: updated,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ClaudeSkillSettingsError({
            cause,
            detail: "Claude's user skill setting could not be saved.",
          }),
      ),
    );

    return { effectiveEnabled: input.enabled };
  });
