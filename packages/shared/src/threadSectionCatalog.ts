import type {
  ThreadSection,
  ThreadSectionProjectRef,
  ThreadSections,
} from "@t3tools/contracts/settings";
import type { ThreadSectionId } from "@t3tools/contracts/baseSchemas";

/** Group id for General: threads without a (known) section. */
export const GENERAL_SECTION_GROUP_ID = "__general__";

// ── Catalog ────────────────────────────────────────────────────────────

/**
 * Sections in display order (names break ties for hand-edited settings), with
 * names normalized. Names saved before capitalization existed, or edited by
 * hand, read capitalized, and every catalog write saves them that way.
 */
export function readThreadSections(sections: ThreadSections): ThreadSection[] {
  return sections
    .map((section) => {
      const name = normalizeSectionName(section.name);
      return name === section.name ? section : { ...section, name };
    })
    .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));
}

/**
 * Capitalizes the first letter, unless the first word already mixes case on
 * purpose ("iOS", "mRNA", "macOS"), which is kept as written. The same rule
 * runs as a name is typed and when it is saved, so the field never shows a
 * name that saves differently.
 */
export function capitalizeSectionName(name: string): string {
  const firstWord = name.trimStart().split(/\s/, 1)[0] ?? "";
  const rest = firstWord.slice(1);
  if (rest !== rest.toLocaleLowerCase()) return name;
  const start = name.length - name.trimStart().length;
  return name.slice(0, start) + name.charAt(start).toLocaleUpperCase() + name.slice(start + 1);
}

/** The saved form of a name: whitespace collapsed, then capitalized. */
export function normalizeSectionName(name: string): string {
  return capitalizeSectionName(name.trim().replace(/\s+/g, " "));
}

/** Case- and accent-insensitive: "Research" and "research" are one section. */
function findSectionByName(sections: ThreadSections, name: string): ThreadSection | undefined {
  const normalized = normalizeSectionName(name);
  return sections.find(
    (section) => section.name.localeCompare(normalized, undefined, { sensitivity: "base" }) === 0,
  );
}

function renumber(sections: readonly ThreadSection[]): ThreadSection[] {
  return sections.map((section, order) =>
    section.order === order ? section : { ...section, order },
  );
}

/** What a new section records about where it was made (see `ThreadSection`). */
export interface SectionOrigin {
  /** The section's own environment, once it holds threads. */
  readonly environmentIds?: readonly string[];
  readonly createdInProjects?: readonly ThreadSectionProjectRef[];
}

/**
 * Appends a section, or returns the existing one with the same name.
 * `changed` is false when the catalog needs no write: the name exists and
 * already records everything in `origin`.
 */
export function catalogWithCreatedSection(
  sections: ThreadSections,
  name: string,
  id: ThreadSectionId,
  origin: SectionOrigin = {},
): {
  readonly catalog: ThreadSection[];
  readonly section: ThreadSection;
  readonly created: boolean;
  readonly changed: boolean;
} {
  const ordered = readThreadSections(sections);
  const existing = findSectionByName(ordered, name);
  if (existing) {
    // Reusing a name still makes the section show where it was asked for.
    const recorded = withSectionOrigin(existing, origin);
    if (recorded === existing) {
      return { catalog: ordered, section: existing, created: false, changed: false };
    }
    const catalog = ordered.map((section) => (section === existing ? recorded : section));
    return { catalog, section: recorded, created: false, changed: true };
  }
  const section = withSectionOrigin(
    { id, name: normalizeSectionName(name), order: ordered.length },
    origin,
  );
  return { catalog: renumber([...ordered, section]), section, created: true, changed: true };
}

/** `section` with `origin` merged in; the same object when nothing is new. */
function withSectionOrigin(section: ThreadSection, origin: SectionOrigin): ThreadSection {
  const environmentIds = mergeEnvironmentIds(section.environmentIds, origin.environmentIds ?? []);
  const createdInProjects = mergeProjectRefs(
    section.createdInProjects,
    origin.createdInProjects ?? [],
  );
  if (environmentIds === null && createdInProjects === null) return section;
  // Recording threads also means the section is no longer empty.
  const { emptySince: _emptySince, ...occupied } = section;
  return {
    ...(environmentIds === null ? section : occupied),
    ...(environmentIds === null ? {} : { environmentIds }),
    ...(createdInProjects === null ? {} : { createdInProjects }),
  };
}

