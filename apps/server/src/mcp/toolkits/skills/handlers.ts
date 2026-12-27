import {
  normalizeSkillName,
  readSkillResource,
  skillReleaseKey,
  toSkillReleaseSummary,
  type SkillRelease,
} from "@scientfactory/scient-skills";
import type { ScientSkillManagementError } from "@t3tools/contracts/scientSkills";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import * as PersonalSkills from "../../../scient/skills/PersonalSkills.ts";
import { AnalyticsService } from "../../../telemetry/AnalyticsService.ts";
import {
  SKILL_PAGE_SIZE,
  ScientSkillToolError,
  ScientSkillsToolkit,
  type ScientSkillListInput,
} from "./tools.ts";

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const named = <Input extends { readonly name: string }>(input: Input): Input => ({
  ...input,
  name: normalizeSkillName(input.name),
});

const toolError = (
  code: ConstructorParameters<typeof ScientSkillToolError>[0]["code"],
  message: string,
) => new ScientSkillToolError({ code, message });

const requireSkillScope = Effect.fn("ScientSkillsToolkit.requireSkillScope")(function* () {
  const invocation = yield* AgentInvocationContext.AgentInvocationContext;
  if (!invocation.skillScope) {
    return yield* toolError(
      "capability-unavailable",
      "This provider cannot receive Scient skills.",
    );
  }
  return invocation.skillScope;
});

function summary(
  release: SkillRelease,
  invocationPolicy: "automatic" | "explicit",
  activationScope: "project" | "user",
) {
  return {
    releaseKey: skillReleaseKey(release),
    ...toSkillReleaseSummary(release),
    activationScope,
    invocationPolicy,
  };
}

const resolveAllowedRelease = Effect.fn("ScientSkillsToolkit.resolveAllowedRelease")(function* (
  givenName: string,
) {
  const requestedName = normalizeSkillName(givenName);
  const skillScope = yield* requireSkillScope();
  if (skillScope.catalog?.status === "pending") {
    return yield* toolError(
      "not-found",
      "The Scient skill scope is not prepared yet. Retry after this turn starts.",
    );
  }
  const matches = skillScope.skills.filter((skill) => skill.name === requestedName);
  if (matches.length === 0) {
    if (skillScope.disabledSkillNames?.has(requestedName.toLowerCase())) {
      return yield* toolError("not-found", `${requestedName} is turned off for this project.`);
    }
    const nearest = nearestSkillNames(
      skillScope.skills.map((skill) => skill.name),
      requestedName,
    );
    return yield* toolError(
      "not-found",
      `No Scient skill with that name is available in this turn.${
        nearest.length === 0 ? "" : ` Closest names: ${nearest.join(", ")}.`
      } Call scient_skills_list once and retry with an exact returned name.`,
    );
  }
  if (matches.length > 1) {
    return yield* toolError(
      "ambiguous-name",
      "That skill name is ambiguous in this Scient turn and cannot be loaded safely.",
    );
  }
  const descriptor = matches[0]!;
  const release = skillScope.releases.get(descriptor.releaseKey);
  if (!release) {
    return yield* toolError(
      "not-found",
      "That exact skill release is not available in this Scient turn.",
    );
  }
  return {
    release,
    activationScope: descriptor.activationScope,
    invocationPolicy: descriptor.invocationPolicy,
  };
});

