import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { ForwardCompatibleArray, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const ProviderOptionDescriptorType = Schema.Literals(["select", "boolean"]);
export type ProviderOptionDescriptorType = typeof ProviderOptionDescriptorType.Type;

export const ProviderOptionSelectionValue = Schema.Union([TrimmedNonEmptyString, Schema.Boolean]);
export type ProviderOptionSelectionValue = typeof ProviderOptionSelectionValue.Type;

export const ProviderOptionSelection = Schema.Struct({
  id: TrimmedNonEmptyString,
  value: ProviderOptionSelectionValue,
});
export type ProviderOptionSelection = typeof ProviderOptionSelection.Type;

export const ProviderOptionChoice = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  isDefault: Schema.optional(Schema.Boolean),
  /** Values of the model's other options that cannot run with this choice. One side names the pair. */
  conflictsWith: Schema.optional(Schema.Array(ProviderOptionSelection)),
});
export type ProviderOptionChoice = typeof ProviderOptionChoice.Type;

const ProviderOptionDescriptorBase = {
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
} as const;

export const SelectProviderOptionDescriptor = Schema.Struct({
  ...ProviderOptionDescriptorBase,
  type: Schema.Literal("select"),
  options: Schema.Array(ProviderOptionChoice),
  /** Preserve unavailable saved choices for display and provider-side validation. */
  strictSelection: Schema.optional(Schema.Boolean),
  /** Resolve a concrete next-turn effort and dispatch it, even without a saved choice. */
  concreteReasoning: Schema.optional(Schema.Boolean),
  /** Provider-owned label when a strict selection has no current or default value. */
  emptySelectionLabel: Schema.optional(TrimmedNonEmptyString),
  currentValue: Schema.optional(TrimmedNonEmptyString),
  promptInjectedValues: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /**
   * `reasoning` marks the reasoning control when its id is an agent's own, such as an ACP
   * `thought_level`. `mode` marks the agent's own session mode, which can skip approvals.
   */
  role: Schema.optional(Schema.Literals(["reasoning", "mode"])),
});
export type SelectProviderOptionDescriptor = typeof SelectProviderOptionDescriptor.Type;

export const BooleanProviderOptionDescriptor = Schema.Struct({
  ...ProviderOptionDescriptorBase,
  type: Schema.Literal("boolean"),
  currentValue: Schema.optional(Schema.Boolean),
  role: Schema.optional(Schema.Literal("mode")),
});
export type BooleanProviderOptionDescriptor = typeof BooleanProviderOptionDescriptor.Type;

export const ProviderOptionDescriptor = Schema.Union([
  SelectProviderOptionDescriptor,
  BooleanProviderOptionDescriptor,
]);
export type ProviderOptionDescriptor = typeof ProviderOptionDescriptor.Type;

const LegacyProviderOptionSelectionsObject = Schema.Record(Schema.String, Schema.Unknown);

const ProviderOptionSelectionsFromLegacyObject = LegacyProviderOptionSelectionsObject.pipe(
  Schema.decodeTo(
    Schema.Array(ProviderOptionSelection),
    SchemaTransformation.transformEffect({
      decode: (record) => Effect.succeed(coerceLegacyOptionsObjectToArray(record)),
      encode: (selections) => Effect.succeed(canonicalSelectionsToLegacyObject(selections)),
    }),
  ),
);

export const ProviderOptionSelections = Schema.Union([
  Schema.Array(ProviderOptionSelection),
  ProviderOptionSelectionsFromLegacyObject,
]);
export type ProviderOptionSelections = typeof ProviderOptionSelections.Type;

function coerceLegacyOptionsObjectToArray(
  record: Record<string, unknown>,
): ReadonlyArray<ProviderOptionSelection> {
  const entries: Array<ProviderOptionSelection> = [];
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const id = typeof rawKey === "string" ? rawKey.trim() : "";
    if (id.length === 0) continue;
    if (typeof rawValue === "string") {
      const trimmed = rawValue.trim();
      if (trimmed.length > 0) entries.push({ id, value: trimmed });
    } else if (typeof rawValue === "boolean") {
      entries.push({ id, value: rawValue });
    }
  }
  return entries;
}

function canonicalSelectionsToLegacyObject(
  selections: ReadonlyArray<ProviderOptionSelection>,
): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const { id, value } of selections) {
    out[id] = value;
  }
  return out;
}

export const ModelCapabilities = Schema.Struct({
  optionDescriptors: Schema.optional(Schema.Array(ProviderOptionDescriptor)),
  /** Sent in place of `optionDescriptors` to clients that ask for `modelCapabilityProfiles`. */
  optionProfileId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ModelCapabilities = typeof ModelCapabilities.Type;

export const ModelCapabilityProfiles = Schema.Record(
  TrimmedNonEmptyString,
  ForwardCompatibleArray(ProviderOptionDescriptor),
);
export type ModelCapabilityProfiles = typeof ModelCapabilityProfiles.Type;

export const CustomModelEntry = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: Schema.optional(TrimmedNonEmptyString),
  capabilities: Schema.optional(ModelCapabilities),
});
export type CustomModelEntry = typeof CustomModelEntry.Type;

