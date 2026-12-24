import type { ServerProviderModel } from "@t3tools/contracts/server";
import { preferredReasoningLevel } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";

import type { OmpRpcModel, OmpThinkingLevel } from "effect-omp-rpc/schema";

import {
  encodeAgentModelSlug,
  isValidModelSegment,
  splitAgentModelSlug,
  thinkingLevelCapabilities,
} from "@t3tools/provider-core/server/agentModel";

const THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

const validSegment = isValidModelSegment;

export const encodeOmpModelSlug = encodeAgentModelSlug;

export const decodeOmpModelSlug = (
  slug: string,
): { readonly provider: string; readonly modelId: string } | undefined => {
  // Oh My Pi also accepts an unencoded but otherwise well-formed slug.
  if (slug.startsWith("/")) return undefined;
  const decoded = splitAgentModelSlug(slug);
  if (!decoded) return undefined;
  const canonical = encodeOmpModelSlug(decoded.provider, decoded.modelId);
  const raw = `${decoded.provider}/${decoded.modelId}`;
  return canonical === slug || raw === slug ? decoded : undefined;
};

/**
 * Whether `set_fast_mode` can change this model's serving tier. A reported tier
 * list decides; without one the agent still offers it to OpenAI's own providers.
 */
const ompModelSupportsFastMode = (model: OmpRpcModel): boolean => {
  if (model.serviceTiers && model.serviceTiers.length > 0)
    return model.serviceTiers.includes("priority");
  return (
    model.provider === "openai" ||
    model.provider === "openai-codex" ||
    (model.provider === "anthropic" && model.id.includes("opus"))
  );
};

/** A level a person can select. */
export const ompThinkingLevel = (
  value: string | undefined,
): Exclude<OmpThinkingLevel, "persistent"> | undefined =>
  value === "off" ||
  value === "minimal" ||
  value === "low" ||
  value === "medium" ||
  value === "high" ||
  value === "xhigh" ||
  value === "max"
    ? value
    : undefined;

/**
 * A level the agent reports running at, which a later change may need to restore. Beyond the
 * levels a person can select, this includes Oh My Pi 19.6.0's `persistent`, which the agent runs
 * at only when its own configuration makes it the default; the reasoning menu never offers it.
 */
export const ompReportedThinkingLevel = (value: string | undefined): OmpThinkingLevel | undefined =>
  value === "persistent" ? value : ompThinkingLevel(value);

/**
 * Advertise only reported thinking.efforts; use legacy thinkingLevels only when thinking is absent.
 * Never invent a six-level selector. OMP represents off as no reasoning, not an effort.
 */
export const ompModelThinkingLevels = (
  model: OmpRpcModel,
): ReadonlyArray<(typeof THINKING_LEVELS)[number]> => {
  if (model.reasoning !== true) return [];
  const reported = model.thinking ? (model.thinking.efforts ?? []) : (model.thinkingLevels ?? []);
  return THINKING_LEVELS.filter((level) => reported.includes(level));
};

/**
 * The level a new selection of this model starts at: Oh My Pi's own default
 * (which carries a custom model's configured preference), then the shared
 * preference order. OMP cannot express an "off" default on the wire, and
 * Scient's reasoning selector is concrete, so no "off" overlay is needed.
 */
const ompModelDefaultThinkingLevel = (model: OmpRpcModel): string | undefined => {
  const levels = ompModelThinkingLevels(model);
  const reported = model.thinking?.defaultLevel;
  return preferredReasoningLevel(
    levels,
    reported !== undefined && levels.some((level) => level === reported) ? reported : undefined,
  );
};

export const ompModelToServerModel = (
  model: OmpRpcModel,
  selected?: { readonly provider: string; readonly modelId: string },
  /** Shown instead of the provider id, e.g. a Scient model connection's name. */
  providerLabel?: string,
): ServerProviderModel | undefined => {
  const slug = encodeOmpModelSlug(model.provider, model.id);
  const name = model.name?.trim() || model.id;
  if (!slug || !validSegment(name)) return undefined;
  const thinkingLevels = ompModelThinkingLevels(model);
  const optionDescriptors = [
    ...(thinkingLevels.length === 0
      ? []
      : (thinkingLevelCapabilities(thinkingLevels, ompModelDefaultThinkingLevel(model))
          .optionDescriptors ?? [])),
    ...(ompModelSupportsFastMode(model)
      ? [{ id: "fastMode", label: "Fast Mode", type: "boolean" as const }]
      : []),
  ];
  return {
    slug,
    name,
    subProvider: providerLabel?.trim() || model.provider,
    isCustom: false,
    ...(selected?.provider === model.provider && selected.modelId === model.id
      ? { isDefault: true }
      : {}),
    capabilities: optionDescriptors.length === 0 ? null : { optionDescriptors },
  };
};

/**
 * Oh My Pi did not confirm that it registered Scient's current custom models.
 * `timeout`: no acknowledgement arrived in time. `retired`: the model bridge
 * closed because the connections changed. `failed`: the extension reported
 * that registering them failed.
 */
export class OmpModelRefreshError extends Schema.TaggedError<OmpModelRefreshError>()(
  "OmpModelRefreshError",
  {
    reason: Schema.Literals(["timeout", "retired", "failed"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/** A keyed connection added after the process started cannot be used until the next one. */
export const OMP_PENDING_CONNECTION_DETAIL =
  "This model connection was added after the conversation started. Start a new conversation to use this connection.";
