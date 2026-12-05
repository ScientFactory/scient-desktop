import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  PODCAST_LANGUAGES,
  type RunId,
  MAX_PODCAST_SCRIPT_CHARACTERS,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { composerFileLinkPath } from "@t3tools/shared/composerTrigger";
import { parseMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import {
  defaultEpisode,
  isTargetMinutes,
  PODCAST_VOICES,
  type EpisodeSettings,
  type PodcastLibrarySource,
  type PodcastVoice,
} from "@t3tools/shared/podcastDocument";

export {
  defaultEpisode,
  isTargetMinutes,
  MAX_PODCAST_MINUTES,
  type EpisodeSettings,
  type PodcastLibrarySource,
} from "@t3tools/shared/podcastDocument";

type Length = "quick" | "standard" | "deep" | "auto" | `${number}`;
const durationPresets = {
  quick: { min: 3, max: 5, instruction: "Give a quick recap." },
  standard: { min: 8, max: 15, instruction: "Explain the main ideas and caveats." },
  deep: {
    min: 20,
    max: 40,
    instruction: "Give a step-by-step deep dive where the evidence supports it. Avoid padding.",
  },
} as const;

/* oxlint-disable t3code/no-untranslated-copy -- Duration instructions are sent to the writing agent. */
export function podcastDurationPrompt(length: Length, usesPhonon: boolean) {
  const phononWordsPerMinute = 167;
  if (length === "auto") {
    const guidance = "Use the shortest duration that explains the material clearly.";
    return usesPhonon
      ? `${guidance} Budget ${phononWordsPerMinute} spoken words per minute of that duration, excluding speaker labels.`
      : guidance;
  }
  if (length === "quick" || length === "standard" || length === "deep") {
    const { min, max, instruction } = durationPresets[length];
    const guidance = `${instruction} Aim for ${min}–${max} minutes.`;
    return usesPhonon
      ? `${guidance} Target ${min * phononWordsPerMinute}–${max * phononWordsPerMinute} spoken words in total, excluding speaker labels.`
      : guidance;
  }
  return usesPhonon
    ? `Aim for ${length} minutes at about ${phononWordsPerMinute} words per minute. Target ${Number(length) * phononWordsPerMinute} spoken words in total, excluding speaker labels.`
    : `Aim for ${length} minutes at about 140 words per minute. Target ${Number(length) * 140} spoken words in total, excluding speaker labels.`;
}

/* oxlint-enable t3code/no-untranslated-copy */

export function podcastSectionMinutes(length: Length): number[] {
  if (!isTargetMinutes(length)) return [];
  const minutes = Number(length);
  if (minutes <= 15) return [];
  const count = Math.ceil(minutes / 15);
  return Array.from(
    { length: count },
    (_, i) => Math.round(((i + 1) * minutes) / count) - Math.round((i * minutes) / count),
  );
}
function readEpisodeSettings(message: string): EpisodeSettings {
  const line = message.match(
    /^Narration settings: (?:(?:q8|fp32), )?(\w+), (\w+), (quick|standard|deep|auto|[0-9]+)(?:, ([a-zA-Z-]+))?$/mu,
  );
  const voice = (value: string | undefined): PodcastVoice | undefined =>
    value && Object.hasOwn(PODCAST_VOICES, value) ? (value as PodcastVoice) : undefined;
  const reviewFirst = !message
    .split("\nEpisode focus:")[0]
    ?.includes("\nAudio generation: narrate while writing\n");
  if (!line) return { ...defaultEpisode, reviewFirst };
  const depth = line[3];
  return {
    reviewFirst,
    language: PODCAST_LANGUAGES.find((code) => code === line[4]) ?? "en",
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

function isPodcastRequest(text: string) {
  return (
    text.startsWith(scriptRequest + "\n") ||
    text.startsWith(revisionRequest + "\n") ||
    text.startsWith("Write an English podcast script using only the supplied source excerpts.")
  );
}

export function audioStem(id: string) {
  const original = "podcast-" + id.toLowerCase();
  // Keep filenames for existing episodes. Imported and CLI thread IDs can contain colons.
  return /^[a-z0-9_-]{1,180}$/u.test(original)
    ? original
    : "podcast-" + bytesToHex(sha256(new TextEncoder().encode(id)));
}

// During a turn, chat can display an assistant item before its conversation message exists.
export function livePodcastScript(
  projection: Pick<OrchestrationV2ThreadProjection, "visibleTurnItems" | "messages" | "turnItems">,
  runId: RunId,
) {
  const reply = projection.visibleTurnItems.findLast(
    ({ item }) =>
      item.runId === runId &&
      item.type === "assistant_message" &&
      item.phase !== "commentary" &&
      item.delivery !== "async",
  )?.item;
  if (reply?.type === "assistant_message" && reply.text) return reply.text;

  const message = projection.messages.findLast(
    (item) => item.role === "assistant" && item.runId === runId,
  );
  if (!message) return "";
  const item = projection.turnItems.findLast(
    (entry) => entry.type === "assistant_message" && entry.messageId === message.id,
  );
  if (
    item?.type === "assistant_message" &&
    (item.phase === "commentary" || item.delivery === "async")
  )
    return "";
  return message.text;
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
    if (!isPodcastRequest(message.text)) continue;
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
      oversized: (script?.length ?? 0) > MAX_PODCAST_SCRIPT_CHARACTERS,
      library: readLibrary(message.text),
      unreadable: script === "PODCAST_SOURCES_UNREADABLE",
    });
  }
  return versions;
}

export type PodcastVersion = ReturnType<typeof podcastVersions>[number] & {
  episodeId?: string;
  scriptVersionId?: string;
  sourceReport?: readonly import("./podcastSourceReport").PodcastSourceResult[];
  sourceRoot?: string;
  uploadedSources?: readonly string[];
  hasPastedText?: boolean;
};
