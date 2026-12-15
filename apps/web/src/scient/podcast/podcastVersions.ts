import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { isTargetMinutes, type PodcastDocument } from "@t3tools/shared/podcastDocument";

export {
  defaultEpisode,
  isTargetMinutes,
  MAX_PODCAST_MINUTES,
  type EpisodeSettings,
  type PodcastLibrarySource,
} from "@t3tools/shared/podcastDocument";

/** An episode script with the file stem its MP3 and Markdown share in the Podcasts folder. */
export type PodcastVersion = PodcastDocument & { stem: string };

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

/** A file-safe stem for a podcast document opened outside the Podcasts folder. */
export function audioStem(id: string) {
  const original = "podcast-" + id.toLowerCase();
  return /^[a-z0-9_-]{1,180}$/u.test(original)
    ? original
    : "podcast-" + bytesToHex(sha256(new TextEncoder().encode(id)));
}
