import {
  PodcastNarrationError,
  supportsPodcastLanguage,
  type WsVoiceNarrateRpc,
} from "@t3tools/contracts/scient/chatGptDictation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import type { CloudEngines } from "../../transcription/CloudEngines.ts";
import type { AccountSessionScope } from "../accounts/AccountsService.ts";

const isProviderInstanceId = Schema.is(ProviderInstanceId);

export const narratePodcastPassage = Effect.fn("Podcast.narratePassage")(function* (
  providers: Pick<ProviderInstanceRegistry["Service"], "getInstance">,
  cloud: Pick<CloudEngines["Service"], "narrate"> | undefined,
  input: typeof WsVoiceNarrateRpc.payloadSchema.Type,
  agent?: AccountSessionScope,
  options?: { readonly loggedAccounts?: Set<string> },
) {
  if (!supportsPodcastLanguage(input.provider, input.language ?? "en"))
    return yield* new PodcastNarrationError({
      detail: "This engine cannot narrate the episode language.",
    });
  if (input.provider === "phonon") {
    if (!isProviderInstanceId(input.engineId))
      return yield* new PodcastNarrationError({ detail: "Invalid Scient Agent instance." });
    const agent = yield* providers.getInstance(input.engineId);
    if (!agent?.enabled || !agent.narratePodcast)
      return yield* new PodcastNarrationError({ detail: "Local Phonon narration is unavailable." });
    const audio = input.phononVoice
      ? yield* agent.narratePodcast(input.text, input.speaker, input.phononVoice)
      : yield* agent.narratePodcast(input.text, input.speaker);
    return { audio };
  }
  if (input.provider === "grok") {
    if (!isProviderInstanceId(input.engineId))
      return yield* new PodcastNarrationError({ detail: "Invalid Scient Agent instance." });
    const agent = yield* providers.getInstance(input.engineId);
    if (!agent?.enabled || !agent.narrateGrok)
      return yield* new PodcastNarrationError({
        detail: "Grok narration through Scient Agent is unavailable.",
      });
    return { audio: yield* agent.narrateGrok(input.text, input.speaker) };
  }
  if (!cloud?.narrate)
    return yield* new PodcastNarrationError({ detail: "Cloud narration is unavailable." });
  return yield* cloud
    .narrate({ ...input, provider: input.provider }, agent, options)
    .pipe(Effect.mapError((cause) => new PodcastNarrationError({ detail: cause.detail })));
});
