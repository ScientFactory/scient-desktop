import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export interface FileNoticeTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

const held = new Map<string, { readonly target: FileNoticeTarget; views: number }>();

/**
 * Marks a file whose notice offers no working choice: its latest read failed,
 * so the choices are disabled. Departure messages then point at the save
 * failure, not at the notice. Returns the release for this view.
 */
export function holdFileNoticeWithoutChoice(target: FileNoticeTarget): () => void {
  const key = projectFileOperationKey(target);
  const entry = held.get(key) ?? { target, views: 0 };
  entry.views += 1;
  held.set(key, entry);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.views -= 1;
    if (entry.views === 0 && held.get(key) === entry) held.delete(key);
  };
}

export function filesWithNoticeWithoutChoice(): ReadonlyArray<FileNoticeTarget> {
  return [...held.values()].map((entry) => entry.target);
}
