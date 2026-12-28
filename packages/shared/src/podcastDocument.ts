import { MAX_PODCAST_AUDIO_BYTES } from "@t3tools/contracts/project";
import {
  PhononPodcastVoice,
  PODCAST_LANGUAGES,
  type PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  readDesktopPodcastVoices,
  type DesktopPodcastVoiceSelection,
} from "./desktopPodcastVoices.ts";
import { podcastScriptText } from "./podcastDialogue.ts";
import { compareSemverVersions } from "./semver.ts";

type Length = "quick" | "standard" | "deep" | "auto" | `${number}`;
export type PodcastLibrarySource = { id: string; title: string };

export const PODCAST_MP3_KBPS = 96;

export function podcastStemForTitle(title: string, versionId: string) {
  const safeTitle = title
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N} '\u2019,-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  const letters = Array.from(safeTitle);
  const prefix = letters.slice(0, 46).join("");
  const readableTitle =
    (letters.length > 46 && letters[46] !== " "
      ? prefix.replace(/ \S*$/u, "")
      : prefix
    ).trimEnd() || "Episode";
  return readableTitle + "__" + versionId.slice(0, 8);
}

export const MAX_PODCAST_MINUTES = Math.min(
  60,
  Math.floor((MAX_PODCAST_AUDIO_BYTES * 8) / (PODCAST_MP3_KBPS * 1_000 * 60)),
);
export function isTargetMinutes(value: string): value is `${number}` {
  return /^[1-9]\d*$/u.test(value) && Number(value) <= MAX_PODCAST_MINUTES;
}

export const PODCAST_VOICES = {
  af_heart: "Heart",
  am_adam: "Adam",
  af_bella: "Bella",
  am_michael: "Michael",
  bf_emma: "Emma",
  bm_george: "George",
  af_alloy: "Alloy",
  af_aoede: "Aoede",
  af_jessica: "Jessica",
  af_kore: "Kore",
  af_nicole: "Nicole",
  af_nova: "Nova",
  af_river: "River",
  af_sarah: "Sarah",
  af_sky: "Sky",
  am_echo: "Echo",
  am_eric: "Eric",
  am_fenrir: "Fenrir",
  am_liam: "Liam",
  am_onyx: "Onyx",
  am_puck: "Puck",
  am_santa: "Santa",
  bf_alice: "Alice",
  bf_isabella: "Isabella",
  bf_lily: "Lily",
  bm_daniel: "Daniel",
  bm_fable: "Fable",
  bm_lewis: "Lewis",
} as const;

export type PodcastVoice = keyof typeof PODCAST_VOICES;
export const DEFAULT_PODCAST_VOICES: readonly PodcastVoice[] = [
  "af_heart",
  "am_adam",
  "af_bella",
  "am_michael",
  "bf_emma",
  "bm_george",
];

export const defaultEpisode = {
  hosts: 1,
  length: "20",
  language: "en",
  reviewFirst: false,
} as const;
export type EpisodeSettings = {
  /** Two hosts speak as `Host 1:` and `Host 2:` turns. */
  hosts: 1 | 2;
  voice?: PodcastVoice;
  secondVoice?: PodcastVoice;
  desktopVoices?: DesktopPodcastVoiceSelection;
  reverseVoices?: true;
  phononVoice?: PhononPodcastVoice;
  secondPhononVoice?: PhononPodcastVoice;
  length: Length;
  language: PodcastLanguage;
  reviewFirst: boolean;
};

export type PodcastPdfPageRange = { first: number; last: number };

export type PodcastSourceResult = {
  name: string;
  status: "ready" | "abstract" | "unreadable";
  reason?: string;
  path?: string;
  sourceId?: string;
  pdfFileName?: string;
  pdfPages?: readonly PodcastPdfPageRange[];
};

export type PodcastSourceListEntry = Omit<PodcastSourceResult, "status"> & {
  status?: PodcastSourceResult["status"];
};

