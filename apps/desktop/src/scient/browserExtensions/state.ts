// oxlint-disable effecttsgo/node-builtin-import -- A small state file, read once at first use.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** A browser profile on one computer: Scient's identity for a session, whatever its partition. */
export interface ExtensionProfile {
  readonly environmentId: string;
  readonly profileId: string;
}
export type ExtensionStatus = "absent" | "off" | "on";

type Saved = Record<string, Record<string, Record<string, "on" | "off">>>;

/** Which extensions each profile added, and whether they are on. Nothing saved means none. */
export function makeExtensionState(stateDir: string) {
  const file = NodePath.join(stateDir, "scient-browser-extensions.json");
  let saved: Saved = {};
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    if (typeof parsed === "object" && parsed !== null) saved = parsed as Saved;
  } catch {
    // None yet.
  }
  const status = ({ environmentId, profileId }: ExtensionProfile, id: string): ExtensionStatus => {
    const value = saved[environmentId]?.[profileId]?.[id];
    return value === "on" || value === "off" ? value : "absent";
  };
  /** Written before it counts, so a failed write changes nothing. */
  const write = (updated: Saved) => {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    const staging = `${file}.new`;
    NodeFS.writeFileSync(staging, JSON.stringify(updated), { mode: 0o600 });
    NodeFS.renameSync(staging, file);
    saved = updated;
  };
  return {
    status,
    set({ environmentId, profileId }: ExtensionProfile, id: string, next: ExtensionStatus) {
      const { [id]: _, ...others } = saved[environmentId]?.[profileId] ?? {};
      write({
        ...saved,
        [environmentId]: {
          ...saved[environmentId],
          [profileId]: next === "absent" ? others : { ...others, [id]: next },
        },
      });
    },
    /** The profile is gone. */
    forget({ environmentId, profileId }: ExtensionProfile) {
      if (!saved[environmentId]?.[profileId]) return;
      const { [profileId]: _, ...others } = saved[environmentId];
      write({ ...saved, [environmentId]: others });
    },
    /** The extensions the profile has, on or off. */
    ids: ({ environmentId, profileId }: ExtensionProfile) =>
      Object.keys(saved[environmentId]?.[profileId] ?? {}),
    /** Every extension some profile has. */
    everyId: () => [
      ...new Set(
        Object.values(saved).flatMap((profiles) => Object.values(profiles).flatMap(Object.keys)),
      ),
    ],
    /** Whether any profile still has the extension, on or off. */
    used: (id: string) =>
      Object.values(saved).some((profiles) => Object.values(profiles).some((byId) => id in byId)),
  };
}
export type ExtensionState = ReturnType<typeof makeExtensionState>;