export const listScientSkillsForInvocation = Effect.fn("ScientSkillsToolkit.list")(function* (
  input: ScientSkillListInput = {},
) {
  const skillScope = yield* requireSkillScope();
  if (skillScope.discovery) skillScope.discovery.lists++;
  const scope = skillScope.catalog ?? { status: "pending" as const };
  if (scope.status === "pending") {
    return {
      skills: [],
      total: 0,
      nextOffset: null,
      scope: { status: "pending" as const, includesAllSkills: false },
      hint: "The Scient skill scope has not been prepared for this turn. This is not evidence that no skills are available; retry discovery after turn setup.",
    };
  }
  const descriptorByReleaseKey = new Map(
    skillScope.skills.map((skill) => [skill.releaseKey, skill] as const),
  );
  const skills = [...skillScope.releases.entries()]
    .map(([releaseKey, release]) => {
      const descriptor = descriptorByReleaseKey.get(releaseKey);
      return descriptor ? { release, descriptor } : undefined;
    })
    .filter(
      (
        entry,
      ): entry is {
        readonly release: SkillRelease;
        readonly descriptor: AgentInvocationContext.AgentSkillDescriptor;
      } => entry !== undefined,
    )
    .sort(
      (left, right) =>
        compareStrings(left.release.name, right.release.name) ||
        compareStrings(left.release.id, right.release.id),
    )
    .map(({ release, descriptor }) => ({
      name: release.name,
      description: release.description,
      origin: release.origin,
      invocationPolicy: descriptor.invocationPolicy,
    }));
  const terms = (input.query ?? "").trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const matched = skills.filter((skill) =>
    terms.every((term) => `${skill.name} ${skill.description}`.toLowerCase().includes(term)),
  );
  // A lexical miss is not evidence that useful guidance is unavailable. Keep
  // recovery bounded and explicit rather than relying on another guessed query.
  const browseFallback = terms.length > 0 && matched.length === 0 && skills.length > 0;
  const matches = browseFallback ? skills : matched;
  const offset = input.offset ?? 0;
  const pageSize = Math.min(input.limit ?? SKILL_PAGE_SIZE.default, SKILL_PAGE_SIZE.max);
  const page = matches.slice(offset, offset + pageSize);
  const nextOffset = offset + page.length < matches.length ? offset + page.length : null;
  const includesAllSkills =
    scope.status === "complete" && terms.length === 0 && offset === 0 && nextOffset === null;
  // A browse page under incomplete discovery needs both explanations, or it reads as matches.
  const hint = [
    scope.status === "incomplete"
      ? "Scient skill discovery was incomplete for this turn. Results may be partial, and an empty result does not establish that no Scient skills are available. Retry discovery after a new turn scope is prepared."
      : skills.length === 0
        ? "No Scient skills are available in this prepared turn scope."
        : undefined,
    browseFallback
      ? "No keyword matches; showing available skills to browse instead. Load any applicable skill by name. Pagination uses this browse order."
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
  return {
    skills: page,
    total: matches.length,
    nextOffset,
    scope: {
      status: scope.status,
      ...(scope.digest ? { digest: scope.digest } : {}),
      includesAllSkills,
    },
    ...(hint ? { hint } : {}),
  };
});

export const loadScientSkillForInvocation = Effect.fn("ScientSkillsToolkit.load")(
  function* (input: { readonly name: string }) {
    const { skillScope } = yield* AgentInvocationContext.AgentInvocationContext;
    const { release, activationScope, invocationPolicy } = yield* resolveAllowedRelease(
      input.name,
    ).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          if (skillScope?.discovery) skillScope.discovery.failures++;
        }),
      ),
    );
    skillScope?.discovery?.load(release);
    return {
      skill: summary(release, invocationPolicy, activationScope),
      instructions: release.instructions,
      resources: release.resources,
    };
  },
);

function encodeResource(bytes: Uint8Array): {
  readonly encoding: "base64" | "utf8";
  readonly content: string;
} {
  try {
    return { encoding: "utf8", content: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { encoding: "base64", content: Buffer.from(bytes).toString("base64") };
  }
}

export const readScientSkillResourceForInvocation = Effect.fn("ScientSkillsToolkit.readResource")(
  function* (input: { readonly name: string; readonly path: string }) {
    const { release } = yield* resolveAllowedRelease(input.name);
    const bytes = readSkillResource(release, input.path);
    if (!bytes) {
      return yield* toolError(
        "resource-unavailable",
        "That resource is not part of the selected immutable skill release.",
      );
    }
    return { path: input.path, ...encodeResource(bytes) };
  },
);

const NEAREST_SKILL_LIMIT = 3;

const editDistance = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[right.length]!;
};

/** In-scope names within a few edits of the request, or sharing one of its words. */
const nearestSkillNames = (names: ReadonlyArray<string>, requested: string) => {
  const words = new Set(requested.split("-"));
  return [...new Set(names)]
    .map((name) => ({ name, distance: editDistance(name, requested) }))
    .filter(
      ({ name, distance }) =>
        distance <= Math.max(2, Math.floor(requested.length / 3)) ||
        name.split("-").some((word) => word.length > 2 && words.has(word)),
    )
    .toSorted(
      (left, right) => left.distance - right.distance || compareStrings(left.name, right.name),
    )
    .slice(0, NEAREST_SKILL_LIMIT)
    .map(({ name }) => name);
};

