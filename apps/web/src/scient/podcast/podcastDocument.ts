import type { PodcastDocument, PodcastSourceListEntry } from "@t3tools/shared/podcastDocument";
import { audioStem } from "./podcastVersions";

export {
  formatPodcastDocument,
  readPodcastDocument,
  type PodcastDocument,
} from "@t3tools/shared/podcastDocument";

export function podcastDocumentAudioStem(path: string, document: PodcastDocument): string {
  const savedStem = /^Podcasts[\\/]([^\\/]+)\.md$/iu.exec(path)?.[1];
  if (savedStem) return savedStem;
  const { language, hosts: _, ...rest } = document.settings;
  // The serialized field order is part of the original recording name.
  const settings = document.legacyVoices
    ? { language, ...document.legacyVoices, ...rest }
    : document.settings;
  return audioStem(JSON.stringify([path, settings, document.script]));
}

export function podcastDocumentSources(
  document: PodcastDocument,
  pastedLabel: string,
): PodcastSourceListEntry[] {
  const { sourceReport } = document;
  if (sourceReport) {
    return sourceReport.map((entry) => {
      if (entry.path || entry.sourceId || entry.status === "unreadable") return entry;
      // Older reports stored a Library title without its ID. Match only when the title is unique.
      const matches = document.library.filter(({ title }) => title === entry.name);
      if (
        matches.length !== 1 ||
        sourceReport.filter(({ name, path }) => !path && name === entry.name).length !== 1
      )
        return entry;
      return { ...entry, sourceId: matches[0]!.id };
    });
  }
  return [
    ...document.sources.map((path) => ({ name: path, path })),
    ...document.library.map(({ id, title }) => ({ name: title, sourceId: id })),
    ...(document.uploadedSources ?? []).map((name) => ({ name })),
    ...(document.hasPastedText ? [{ name: pastedLabel }] : []),
  ];
}
