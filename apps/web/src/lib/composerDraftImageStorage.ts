import type { StateStorage } from "./storage";
import { randomUUID } from "./utils";

const IMAGE_KEY_PREFIX = "t3code:composer-draft-image:v1:";

// SCIENT-FORK:START — recognize pictures still on their way to another window.
export function isComposerDraftImageKey(
  value: unknown,
): value is `${typeof IMAGE_KEY_PREFIX}${string}` {
  return typeof value === "string" && value.startsWith(IMAGE_KEY_PREFIX);
}
// SCIENT-FORK:END

interface DraftWithImages {
  readonly attachments: ReadonlyArray<{ readonly dataUrl: string }>;
}
interface DraftsWithImages {
  readonly draftsByThreadKey: Readonly<Record<string, DraftWithImages>>;
}
type ImagesByKey = ReadonlyMap<string, string>;

/**
 * Keeps each draft picture in a storage entry of its own that is written once, so that saving
 * text does not write every picture again. The saved drafts hold the entry's key as `dataUrl`;
 * drafts saved by older versions hold the picture itself there.
 */
export function createComposerDraftImageStorage(storage: StateStorage) {
  /** The pictures named by the drafts text last read from or written to storage. */
  let saved: ImagesByKey = new Map();

  const put = (key: string, value: string | null) => {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  };

  return {
    // SCIENT-FORK:START — retain pending references across saves until the image event arrives.
    /** Puts the pictures back into freshly parsed drafts. Throws when storage cannot be read. */
    restore: (parsed: { state?: Partial<DraftsWithImages> | null } | null): ReadonlySet<string> => {
      const missing = new Set<string>();
      const images = new Map<string, string>();
      for (const draft of Object.values(parsed?.state?.draftsByThreadKey ?? {})) {
        if (!Array.isArray(draft?.attachments)) continue;
        const mutable = draft as { attachments: Array<{ dataUrl?: unknown } | null> };
        for (const attachment of mutable.attachments) {
          const key = attachment?.dataUrl;
          if (!attachment || !isComposerDraftImageKey(key)) continue;
          const dataUrl = images.get(key) ?? saved.get(key) ?? storage.getItem(key);
          if (typeof dataUrl !== "string") {
            missing.add(key);
            continue;
          }
          images.set(key, dataUrl);
          attachment.dataUrl = dataUrl;
        }
      }
      saved = images;
      return missing;
    },
    // SCIENT-FORK:END
    /** Swaps each picture for its key, reusing the entries storage already has. */
    extract: <S extends DraftsWithImages>(state: S): { state: S; images: ImagesByKey } => {
      const images = new Map<string, string>();
      const keyOf = (dataUrl: string) => {
        for (const entries of [images, saved]) {
          for (const [key, value] of entries) if (value === dataUrl) return key;
        }
        return `${IMAGE_KEY_PREFIX}${randomUUID()}`;
      };
      const draftsByThreadKey = Object.fromEntries(
        Object.entries(state.draftsByThreadKey).map(([threadKey, draft]) => {
          if (!draft.attachments?.length) return [threadKey, draft];
          const attachments = draft.attachments.map((attachment) => {
            // SCIENT-FORK:START — never store a pending key as picture bytes.
            if (isComposerDraftImageKey(attachment.dataUrl)) return attachment;
            // SCIENT-FORK:END
            const key = keyOf(attachment.dataUrl);
            images.set(key, attachment.dataUrl);
            return { ...attachment, dataUrl: key };
          });
          return [threadKey, { ...draft, attachments }];
        }),
      );
      return { state: { ...state, draftsByThreadKey }, images };
    },
    /** Saves the drafts text and the pictures it names, or throws and leaves storage as it was. */
    write: (name: string, text: string, images: ImagesByKey): void => {
      const previousText = storage.getItem(name);
      // What shrinks goes first: moving pictures out of an old, nearly full value must fit.
      const changes: Array<readonly [key: string, previous: string | null, next: string | null]> = [
        ...[...saved].flatMap(([key, dataUrl]) =>
          images.has(key) ? [] : [[key, dataUrl, null] as const],
        ),
        [name, typeof previousText === "string" ? previousText : null, text],
        ...[...images].flatMap(([key, dataUrl]) =>
          saved.has(key) ? [] : [[key, null, dataUrl] as const],
        ),
      ];
      let applied = 0;
      try {
        for (const [key, , next] of changes) {
          put(key, next);
          applied += 1;
        }
      } catch (cause) {
        for (const [key, previous] of changes.slice(0, applied).reverse()) put(key, previous);
        throw cause;
      }
      saved = images;
    },
    /** Drops entries the drafts just read do not name, such as those an older version left behind. */
    // SCIENT-FORK:START — a pending picture can arrive between reading and cleanup.
    removeUnused: (missing: ReadonlySet<string>): void => {
      for (const key of Object.keys(storage)) {
        if (isComposerDraftImageKey(key) && !saved.has(key) && !missing.has(key)) {
          storage.removeItem(key);
        }
      }
    },
    // SCIENT-FORK:END
    clear: (): void => {
      for (const key of saved.keys()) storage.removeItem(key);
      saved = new Map();
    },
  };
}