function isPodcastPdfPageRange(value: unknown): value is PodcastPdfPageRange {
  return Boolean(
    value &&
    typeof value === "object" &&
    "first" in value &&
    typeof value.first === "number" &&
    Number.isSafeInteger(value.first) &&
    "last" in value &&
    typeof value.last === "number" &&
    Number.isSafeInteger(value.last) &&
    value.first > 0 &&
    value.last >= value.first,
  );
}

export type PodcastDocument = {
  episodeId?: string;
  scriptVersionId?: string;
  settings: EpisodeSettings;
  /** Older documents outside Podcasts derive the recording name from these voice IDs. */
  legacyVoices?: { voice: string; secondVoice?: string };
  sources: readonly string[];
  library: readonly PodcastLibrarySource[];
  uploadedSources?: readonly string[];
  hasPastedText?: boolean;
  sourceRoot?: string;
  sourceReport?: readonly PodcastSourceResult[];
  focus: string;
  exchange?: string;
  planning?: readonly { request: string; reply: string }[];
  script: string;
};

export function formatPodcastDocument(document: PodcastDocument) {
  const {
    settings,
    sources,
    library,
    uploadedSources,
    hasPastedText,
    sourceRoot,
    sourceReport,
    focus,
    episodeId,
    scriptVersionId,
    exchange,
    planning,
    script,
  } = document;
  return [
    "---",
    "podcast: 1",
    ...Object.entries({
      ...settings,
      sources,
      library,
      focus,
      ...(episodeId ? { episodeId } : {}),
      ...(scriptVersionId ? { scriptVersionId } : {}),
      ...(uploadedSources?.length ? { uploadedSources } : {}),
      ...(hasPastedText ? { hasPastedText: true } : {}),
      ...(sourceRoot ? { sourceRoot } : {}),
      ...(sourceReport?.length ? { sourceReport } : {}),
      ...(exchange ? { exchange } : {}),
      ...(planning?.length ? { planning } : {}),
    }).map(([key, value]) => key + ": " + JSON.stringify(value)),
    "---",
    "",
    "# Script",
    "",
    script,
    "",
  ].join("\n");
}

