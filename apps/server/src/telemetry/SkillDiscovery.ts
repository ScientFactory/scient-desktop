import type { AgentSkillDescriptor } from "../scient/operations/AgentInvocationContext.ts";
import type { PreparedScientSkillTurn } from "../scient/skills/ScientSkillInvocation.ts";
import {
  BUILT_IN_DOCUMENT_LAB_SKILL_RELEASES,
  BUILT_IN_SKILL_RELEASES,
} from "../scient/skills/BuiltInSkillReleases.ts";

const builtIns = new Set(
  [...BUILT_IN_SKILL_RELEASES, ...BUILT_IN_DOCUMENT_LAB_SKILL_RELEASES].map((skill) => skill.name),
);

type Catalog = NonNullable<PreparedScientSkillTurn["catalogMode"]>;

// One observer per published scope. Tools can run before the provider acknowledges delivery.
export class SkillDiscovery {
  readonly automatic = new Set<string>();
  readonly selected = new Set<string>();
  readonly loaded = new Set<string>();
  loads = 0;
  otherLoads = 0;
  failures = 0;
  lists = 0;

  readonly catalog: Catalog;
  readonly partial: boolean;
  readonly size: number;

  constructor(
    catalog: Catalog,
    partial: boolean,
    skills: ReadonlyArray<AgentSkillDescriptor>,
    selectedNames: ReadonlyArray<string>,
  ) {
    this.catalog = catalog;
    this.partial = partial;
    this.size = skills.length;
    const selected = new Set(selectedNames);
    for (const skill of skills) {
      if (skill.origin !== "scient" || !builtIns.has(skill.name)) continue;
      if (skill.invocationPolicy === "automatic") this.automatic.add(skill.name);
      if (selected.has(skill.name)) this.selected.add(skill.name);
    }
  }

  load(skill: Pick<AgentSkillDescriptor, "name" | "origin">) {
    this.loads++;
    if (skill.origin === "scient" && builtIns.has(skill.name)) this.loaded.add(skill.name);
    else this.otherLoads++;
  }
}

export type SkillDelivery = "published" | "delivered" | "dropped";
export type SkillDeliveries = Map<SkillDiscovery, SkillDelivery>;

export function skillDiscoveryProperties(deliveries: SkillDeliveries | undefined) {
  if (!deliveries?.size) return {};
  const automatic = new Set<string>();
  const selected = new Set<string>();
  const autoLoads = new Set<string>();
  const selectedLoads = new Set<string>();
  const loaded = new Set<string>();
  const catalogs = new Set<Catalog | "dropped">();
  let partial = false;
  let maxSize = 0;
  let loads = 0;
  let other = 0;
  let failures = 0;
  let lists = 0;
  let inputs = 0;
  let unconfirmedLoads = 0;
  for (const [scope, delivery] of deliveries) {
    loads += scope.loads;
    other += scope.otherLoads;
    failures += scope.failures;
    lists += scope.lists;
    for (const name of scope.loaded) loaded.add(name);
    // A running provider can keep using the credential after declining a steer.
    // Count the calls without attributing them to a selection it never received.
    if (delivery === "published") {
      unconfirmedLoads += scope.loads;
      continue;
    }
    inputs++;
    catalogs.add(delivery === "dropped" ? "dropped" : scope.catalog);
    partial ||= scope.partial;
    maxSize = Math.max(maxSize, scope.size);
    for (const name of scope.automatic) automatic.add(name);
    for (const name of scope.selected) selected.add(name);
    for (const name of scope.loaded) {
      (scope.selected.has(name) ? selectedLoads : autoLoads).add(name);
    }
  }
  if (!inputs && !loads && !failures && !lists) return {};
  const exposure = inputs
    ? {
        skillCatalog: catalogs.size === 1 ? [...catalogs][0] : "mixed",
        skillReminder: catalogs.has("full"),
        skillPartial: partial,
        skillCatalogSize:
          maxSize === 0 ? "0" : maxSize <= 10 ? "1-10" : maxSize <= 25 ? "11-25" : "26+",
        skillAutomatic: [...automatic].sort(),
        skillSelected: [...selected].sort(),
        skillAutoLoaded: [...autoLoads].sort(),
        skillSelectedLoaded: [...selectedLoads].sort(),
      }
    : {};
  return {
    ...exposure,
    skillInputs: inputs,
    ...(unconfirmedLoads ? { skillUnconfirmedLoads: unconfirmedLoads } : {}),
    skillLoads: loads,
    skillOtherLoads: other,
    skillBuiltinRepeats: loads - other - loaded.size,
    skillLoadFailures: failures,
    skillLists: lists,
  };
}
