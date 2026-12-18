/** Who spoke when, in source seconds, as a diarizer reports it. Speakers are opaque cluster ids. */
export type SpeakerTurn = {
  readonly start: number;
  readonly end: number;
  readonly speaker: number;
};

type Timed = { readonly start: number; readonly end: number };

/** A pause or missed speech takes the closest voice only when it is this near. */
const nearestTurnSeconds = 1.5;
/** A segment this long, with two voices each covering this share of it, is flagged, not split. */
const overlapReviewSeconds = 4;
const overlapReviewShare = 0.35;

const overlap = (a: Timed, b: Timed) =>
  Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const gap = (a: Timed, b: Timed) => Math.max(0, a.start - b.end, b.start - a.end);

/**
 * Labels each transcript segment with the voice that covers most of it, numbered "Speaker N" in
 * order of first appearance. Segments are sentence-level, so a segment two voices share is
 * flagged for review instead of split.
 */
export function assignSpeakers<S extends Timed & { speaker: string | null; needsReview?: boolean }>(
  segments: readonly S[],
  turns: readonly SpeakerTurn[],
): S[] {
  const labels = new Map<number, string>();
  let previous: number | undefined;
  return segments.map((segment) => {
    const covered = new Map<number, number>();
    for (const turn of turns) {
      const seconds = overlap(segment, turn);
      if (seconds > 0) covered.set(turn.speaker, (covered.get(turn.speaker) ?? 0) + seconds);
    }
    let speaker: number | undefined;
    let best = 0;
    for (const [candidate, seconds] of covered)
      if (seconds > best) {
        best = seconds;
        speaker = candidate;
      }
    if (speaker === undefined) {
      let nearest = nearestTurnSeconds;
      for (const turn of turns) {
        const distance = gap(segment, turn);
        if (distance <= nearest) {
          nearest = distance;
          speaker = turn.speaker;
        }
      }
    }
    speaker ??= previous;
    previous = speaker;
    if (speaker === undefined) return segment;
    let label = labels.get(speaker);
    if (!label) {
      label = `Speaker ${labels.size + 1}`;
      labels.set(speaker, label);
    }
    const length = segment.end - segment.start;
    const shared =
      length > overlapReviewSeconds &&
      [...covered.values()].filter((seconds) => seconds >= overlapReviewShare * length).length >= 2;
    return { ...segment, speaker: label, ...(shared ? { needsReview: true } : {}) };
  });
}

/** Whether a transcript already says who spoke: any line carries a speaker. */
export const hasSpeakers = (segments: readonly { speaker?: string | null }[]) =>
  segments.some(({ speaker }) => Boolean(speaker?.trim()));

/**
 * Gives every line of one speaker another name. A name another speaker already has merges the two.
 */
export function renameSpeaker<S extends { speaker: string | null }>(
  segments: readonly S[],
  from: string,
  to: string,
): S[] {
  const name = to.trim();
  if (!name || name === from) return [...segments];
  return segments.map((segment) =>
    segment.speaker === from ? { ...segment, speaker: name } : segment,
  );
}