export function projectRefKey(ref: ThreadSectionProjectRef): string {
  return `${ref.environmentId}:${ref.projectId}`;
}

/** `recorded` plus any new refs, or null when nothing is new. */
function mergeProjectRefs(
  recorded: readonly ThreadSectionProjectRef[] | undefined,
  seen: readonly ThreadSectionProjectRef[],
): ThreadSectionProjectRef[] | null {
  const merged = [...(recorded ?? [])];
  const keys = new Set(merged.map(projectRefKey));
  for (const ref of seen) {
    if (keys.has(projectRefKey(ref))) continue;
    keys.add(projectRefKey(ref));
    merged.push({ environmentId: ref.environmentId, projectId: ref.projectId });
  }
  return merged.length === (recorded ?? []).length ? null : merged;
}

export type CatalogRenameResult =
  | { readonly kind: "renamed"; readonly catalog: ThreadSection[] }
  | { readonly kind: "unchanged" }
  | { readonly kind: "duplicate"; readonly existing: ThreadSection }
  | { readonly kind: "missing" };

export function catalogWithRenamedSection(
  sections: ThreadSections,
  sectionId: string,
  name: string,
): CatalogRenameResult {
  const ordered = readThreadSections(sections);
  const index = ordered.findIndex((section) => section.id === sectionId);
  if (index < 0) return { kind: "missing" };
  const normalized = normalizeSectionName(name);
  const current = ordered[index]!;
  if (current.name === normalized) return { kind: "unchanged" };
  const existing = findSectionByName(
    ordered.filter((section) => section.id !== sectionId),
    normalized,
  );
  if (existing) return { kind: "duplicate", existing };
  const catalog = [...ordered];
  catalog[index] = { ...current, name: normalized };
  return { kind: "renamed", catalog };
}

/**
 * The catalog plus where General sits among the sections. General is not a
 * catalog entry: it holds every thread without a known section, and its
 * position is stored separately as the number of sections before it.
 */
export interface SectionLayout {
  readonly catalog: ThreadSection[];
  readonly generalIndex: number;
}

export function clampGeneralIndex(generalIndex: number, sectionCount: number): number {
  return Math.max(0, Math.min(generalIndex, sectionCount));
}

/** Group ids in display order, General included. */
export function sectionLayoutOrder(
  sections: readonly ThreadSection[],
  generalIndex: number,
): string[] {
  const ids: string[] = sections.map((section) => section.id);
  ids.splice(clampGeneralIndex(generalIndex, ids.length), 0, GENERAL_SECTION_GROUP_ID);
  return ids;
}

export interface RemovedSection {
  readonly section: ThreadSection;
  readonly index: number;
  /** General's position before the removal, restored with the section. */
  readonly generalIndex: number;
}

/** Threads keep the removed id, so restoring the entry brings them back. */
export function catalogWithoutSection(
  sections: ThreadSections,
  generalIndex: number,
  sectionId: string,
): SectionLayout & { readonly removed: RemovedSection | null } {
  const ordered = readThreadSections(sections);
  const general = clampGeneralIndex(generalIndex, ordered.length);
  const index = ordered.findIndex((section) => section.id === sectionId);
  if (index < 0) return { catalog: ordered, generalIndex: general, removed: null };
  return {
    catalog: renumber(ordered.filter((section) => section.id !== sectionId)),
    // General keeps its neighbors when a section above it goes away.
    generalIndex: index < general ? general - 1 : general,
    removed: { section: ordered[index]!, index, generalIndex: general },
  };
}

export function catalogWithRestoredSection(
  sections: ThreadSections,
  removed: RemovedSection,
): SectionLayout {
  const ordered = readThreadSections(sections).filter(
    (section) => section.id !== removed.section.id,
  );
  // A restored section starts a fresh empty-section clock.
  const { emptySince: _emptySince, ...section } = removed.section;
  ordered.splice(Math.min(removed.index, ordered.length), 0, section);
  return {
    catalog: renumber(ordered),
    generalIndex: clampGeneralIndex(removed.generalIndex, ordered.length),
  };
}

/**
 * Which environments hold threads in each section of one catalog: section id
 * → environment ids. Only the catalog's own environment can, since a thread
 * resolves its section against its own environment.
 */
