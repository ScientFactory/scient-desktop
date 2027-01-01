import { richTextAppendBoundary } from "@t3tools/client-runtime/composer-editor/rich-text-doc";

export interface VoiceDraftReplacement {
  readonly rangeStart: number;
  readonly rangeEnd: number;
  readonly replacement: string;
}

function composeDraft(base: string, addition: string, richText: boolean): string {
  const trimmedAddition = addition.trim();
  if (trimmedAddition.length === 0) return base;
  // Scient already separates words and marks. A closing fence or rule needs its own line.
  const separator =
    richText && richTextAppendBoundary(base, trimmedAddition) === "line"
      ? "\n"
      : base.length > 0 && !/\s$/u.test(base)
        ? " "
        : "";
  return `${base}${separator}${trimmedAddition}`;
}

export function buildVoiceDraftReplacement(
  currentDraft: string,
  transcript: string,
  richText = false,
): VoiceDraftReplacement {
  return {
    rangeStart: 0,
    rangeEnd: currentDraft.length,
    replacement: composeDraft(currentDraft, transcript, richText),
  };
}

export function applyVoiceTranscript(
  currentDraft: string,
  transcript: string,
  replaceDraft: (rangeStart: number, rangeEnd: number, replacement: string) => boolean,
  richText: boolean,
): boolean {
  const { rangeStart, rangeEnd, replacement } = buildVoiceDraftReplacement(
    currentDraft,
    transcript,
    richText,
  );
  return replaceDraft(rangeStart, rangeEnd, replacement);
}
