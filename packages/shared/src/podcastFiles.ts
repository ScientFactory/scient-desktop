/** One episode in a Podcasts folder: its script and MP3 file names as they appear on disk. */
export interface PodcastFilePair {
  readonly stem: string;
  readonly script?: string;
  readonly audio?: string;
  /** Another script with this exact stem already owns the prospective MP3 name. */
  readonly extraScript?: true;
}

const episodeFile = /^(.+)\.(md|mp3)$/iu;

/**
 * Pairs scripts and MP3s ignoring case in stem and extension; names keep their on-disk spelling and
 * `stem` is the MP3's. Stems that differ only in case on a case-sensitive disk stay separate.
 */
export function pairPodcastFiles(names: Iterable<string>): PodcastFilePair[] {
  const groups = new Map<string, { scripts: string[]; audio: string[] }>();
  for (const name of names) {
    const match = episodeFile.exec(name);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const group = groups.get(key) ?? { scripts: [], audio: [] };
    (match[2]!.toLowerCase() === "md" ? group.scripts : group.audio).push(name);
    groups.set(key, group);
  }
  const stemOf = (name: string) => name.slice(0, name.lastIndexOf("."));
  const pairs: PodcastFilePair[] = [];
  for (const { scripts, audio } of groups.values()) {
    if (scripts.length <= 1 && audio.length <= 1) {
      const pair = { script: scripts[0], audio: audio[0] };
      pairs.push({
        stem: stemOf((pair.audio ?? pair.script)!),
        ...(pair.script ? { script: pair.script } : {}),
        ...(pair.audio ? { audio: pair.audio } : {}),
      });
      continue;
    }
    // Prefer the canonical extension for a pair. Keep every sibling independently addressable.
    const exact = new Map<string, { script?: string; audio?: string }>();
    for (const name of [...scripts, ...audio].sort()) {
      const stem = stemOf(name);
      const kind = name.toLowerCase().endsWith(".md") ? "script" : "audio";
      const pair = exact.get(stem) ?? {};
      const previous = pair[kind];
      if (previous)
        pairs.push(
          kind === "script"
            ? { stem, script: previous, extraScript: true }
            : { stem, audio: previous },
        );
      pair[kind] = name;
      exact.set(stem, pair);
    }
    for (const [stem, pair] of exact) pairs.push({ stem, ...pair });
  }
  return pairs.sort((a, b) => (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0));
}
