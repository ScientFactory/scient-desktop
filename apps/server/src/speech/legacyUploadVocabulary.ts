import type { SpeechTranscriptionOptions } from "@t3tools/contracts/speech";
import type { TranscriptionWord } from "@t3tools/contracts/transcriptionWords";
import {
  dictationSpelling,
  legacyDictationVocabulary,
  legacyDictationWords,
} from "@t3tools/shared/speech";
import { mergeWords, recognitionTerms } from "../transcription/words.ts";

export function legacyUploadVocabulary(
  options: SpeechTranscriptionOptions,
  words: readonly TranscriptionWord[],
  language: string,
  /** The provider's term rule; rejected terms leave their slots to the next ones. */
  accepts?: (term: string) => boolean,
) {
  const legacy = legacyDictationVocabulary(options);
  const selected = mergeWords([words], language, "", words.length);
  if (selected.length === 0) {
    return accepts === undefined ? legacy : { ...legacy, hints: legacy.hints.filter(accepts) };
  }
  return {
    hints: recognitionTerms(selected, legacy.hints, accepts),
    spell: dictationSpelling([...selected, ...legacyDictationWords(options)]),
  };
}
