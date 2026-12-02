import { sectionGroupId } from "./logic";
import { GENERAL_SECTION_GROUP_ID } from "@t3tools/shared/threadSectionCatalog";

const PREFIX = "scient:sidebar:placement-order:";

/**
 * Migrate legacy placement only into an empty scope with exactly one source entry. IDs belong to
 * that entry's environment; ambiguous entries must reseed from current manual order rather than
 * guessing.
 */
export function migrateLegacyPlacement(readStorage: () => Storage, scope: string): void {
  try {
    // Reading `localStorage` itself can throw where storage is blocked.
    const storage = readStorage();
    const target = `${PREFIX}${scope}`;
    if (storage.getItem(target) !== null) return;
    const legacy = Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(
      (key): key is string =>
        key !== null &&
        key.startsWith(PREFIX) &&
        key !== target &&
        key !== `${PREFIX}status` &&
        key !== `${PREFIX}unavailable`,
    );
    if (legacy.length !== 1) return;
    const [key] = legacy as [string];
    const environmentId = key.slice(PREFIX.length);
    const saved: unknown = JSON.parse(storage.getItem(key) ?? "null");
    if (typeof saved !== "object" || saved === null || !("groups" in saved)) return;
    if (!Array.isArray(saved.groups)) return;
    const groups = saved.groups.map((group: unknown) =>
      typeof group === "object" &&
      group !== null &&
      "id" in group &&
      typeof group.id === "string" &&
      group.id !== GENERAL_SECTION_GROUP_ID
        ? { ...group, id: sectionGroupId({ environmentId, sectionId: group.id }) }
        : group,
    );
    storage.setItem(target, JSON.stringify({ groups }));
    storage.removeItem(key);
  } catch {
    // Placement reseeds from the current manual order without it.
  }
}