export const CustomModelSetting = Schema.Union([Schema.String, CustomModelEntry]);
export type CustomModelSetting = typeof CustomModelSetting.Type;

const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
const COPILOT_DRIVER_KIND = ProviderDriverKind.make("githubCopilot");
const CURSOR_DRIVER_KIND = ProviderDriverKind.make("cursor");
const GROK_DRIVER_KIND = ProviderDriverKind.make("grok");
const FX_DRIVER_KIND = ProviderDriverKind.make("fx");
const KIRO_DRIVER_KIND = ProviderDriverKind.make("kiro");
const MUSE_DRIVER_KIND = ProviderDriverKind.make("muse");
const PI_DRIVER_KIND = ProviderDriverKind.make("pi");
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const OPENCODE_DRIVER_KIND = ProviderDriverKind.make("opencode");
const DROID_DRIVER_KIND = ProviderDriverKind.make("droid");
const OMP_DRIVER_KIND = ProviderDriverKind.make("omp");
const SCIENT_DRIVER_KIND = ProviderDriverKind.make("scient");
const ANTIGRAVITY_DRIVER_KIND = ProviderDriverKind.make("antigravity");

export const DEFAULT_MODEL = "gpt-6.3-astra";

/** First model present in model/list wins; otherwise use Codex's isDefault. */
export const PREFERRED_DEFAULT_CODEX_MODELS: ReadonlyArray<string> = [
  DEFAULT_MODEL,
  // SCIENT-FORK:START — never fall to the smallest tier.
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-astra",
  // SCIENT-FORK:END
];
export const PREFERRED_DEFAULT_ANTIGRAVITY_MODELS: ReadonlyArray<string> = [
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.1-pro",
  "gemini-3.5-flash",
];
export const DEFAULT_TEXT_GENERATION_MODEL = "gpt-6-luna";
/** The model an Antigravity instance advertises as its default. Never send this ID to ACP. */
export const ANTIGRAVITY_DEFAULT_MODEL = "antigravity-default";
/**
 * Keep the model Droid starts a session with (its default, which Droid's
 * discovery marks `isDefault`). Never sent to Droid as a model id. Only text
 * generation uses it: conversation defaults come from the shared automatic
 * model policy, which resolves this marker to that same reported default.
 */
export const DROID_DEFAULT_MODEL = "droid-default";
/** Resolve from this Pi instance's discovered catalog before background generation. */
export const PI_DEFAULT_TEXT_GENERATION_MODEL = "pi-default";
/** Resolve from this Oh My Pi instance's discovered catalog before background generation. */
export const OMP_DEFAULT_TEXT_GENERATION_MODEL = "omp-default";
/** Resolve from this Scient Agent instance's discovered catalog before background generation. */
export const SCIENT_DEFAULT_TEXT_GENERATION_MODEL = "scient-default";
export const DEFAULT_TEXT_GENERATION_REASONING_EFFORT = "low";

/** Let Muse pick the account's default model. Never send this ID to Muse. */
export const MUSE_DEFAULT_MODEL = "default";

export const DEFAULT_MODEL_BY_PROVIDER: Partial<Record<ProviderDriverKind, string>> = {
  [CODEX_DRIVER_KIND]: DEFAULT_MODEL,
  [CLAUDE_DRIVER_KIND]: "claude-opus-5-6",
  [CURSOR_DRIVER_KIND]: "auto",
  // Scient keeps its own OpenCode default: upstream moved to an older slug.
  [OPENCODE_DRIVER_KIND]: "openai/gpt-6.3-astra",
  [ANTIGRAVITY_DRIVER_KIND]: ANTIGRAVITY_DEFAULT_MODEL,
  [COPILOT_DRIVER_KIND]: "auto",
  [FX_DRIVER_KIND]: "default",
  // Keeps the Kiro session's current model; real models come from its `model` config option.
  [KIRO_DRIVER_KIND]: "default",
  [MUSE_DRIVER_KIND]: MUSE_DEFAULT_MODEL,
  [ACP_REGISTRY_DRIVER_KIND]: "default",
  // "default" defers to the user's own Pi settings.json model selection.
  [PI_DRIVER_KIND]: "default",
};

export const DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER: Partial<
  Record<ProviderDriverKind, string>
