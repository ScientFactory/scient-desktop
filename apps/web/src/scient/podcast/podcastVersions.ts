import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { MAX_PODCAST_AUDIO_BYTES, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { composerFileLinkPath } from "@t3tools/shared/composerTrigger";
import { parseMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import {
  PODCAST_MP3_KBPS,
  PODCAST_VOICES,
  type PodcastRequest,
  type PodcastVoice,
} from "./podcastModels";

type Length = "quick" | "standard" | "deep" | "auto" | `${number}`;
export const MAX_PODCAST_MINUTES = Math.min(
  60,
  Math.floor((MAX_PODCAST_AUDIO_BYTES * 8) / (PODCAST_MP3_KBPS * 1_000 * 60)),
);
export function isTargetMinutes(value: string): value is `${number}` {
  return /^[1-9]\d*$/u.test(value) && Number(value) <= MAX_PODCAST_MINUTES;
}
export const defaultEpisode = {
  voice: "af_heart",
  secondVoice: undefined,
  length: "20",
} as const;
export type EpisodeSettings = Pick<PodcastRequest, "voice"> & {
  secondVoice: PodcastVoice | undefined;
  length: Length;
};

function readEpisodeSettings(message: string): EpisodeSettings {
  const line = message.match(
    /^Narration settings: (?:(?:q8|fp32), )?(\w+), (\w+), (quick|standard|deep|auto|[0-9]+)$/mu,
  );
  const voice = (value: string | undefined): PodcastVoice | undefined =>
    value && Object.hasOwn(PODCAST_VOICES, value) ? (value as PodcastVoice) : undefined;
  if (!line) return defaultEpisode;
  const depth = line[3];
  return {
    voice: voice(line[1]) ?? "af_heart",
    secondVoice: voice(line[2]),
    length:
      depth === "quick" ||
      depth === "standard" ||
      depth === "deep" ||
      depth === "auto" ||
      (depth && isTargetMinutes(depth))
        ? depth
        : "20",
  };
}

function readPodcastSources(message: string): readonly string[] {
  const paths: string[] = [];
  for (const line of message.split("\n")) {
    if (!line.startsWith("- [")) continue;
    const href = /\]\((.*)\)$/u.exec(line)?.[1];
    const position = href && parseMarkdownFileLink(href);
    if (href && position) paths.push(composerFileLinkPath(href, position.path));
  }
  return paths;
}

export type PodcastLibrarySource = { id: string; title: string };
function readLibrary(message: string): PodcastLibrarySource[] {
  const line = message.split("\nEpisode focus:")[0]?.match(/^Library records: (.+)$/mu)?.[1];
  if (!line) return [];
  try {
    const records: unknown = JSON.parse(line);
    return Array.isArray(records)
      ? records.filter(
          (record): record is PodcastLibrarySource =>
            record && typeof record.id === "string" && typeof record.title === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export const scriptRequest = "Create a podcast from the following linked project sources.";
export const revisionRequest = "Revise this podcast using the following linked project sources.";

function audioStem(id: string) {
  const original = "podcast-" + id.toLowerCase();
  // Keep filenames for existing episodes. Imported and CLI thread IDs can contain colons.
  return /^[a-z0-9_-]{1,180}$/u.test(original)
    ? original
    : "podcast-" + bytesToHex(sha256(new TextEncoder().encode(id)));
}

export function podcastVersions(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs"> | undefined,
  threadId: string,
) {
  const versions = [];
  let number = 0;
  for (const message of projection?.messages ?? []) {
    if (message.role !== "user") continue;
    const revision = message.text.startsWith(revisionRequest + "\n");
    if (
      !revision &&
      !message.text.startsWith(scriptRequest + "\n") &&
      !message.text.startsWith(
        "Write an English podcast script using only the supplied source excerpts.",
      )
    )
      continue;
    const run = projection?.runs.findLast((item) => item.userMessageId === message.id);
    const script =
      run?.status === "completed"
        ? projection?.messages
            .findLast(
              (item) => item.role === "assistant" && item.runId === run.id && !item.streaming,
            )
            ?.text.trim()
        : undefined;
    number = Math.max(
      number + 1,
      Number(message.text.match(/^Episode version: (\d+)$/mu)?.[1]) || 1,
    );
    versions.push({
      id: message.id,
      number,
      run,
      stem: audioStem(revision ? message.id : threadId),
      focus: message.text.match(/\nEpisode focus: ([\s\S]*)$/u)?.[1] ?? "",
      sources: readPodcastSources(message.text.split("\n\n")[1] ?? ""),
      settings: readEpisodeSettings(message.text),
      script: script && script !== "PODCAST_SOURCES_UNREADABLE" ? script : undefined,
      oversized: (script?.length ?? 0) > 64_000,
      library: readLibrary(message.text),
      unreadable: script === "PODCAST_SOURCES_UNREADABLE",
    });
  }
  return versions;
}

export type PodcastVersion = ReturnType<typeof podcastVersions>[number];
