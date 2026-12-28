import { ChatGptDictationError } from "@t3tools/contracts/scient/chatGptDictation";
import { VoiceTranscriptionLanguage } from "@t3tools/contracts/voice";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import * as ProviderInstances from "../provider/ProviderInstanceRegistry.ts";
import {
  makeChatGptDictationThroughCodex,
  type CodexSignInConnection,
} from "../scient/voice/CodexChatGptDictation.ts";
import { encodeSpeechWav } from "@t3tools/shared/speech";
import { RateLimited } from "./job.ts";
import { openSpeakerRecognizer } from "./speakerRecognizer.ts";

const isLanguage = Schema.is(VoiceTranscriptionLanguage);

function chatGptLanguageHint(language: string | undefined): string | undefined {
  if (language === "fil") return "tl";
  if (language === "jw") return "jv";
  // ChatGPT accepts ISO 639-1 hints. Let it detect languages without one.
  return isLanguage(language) && language.length === 2 ? language : undefined;
}

export const dictateWithChatGptInstance = Effect.fn("Speech.dictateWithChatGptInstance")(function* (
  instances: Pick<ProviderInstances.ProviderInstanceRegistry["Service"], "getInstance">,
  id: ProviderInstanceId,
  wav: Uint8Array,
  language?: VoiceTranscriptionLanguage,
) {
  const instance = yield* instances.getInstance(id);
  if (!instance?.enabled || !instance.voiceDictation)
    return yield* new ChatGptDictationError({ reason: "agent-unavailable" });
  return yield* instance.voiceDictation.dictate({ wav, language: chatGptLanguageHint(language) });
});

export const openChatGptRecognizer = Effect.fn("Transcription.openChatGptRecognizer")(function* <E>(
  connect: Effect.Effect<CodexSignInConnection, E, Scope.Scope>,
  http: HttpClient.HttpClient,
  language: string,
) {
  const connection = yield* connect.pipe(
    Effect.timeout("30 seconds"),
    Effect.mapError(() => new ChatGptDictationError({ reason: "agent-unavailable" })),
  );
  const adapter = makeChatGptDictationThroughCodex(Effect.succeed(connection), http);
  const languageHint = chatGptLanguageHint(language);
  let uploaded = false;
  return Effect.fn("Transcription.recognizeChatGpt")(function* (pcm: Float32Array) {
    if (uploaded) yield* Effect.sleep("1 second");
    uploaded = true;
    const wav = encodeSpeechWav(pcm);
    for (const delay of [5_000, 15_000, 0]) {
      const outcome = yield* adapter.dictate({ wav, language: languageHint }).pipe(Effect.result);
      if (outcome._tag === "Success") return [{ text: outcome.success.text }];
      if (outcome.failure.reason !== "rate-limited") return yield* outcome.failure;
      if (!delay) return yield* new RateLimited();
      yield* Effect.sleep(delay);
    }
    return yield* new RateLimited();
  });
});

export const checkChatGptSignIn = Effect.fn("Transcription.checkChatGptSignIn")(
  function* <E>(connect: Effect.Effect<CodexSignInConnection, E, Scope.Scope>) {
    const connection = yield* connect;
    const status = yield* connection.client.request("account/read", { refreshToken: false });
    return status.account?.type === "chatgpt";
  },
  Effect.scoped,
  Effect.timeout("5 seconds"),
  Effect.orElseSucceed(() => null),
);

export class ChatGptEngineServices extends Context.Service<
  ChatGptEngineServices,
  {
    readonly resolve: (id?: ProviderInstanceId) => Effect.Effect<
      | {
          id: ProviderInstanceId;
          signedIn: (cwd: string) => Effect.Effect<boolean | null>;
          open: (cwd: string, language: string) => ReturnType<typeof openChatGptRecognizer>;
          /** Models of this sign-in that hear audio, so they can tell speakers apart. */
          speakerModels: readonly string[];
          openSpeakers: (
            model: string,
            language: string,
          ) => ReturnType<typeof openSpeakerRecognizer>;
        }
      | undefined
    >;
  }
>()("t3/transcription/chatgpt/ChatGptEngineServices") {}

export const layer = Layer.effect(
  ChatGptEngineServices,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const instances = yield* ProviderInstances.ProviderInstanceRegistry;
    return ChatGptEngineServices.of({
      resolve: Effect.fn("ChatGptEngineServices.resolve")(function* (id) {
        const instance = id
          ? yield* instances.getInstance(id)
          : (yield* instances.listInstances).find(
              (entry) => entry.enabled && entry.openCodexConnection,
            );
        const open = instance?.openCodexConnection;
        if (!instance?.enabled || !open) return undefined;
        const { models } = yield* instance.snapshot.getSnapshot;
        return {
          id: instance.instanceId,
          signedIn: (cwd) => checkChatGptSignIn(open(cwd)),
          open: (cwd, language) => openChatGptRecognizer(open(cwd), http, language),
          speakerModels: models.flatMap((model) => (model.supportsAudioInput ? [model.slug] : [])),
          openSpeakers: (model, language) => openSpeakerRecognizer(open, model, language),
        };
      }),
    });
  }),
);
