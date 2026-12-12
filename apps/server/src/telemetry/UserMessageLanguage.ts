import { markdownProseTextSpans } from "@scientfactory/scient-markdown";
import { detectAll } from "tinyld";

const MAX_SOURCE_CHARACTERS = 16_384;
const MAX_PROSE_CHARACTERS = 8_192;
const MIN_LETTERS = 20;
const SCRIPT_GROUPS = [
  /\p{Script=Latin}/u,
  /\p{Script=Hebrew}/u,
  /\p{Script=Arabic}/u,
  /\p{Script=Cyrillic}/u,
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  /\p{Script=Hangul}/u,
];

function letterCount(text: string): number {
  return text.match(/\p{L}/gu)?.length ?? 0;
}

function detectLanguage(text: string): string | undefined {
  if (letterCount(text) < MIN_LETTERS) return undefined;
  const [best, next] = detectAll(text);
  if (
    !best ||
    !/^[a-z]{2,3}$/u.test(best.lang) ||
    best.accuracy < 0.5 ||
    best.accuracy - (next?.accuracy ?? 0) < 0.15
  ) {
    return undefined;
  }
  return best.lang;
}

function detectMessageLanguage(text: string | undefined) {
  const source = (text ?? "").slice(0, MAX_SOURCE_CHARACTERS);
  const prose = markdownProseTextSpans(source)
    .map(({ start, end }) => source.slice(start, end))
    .join("\n")
    .replace(/\S*[@/\\]\S*/gu, " ")
    .slice(0, MAX_PROSE_CHARACTERS);
  const primary = detectLanguage(prose);
  const languages = new Set<string>();
  if (primary !== undefined) languages.add(primary);

  const words = prose.match(/[\p{L}\p{M}]+/gu) ?? [];
  const samples = [
    ...prose.split(/[\n.!?。！？]+/u).slice(0, 16),
    ...SCRIPT_GROUPS.map((script) => words.filter((word) => script.test(word)).join(" ")),
  ];
  const minimumSampleLetters = Math.max(MIN_LETTERS, letterCount(prose) * 0.2);
  for (const sample of samples) {
    if (letterCount(sample) < minimumSampleLetters) continue;
    const language = detectLanguage(sample);
    if (language !== undefined) languages.add(language);
  }

  return {
    messageLanguage: languages.size > 1 ? "mixed" : (primary ?? "unknown"),
    messageLanguages:
      languages.size > 1 ? [...languages].sort().slice(0, 8) : primary ? [primary] : [],
    messageLanguageVersion: 1,
  };
}

export function userMessageLanguage(text: string | undefined) {
  try {
    return detectMessageLanguage(text);
  } catch {
    // Optional analytics must not fail an already-accepted message submission.
    return {
      messageLanguage: "unknown",
      messageLanguages: [],
      messageLanguageVersion: 1,
    };
  }
}