export function readPodcastDocument(contents: string): PodcastDocument | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(contents);
  if (!match) return;
  const fields = new Map<string, unknown>();
  for (const line of match[1]!.split(/\r?\n/u)) {
    const field = /^(\w+):\s*(.*)$/u.exec(line);
    if (!field) continue;
    try {
      fields.set(field[1]!, JSON.parse(field[2]!));
    } catch {
      fields.set(field[1]!, field[2]);
    }
  }
  const hosts = fields.get("hosts");
  // Before `hosts`, a two-host document named a second voice.
  const voice = fields.get("voice");
  const secondVoice = fields.get("secondVoice");
  const phononVoice = PhononPodcastVoice.literals.find((id) => id === fields.get("phononVoice"));
  const secondPhononVoice = PhononPodcastVoice.literals.find(
    (id) => id === fields.get("secondPhononVoice"),
  );
  const length = fields.get("length");
  const language = PODCAST_LANGUAGES.find((code) => code === fields.get("language"));
  const desktopVoices = readDesktopPodcastVoices(fields.get("desktopVoices"), language ?? "en");
  const voiceIds = Object.keys(PODCAST_VOICES) as PodcastVoice[];
  const selectedVoice = voiceIds.find((id) => id === voice);
  const selectedSecondVoice = voiceIds.find((id) => id === secondVoice);
  const sources = fields.get("sources");
  const library = fields.get("library");
  const focus = fields.get("focus");
  const exchange = fields.get("exchange");
  const planning = fields.get("planning");
  const uploadedSources = fields.get("uploadedSources");
  const sourceReport = fields.get("sourceReport");
  const sourceRoot = fields.get("sourceRoot");
  const episodeId = fields.get("episodeId");
  const scriptVersionId = fields.get("scriptVersionId");
  const isId = (value: unknown): value is string =>
    typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
  if (
    fields.get("podcast") !== 1 ||
    (hosts !== undefined && hosts !== 1 && hosts !== 2) ||
    typeof length !== "string" ||
    !(["quick", "standard", "deep", "auto"].includes(length) || isTargetMinutes(length)) ||
    !language ||
    !Array.isArray(sources) ||
    !sources.every((source) => typeof source === "string") ||
    !Array.isArray(library) ||
    !library.every(
      (source) => source && typeof source.id === "string" && typeof source.title === "string",
    ) ||
    typeof focus !== "string"
  )
    return;
  return {
    ...(isId(episodeId) ? { episodeId } : {}),
    ...(isId(scriptVersionId) ? { scriptVersionId } : {}),
    ...(hosts === undefined && typeof voice === "string"
      ? { legacyVoices: { voice, ...(typeof secondVoice === "string" ? { secondVoice } : {}) } }
      : {}),
    settings: {
      language,
      ...(selectedVoice ? { voice: selectedVoice } : {}),
      ...(selectedSecondVoice ? { secondVoice: selectedSecondVoice } : {}),
      ...(desktopVoices ? { desktopVoices } : {}),
      hosts: hosts === 2 || (hosts === undefined && typeof secondVoice === "string") ? 2 : 1,
      length: length as EpisodeSettings["length"],
      reviewFirst: fields.get("reviewFirst") === true,
      ...(fields.get("reverseVoices") === true ? { reverseVoices: true as const } : {}),
      ...(phononVoice ? { phononVoice } : {}),
      ...(secondPhononVoice ? { secondPhononVoice } : {}),
    },
    sources,
    library,
    ...(Array.isArray(uploadedSources) && uploadedSources.every((name) => typeof name === "string")
      ? { uploadedSources }
      : {}),
    ...(fields.get("hasPastedText") === true ? { hasPastedText: true } : {}),
    ...(typeof sourceRoot === "string" && sourceRoot ? { sourceRoot } : {}),
    ...(Array.isArray(sourceReport) &&
    sourceReport.every(
      (entry) =>
        entry &&
        typeof entry.name === "string" &&
        ["ready", "abstract", "unreadable"].includes(entry.status) &&
        (entry.reason === undefined || typeof entry.reason === "string") &&
        (entry.path === undefined || typeof entry.path === "string") &&
        (entry.sourceId === undefined || typeof entry.sourceId === "string") &&
        (entry.pdfFileName === undefined || typeof entry.pdfFileName === "string") &&
        (entry.pdfPages === undefined ||
          (Array.isArray(entry.pdfPages) && entry.pdfPages.every(isPodcastPdfPageRange))),
    )
      ? { sourceReport }
      : {}),
    focus,
    ...(typeof exchange === "string" ? { exchange } : {}),
    ...(Array.isArray(planning)
      ? {
          planning: planning.filter(
            (entry) =>
              entry && typeof entry.request === "string" && typeof entry.reply === "string",
          ),
        }
      : {}),
    script: podcastScriptText(contents),
  };
}

/** The first Scient Agent release whose `auth-gateway stdio` speaks with the Grok sign-in. */
export const GROK_SPEECH_VERSION = "0.2.0";

/** Whether this provider is a checked Scient Agent, 0.2.0 or later, signed in to Grok. */
export function canNarrateWithGrok(provider: ServerProvider): boolean {
  const version =
    provider.installedVersion === undefined ? provider.version : provider.installedVersion;
  return Boolean(
    provider.enabled &&
    provider.driver === "scient" &&
    provider.installed &&
    provider.probePending !== true &&
    version &&
    compareSemverVersions(version, GROK_SPEECH_VERSION) >= 0 &&
    provider.connection?.accounts?.some(
      (account) => account.id === "xai-oauth" && account.connected,
    ),
  );
}
