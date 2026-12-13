export type PodcastSpeaker = "first" | "second";
type Turn = { speaker: PodcastSpeaker; text: string };

function scriptError(message: string) {
  return Object.assign(new Error(message), { name: "PodcastScriptError" });
}

export function isPodcastScriptError(error: unknown) {
  return error instanceof Error && error.name === "PodcastScriptError";
}

const host = /^(?:(\*\*|__)Host[ \t]*([12])(?:\1[:：]|[:：]\1)|Host[ \t]*([12])[:：])[ \t]*/iu;
const possibleLabel =
  /^(?:[-*]\s+)?(?:\*{1,3}|_{1,3})?\[?([\p{L}][\p{L}\p{M}\p{N} \t.'’_-]{0,63})\]?(?:\*{1,3}|_{1,3})?[:：]/u;
const labelHelp =
  'Start turns with "Host 1:" or "Host 2:", even when the dialogue is in another language.';

export function parsePodcastDialogue(
  script: string,
  requireBoth: boolean,
  precedingLines = 0,
): Turn[] {
  const turns: Turn[] = [];
  let turn: Turn | undefined;
  for (const [i, line] of script.split(/\r?\n/u).entries()) {
    const trimmed = line.trimStart();
    const marker = host.exec(trimmed);
    if (marker) {
      turn = {
        text: trimmed.slice(marker[0].length),
        speaker: (marker[2] ?? marker[3]) === "1" ? "first" : "second",
      };
      turns.push(turn);
      continue;
    }
    const label = possibleLabel.exec(trimmed)?.[1]?.trim();
    if (label) {
      throw scriptError(
        `Unexpected speaker label "${label}" on line ${precedingLines + i + 1}. ${labelHelp}`,
      );
    }
    if (turn) {
      turn.text += "\n" + line;
    } else if (trimmed) {
      throw scriptError(`Unassigned dialogue on line ${precedingLines + i + 1}. ${labelHelp}`);
    }
  }
  const spoken = turns.flatMap(({ speaker, text }) =>
    text.trim() ? [{ speaker, text: text.trim() }] : [],
  );
  if (requireBoth && new Set(spoken.map(({ speaker }) => speaker)).size !== 2) {
    throw scriptError(`Two-speaker narration needs spoken text for both hosts. ${labelHelp}`);
  }
  return spoken;
}

const maxSpeechInputLength = 1200;

export function splitPodcastPassages(
  script: string,
  dual: boolean,
  partial = false,
  byLine = false,
  maxPassageLength = maxSpeechInputLength,
) {
  const turns = dual
    ? parsePodcastDialogue(script, !partial)
    : [{ speaker: "first" as const, text: script }];
  return turns.flatMap((turn) =>
    (byLine ? turn.text.split(/\n+/u) : [turn.text]).flatMap((line) => {
      const sections: Turn[] = [];
      let part = "";
      const text = line.trim().replace(/\s+/gu, " ");
      const sentences =
        maxPassageLength < maxSpeechInputLength ? text.split(/(?<=[.!?]) /u) : [text];
      for (const sentence of sentences) {
        if (part && part.length + sentence.length + 1 > maxPassageLength) {
          sections.push({ text: part, speaker: turn.speaker });
          part = "";
        }
        for (const word of sentence.split(" ")) {
          if (word.length > maxSpeechInputLength)
            throw scriptError("A word in this passage exceeds the speech engine’s input limit.");
          if (part && part.length + word.length + 1 > maxPassageLength) {
            sections.push({ text: part, speaker: turn.speaker });
            part = "";
          }
          part = part ? part + " " + word : word;
        }
      }
      if (part) sections.push({ text: part, speaker: turn.speaker });
      return sections;
    }),
  );
}

export function podcastScriptText(contents: string): string {
  const markdown = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(contents);
  return markdown && /^podcast:[ \t]*1[ \t]*$/mu.test(markdown[1]!)
    ? markdown[2]!
        .trim()
        .replace(/^# Script(?:\r?\n|$)/u, "")
        .trim()
    : contents.trim();
}