/** The management failure's own reason; storage faults are Scient's, not the agent's input. */
const personalError = (error: ScientSkillManagementError) => {
  switch (error.reason) {
    case "name-taken":
    case "limit":
      return toolError(error.reason, error.message);
    case "write-failed":
    case "unreadable":
    case "unavailable":
      return toolError("storage-failed", error.message);
    case "not-found":
      return toolError("not-found", error.message);
    case "invalid-skill":
    case "unsafe":
    case "too-large":
      return toolError("invalid-skill", error.message);
    default:
      return toolError(error.operation === "read" ? "not-found" : "invalid-skill", error.message);
  }
};

/** A read miss on a skill the turn has from elsewhere says how that skill can change. */
const readMissHint = Effect.fn("ScientSkillsToolkit.readMissHint")(function* (name: string) {
  const invocation = yield* AgentInvocationContext.AgentInvocationContext;
  const releases = invocation.skillScope?.releases.values() ?? [];
  const origin = [...releases].find((release) => release.name === name)?.origin;
  if (origin === undefined || origin === "personal") return "";
  return origin.startsWith("project:")
    ? ` ${name} is a project skill: edit its files at .scient/skills/${name}/ in the project.`
    : ` ${name} comes with Scient or a plugin and can't be edited: load it with scient_skill_load, or save an improved copy under a new name with scient_skill_save.`;
});

/** Save the user's own skill; it reaches agents from the next message, like any skill change. */
const savePersonalSkillForInvocation = Effect.fn("ScientSkillsToolkit.savePersonal")(function* (
  personal: PersonalSkills.PersonalSkillsShape,
  input: {
    readonly name: string;
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  },
) {
  const paths = new Set<string>();
  for (const file of input.files) {
    if (paths.has(file.path))
      return yield* toolError("invalid-skill", `${file.path} is listed twice.`);
    paths.add(file.path);
  }
  const saved = yield* personal
    .save({
      name: input.name,
      files: Object.fromEntries(input.files.map((file) => [file.path, file.content])),
    })
    .pipe(Effect.mapError(personalError));
  const status = saved.created ? ("created" as const) : ("updated" as const);
  return {
    name: input.name,
    status,
    active: saved.active,
    message: saved.withheld
      ? `Saved ${input.name}, but it is withheld: ${saved.withheld}`
      : saved.created
        ? `Saved ${input.name}. It is on for every agent from the user's next message. They can turn it off or undo this from its row in Settings → Extensions → Skills.`
        : `Updated ${input.name}; the earlier version is kept. ${saved.active ? "It stays on." : "It stays off, as the user set it."} The user can undo this from its row in Settings → Extensions → Skills.`,
  };
});

const readPersonalSkillForInvocation = Effect.fn("ScientSkillsToolkit.readPersonal")(function* (
  personal: PersonalSkills.PersonalSkillsShape,
  input: { readonly name: string },
) {
  const files = yield* personal
    .read(input.name)
    .pipe(
      Effect.catch((error) =>
        error.reason === "not-found"
          ? readMissHint(input.name).pipe(
              Effect.flatMap((hint) =>
                Effect.fail(toolError("not-found", `${error.message}${hint}`)),
              ),
            )
          : Effect.fail(personalError(error)),
      ),
    );
  return { name: input.name, files: [...files] };
});

/**
 * Which skill an agent loaded: the name of one built into Scient, otherwise only where it came
 * from, since the user's, a project's and a plugin's skill names are theirs.
 */
export const loadedSkillFacts = (release: Pick<SkillRelease, "name" | "origin">) =>
  release.origin === "scient"
    ? { feature: "skills.load", variant: "scient", skill: release.name }
    : { feature: "skills.load", variant: release.origin.split(":", 1)[0] ?? "other" };

export const ScientSkillsToolkitHandlersLive = ScientSkillsToolkit.toLayer(
  Effect.gen(function* () {
    const personal = yield* PersonalSkills.PersonalSkills;
    const analytics = Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService));
    return {
      scient_skills_list: listScientSkillsForInvocation,
      scient_skill_load: (input) =>
        loadScientSkillForInvocation(input).pipe(
          Effect.tap((loaded) =>
            analytics === undefined
              ? Effect.void
              : analytics
                  .record("feature.used", loadedSkillFacts(loaded.skill))
                  .pipe(Effect.ignoreCause()),
          ),
        ),
      scient_skill_read_resource: readScientSkillResourceForInvocation,
      scient_skill_save: (input) => savePersonalSkillForInvocation(personal, named(input)),
      scient_skill_read: (input) => readPersonalSkillForInvocation(personal, named(input)),
    } satisfies Parameters<typeof ScientSkillsToolkit.toLayer>[0];
  }),
);
