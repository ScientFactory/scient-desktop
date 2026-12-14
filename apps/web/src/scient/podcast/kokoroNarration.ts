import type { KokoroTTS } from "kokoro-js";
import type { PodcastVoice } from "./podcastModels";

const modelTokenLimit = 512;
const sentencePackingSize = 240;
const tokenLimitError = "KokoroTokenLimitError";

export function guardKokoroTokenizer(tokenizer: KokoroTTS["tokenizer"]): KokoroTTS["tokenizer"] {
  const limit = Math.min(modelTokenLimit, tokenizer.model_max_length ?? modelTokenLimit);
  // Kokoro's generate() calls this after phonemizing and would otherwise request truncation.
  return new Proxy(tokenizer, {
    apply(target, _receiver, [phonemes, options]: Parameters<KokoroTTS["tokenizer"]>) {
      const encoding = target(phonemes, { ...options, truncation: false });
      const count = encoding.input_ids.dims.at(-1)!;
      if (count > limit) {
        throw Object.assign(
          new Error(
            `A passage exceeds Kokoro's ${limit}-token limit. Shorten it or split it at a word boundary.`,
          ),
          { name: tokenLimitError },
        );
      }
      if (count <= 2) throw new Error("Kokoro could not pronounce a passage in the script.");
      return encoding;
    },
  });
}

export function kokoroPassages(text: string, language: string): string[] {
  const sentences = new Intl.Segmenter(language, { granularity: "sentence" }).segment(text);
  const passages: string[] = [];
  let part = "";
  for (const { segment } of sentences) {
    const sentence = segment.trim().replace(/\s+/gu, " ");
    if (!sentence) continue;
    if (part && part.length + sentence.length + 1 > sentencePackingSize) {
      passages.push(part);
      part = "";
    }
    for (const word of sentence.split(" ")) {
      if (part && part.length + word.length + 1 > sentencePackingSize) {
        passages.push(part);
        part = "";
      }
      part = part ? `${part} ${word}` : word;
    }
  }
  if (part) passages.push(part);
  return passages;
}

export async function generateKokoroPassage(
  narrator: Pick<KokoroTTS, "generate">,
  text: string,
  voice: PodcastVoice,
  consumeAudio: (audio: Awaited<ReturnType<KokoroTTS["generate"]>>) => void,
): Promise<void> {
  let audio: Awaited<ReturnType<KokoroTTS["generate"]>>;
  try {
    audio = await narrator.generate(text, { voice });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== tokenLimitError) throw error;
    const middle = Math.floor(text.length / 2);
    const before = text.lastIndexOf(" ", middle);
    const after = text.indexOf(" ", middle);
    const split = before > 0 ? before : after;
    if (split <= 0) throw error;
    await generateKokoroPassage(narrator, text.slice(0, split), voice, consumeAudio);
    return generateKokoroPassage(narrator, text.slice(split + 1), voice, consumeAudio);
  }
  consumeAudio(audio);
}