> = {
  [CODEX_DRIVER_KIND]: DEFAULT_TEXT_GENERATION_MODEL,
  [ANTIGRAVITY_DRIVER_KIND]: ANTIGRAVITY_DEFAULT_MODEL,
  [CLAUDE_DRIVER_KIND]: "claude-haiku-5-5",
  [CURSOR_DRIVER_KIND]: "composer-2.5",
  [OPENCODE_DRIVER_KIND]: "opencode/big-pickle",
  // Droid's catalog varies per account and build; use the model Droid starts with.
  [DROID_DRIVER_KIND]: DROID_DEFAULT_MODEL,
  [PI_DRIVER_KIND]: PI_DEFAULT_TEXT_GENERATION_MODEL,
  [OMP_DRIVER_KIND]: OMP_DEFAULT_TEXT_GENERATION_MODEL,
  [SCIENT_DRIVER_KIND]: SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
};

// Droid ships no static default model: its ACP catalog is authoritative and
// varies per account/build, so the composer resolves whatever discovery
// reports instead of a compiled-in slug.
export const MODEL_SLUG_ALIASES_BY_PROVIDER: Partial<
  Record<ProviderDriverKind, Record<string, string>>
> = {
  [CODEX_DRIVER_KIND]: {
    "gpt-5-codex": "gpt-5.4",
    "5.4": "gpt-5.4",
    "5.3": "gpt-5.3-codex",
    "gpt-5.3": "gpt-5.3-codex",
    "5.3-spark": "gpt-5.3-codex-spark",
    "gpt-5.3-spark": "gpt-5.3-codex-spark",
  },
  [CLAUDE_DRIVER_KIND]: {},
  [CURSOR_DRIVER_KIND]: {
    composer: "composer-2.5",
    "composer-1.5": "composer-1.5",
    "composer-1": "composer-1.5",
    "opus-4.6-thinking": "claude-opus-4-6",
    "opus-4.6": "claude-opus-4-6",
    "sonnet-4.6-thinking": "claude-sonnet-4-6",
    "sonnet-4.6": "claude-sonnet-4-6",
    "opus-4.5-thinking": "claude-opus-4-5",
    "opus-4.5": "claude-opus-4-5",
  },
  [OPENCODE_DRIVER_KIND]: {},
  [ANTIGRAVITY_DRIVER_KIND]: {
    flash: "gemini-3.7-flash",
    pro: "gemini-3.1-pro",
    "gemini-flash": "gemini-3.7-flash",
    "gemini-pro": "gemini-3.1-pro",
    "gemini-3.7": "gemini-3.7-flash",
    "gemini-3.6": "gemini-3.6-flash",
    "gemini-3.5": "gemini-3.5-flash",
  },
};

/** Canonical first-party provider order across Settings, onboarding, and pickers. */
const PROVIDER_DISPLAY_ORDER: ReadonlyArray<ProviderDriverKind> = [
  SCIENT_DRIVER_KIND,
  CODEX_DRIVER_KIND,
  CLAUDE_DRIVER_KIND,
  ANTIGRAVITY_DRIVER_KIND,
  OPENCODE_DRIVER_KIND,
  COPILOT_DRIVER_KIND,
  DROID_DRIVER_KIND,
  PI_DRIVER_KIND,
  OMP_DRIVER_KIND,
  CURSOR_DRIVER_KIND,
  GROK_DRIVER_KIND,
  FX_DRIVER_KIND,
  KIRO_DRIVER_KIND,
];

const PROVIDER_DISPLAY_RANK = new Map(
  PROVIDER_DISPLAY_ORDER.map((driver, index) => [driver, index] as const),
);

/** Known first-party providers sort first; open/plugin driver kinds follow alphabetically. */
export function compareProviderDriverKinds(
  left: ProviderDriverKind,
  right: ProviderDriverKind,
): number {
  const leftRank = PROVIDER_DISPLAY_RANK.get(left) ?? Number.MAX_SAFE_INTEGER;
  const rightRank = PROVIDER_DISPLAY_RANK.get(right) ?? Number.MAX_SAFE_INTEGER;
  return leftRank - rightRank || left.localeCompare(right);
}

export const PROVIDER_DISPLAY_NAMES: Partial<Record<ProviderDriverKind, string>> = {
  [ProviderDriverKind.make("antigravity")]: "Antigravity",
  [CODEX_DRIVER_KIND]: "Codex",
  [CLAUDE_DRIVER_KIND]: "Claude",
  [CURSOR_DRIVER_KIND]: "Grok Build",
  [COPILOT_DRIVER_KIND]: "GitHub Copilot",
  [GROK_DRIVER_KIND]: "Grok Build (legacy ACP)",
  [FX_DRIVER_KIND]: "fx",
  [KIRO_DRIVER_KIND]: "Kiro",
  [MUSE_DRIVER_KIND]: "Muse Code",
  [ACP_REGISTRY_DRIVER_KIND]: "ACP Registry",
  [PI_DRIVER_KIND]: "Pi",
  [OPENCODE_DRIVER_KIND]: "OpenCode",
  [DROID_DRIVER_KIND]: "Droid",
  [OMP_DRIVER_KIND]: "Oh My Pi",
  [SCIENT_DRIVER_KIND]: "Scient",
  [ANTIGRAVITY_DRIVER_KIND]: "Antigravity",
};
