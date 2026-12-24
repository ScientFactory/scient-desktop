import {
  MAX_PODCAST_SCRIPT_CHARACTERS,
  PodcastJobState,
  PodcastNarrationEngine,
} from "@t3tools/contracts/project";
import { PhononPodcastVoice, PODCAST_LANGUAGES } from "@t3tools/contracts/scient/chatGptDictation";
import { TrimmedNonEmptyString, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { MAX_PODCAST_MINUTES } from "@t3tools/shared/podcastDocument";
import * as Schema from "effect/Schema";

/** Episodes live in the project's main workspace, whichever checkout asks. */
export type PodcastProject = { readonly projectId: ProjectId };

const scriptPath = Schema.String.check(
  Schema.isPattern(/^Podcasts\/[^<>:"/\\|?*\p{Cc}]{1,200}\.md$/u),
  Schema.makeFilter((value) => !/[. ]$/u.test(value.slice(0, -3))),
);
const revision = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u));
const title = TrimmedNonEmptyString.check(Schema.isMaxLength(180));
const script = TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_PODCAST_SCRIPT_CHARACTERS));
const language = Schema.Literals(PODCAST_LANGUAGES);
const speakers = Schema.Literals([1, 2]);
const settings = {
  focus: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8000))),
  language: Schema.optionalKey(language),
  speakers: Schema.optionalKey(speakers),
  targetMinutes: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_PODCAST_MINUTES })),
  ),
  phononVoice: Schema.optionalKey(PhononPodcastVoice),
  secondPhononVoice: Schema.optionalKey(PhononPodcastVoice),
};
export const PodcastCreate = Schema.Struct({
  title,
  script,
  ...settings,
  sources: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))).check(
      Schema.isMaxLength(100),
    ),
  ),
});
export const PodcastEdit = Schema.Struct({
  scriptPath,
  revision,
  title: Schema.optionalKey(title),
  script,
  ...settings,
});
export const PodcastRead = Schema.Struct({ scriptPath });
export const PodcastList = Schema.Struct({
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }))),
});
export const PodcastStart = Schema.Struct({
  scriptPath,
  revision,
  provider: Schema.optionalKey(PodcastNarrationEngine.fields.provider),
  engineId: Schema.optionalKey(PodcastNarrationEngine.fields.engineId),
});
const PodcastListing = Schema.Struct({
  title: Schema.String,
  scriptPath: Schema.optionalKey(scriptPath),
  audioFile: Schema.optionalKey(Schema.String),
});
export const PodcastListResult = Schema.Struct({
  episodes: Schema.Array(PodcastListing),
  nextOffset: Schema.optionalKey(Schema.Int),
});
export const PodcastEpisode = Schema.Struct({
  title: Schema.String,
  scriptPath,
  revision,
  episodeId: Schema.optionalKey(Schema.String),
  scriptVersionId: Schema.optionalKey(Schema.String),
  script: Schema.String,
  focus: Schema.String,
  language,
  speakers,
  phononVoice: Schema.optionalKey(PhononPodcastVoice),
  secondPhononVoice: Schema.optionalKey(PhononPodcastVoice),
  reverseVoices: Schema.optionalKey(Schema.Literal(true)),
  length: Schema.String,
  sources: Schema.Array(Schema.String),
  library: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
});
export const PodcastJobResult = Schema.Struct({ job: Schema.NullOr(PodcastJobState) });