export type SectionOccupancy = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Records that the section's environment holds its threads and clears its
 * empty stamp, so filing a thread restarts the optional cleanup count. Null
 * when nothing changes, or when the section is gone.
 */
export function catalogWithOccupiedSection(
  sections: ThreadSections,
  sectionId: string,
  environmentId: string,
): ThreadSection[] | null {
  const ordered = readThreadSections(sections);
  const index = ordered.findIndex((section) => section.id === sectionId);
  if (index < 0) return null;
  const section = ordered[index]!;
  const merged = mergeEnvironmentIds(section.environmentIds, [environmentId]);
  if (merged === null && section.emptySince === undefined) return null;
  const { emptySince: _emptySince, ...occupied } = section;
  ordered[index] = { ...occupied, environmentIds: merged ?? section.environmentIds ?? [] };
  return ordered;
}

/** `recorded` plus any new ids, or null when nothing is new. */
function mergeEnvironmentIds(
  recorded: readonly string[] | undefined,
  seen: Iterable<string>,
): string[] | null {
  const merged = [...(recorded ?? [])];
  for (const id of seen) if (!merged.includes(id)) merged.push(id);
  return merged.length === (recorded ?? []).length ? null : merged;
}

/**
 * Observed occupancy is trustworthy, but emptiness is not unless this client holds the complete
 * environment thread list. Only then stamp/delete after the retention period; an occupied section
 * clears its empty stamp.
 */
export function sweepEmptySections(input: {
  readonly sections: readonly ThreadSection[];
  readonly generalIndex: number;
  readonly occupancy: SectionOccupancy;
  /** Whether this client holds the environment's complete thread list; false records only. */
  readonly judge: boolean;
  readonly now: Date;
  readonly afterDays: number;
}): (SectionLayout & { readonly removed: RemovedSection[] }) | null {
  const ordered = readThreadSections(input.sections);
  const general = clampGeneralIndex(input.generalIndex, ordered.length);
  const cutoff = input.now.getTime() - input.afterDays * 24 * 60 * 60 * 1000;
  const stamp = input.now.toISOString();
  const kept: ThreadSection[] = [];
  const removed: RemovedSection[] = [];
  let changed = false;
  ordered.forEach((original, index) => {
    const seen = input.occupancy.get(original.id);
    const environmentIds = seen ? mergeEnvironmentIds(original.environmentIds, seen) : null;
    let section = environmentIds === null ? original : { ...original, environmentIds };
    if (environmentIds !== null) changed = true;
    if (seen !== undefined && seen.size > 0) {
      if (section.emptySince !== undefined) {
        const { emptySince: _emptySince, ...rest } = section;
        section = rest;
        changed = true;
      }
      kept.push(section);
      return;
    }
    if (!input.judge) {
      kept.push(section);
      return;
    }
    // Unstamped, or a stamp that doesn't parse (hand-edited settings): start the count.
    if (section.emptySince === undefined || Number.isNaN(Date.parse(section.emptySince))) {
      kept.push({ ...section, emptySince: stamp });
      changed = true;
      return;
    }
    if (Date.parse(section.emptySince) <= cutoff) {
      removed.push({ section: original, index, generalIndex: general });
      changed = true;
      return;
    }
    kept.push(section);
  });
  if (!changed) return null;
  return {
    catalog: renumber(kept),
    generalIndex: general - removed.filter((entry) => entry.index < general).length,
    removed,
  };
}

/** Applies a dragged group order (General included) to the catalog. */
export function layoutFromGroupOrder(
  sections: ThreadSections,
  orderedGroupIds: readonly string[],
): SectionLayout {
  const byId = new Map(sections.map((section) => [section.id as string, section]));
  const ordered = orderedGroupIds.flatMap((id) => {
    const section = byId.get(id);
    return section ? [section] : [];
  });
  const generalAt = orderedGroupIds.indexOf(GENERAL_SECTION_GROUP_ID);
  const generalIndex =
    generalAt < 0
      ? ordered.length
      : orderedGroupIds.slice(0, generalAt).filter((id) => byId.has(id)).length;
  // Sections created concurrently elsewhere keep their place at the end.
  const listed = new Set(orderedGroupIds);
  const rest = readThreadSections(sections).filter((section) => !listed.has(section.id));
  return { catalog: renumber([...ordered, ...rest]), generalIndex };
}
