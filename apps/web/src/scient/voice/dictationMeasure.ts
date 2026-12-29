import type { Fields, Observe } from "../analytics/experience";
import type { VoiceWavClip } from "./voiceWavEncoder";

export interface Dictation {
  observe: Observe;
  fields: Fields;
  start: number;
}

export function languageGroup(value: string) {
  const code = value.split(/[-_]/u)[0]?.toLowerCase();
  return code && ["auto", "he", "en", "ar", "fr", "es", "de", "zh"].includes(code) ? code : "other";
}

/** Sample PCM locally at 1.5 kHz. This is an amplitude warning, not a speech detector. */
export function quality(clip: VoiceWavClip) {
  const bytes = clip.wavBytes;
  if (!bytes || bytes.length <= 45) return "unknown";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let clips = 0,
    samples = 0,
    energy = 0;
  for (let offset = 44; offset + 1 < bytes.length; offset += 32) {
    const value = Math.abs(view.getInt16(offset, true));
    energy += value * value;
    if (value >= 32700) clips++;
    samples++;
  }
  return clips / samples >= 0.01 ? "clipping" : energy / samples < 100 ** 2 ? "quiet" : "normal";
}

type Range = { start: number; end: number };
export type Receipt = (
  result:
    | "cleared"
    | "attempted"
    | "accepted"
    | "queued"
    | "rejected"
    | "unconfirmed"
    | "restored"
    | "settled",
) => void;

/** Only offsets and counts survive input events. Editing elsewhere in the prompt is not a correction. */
export class DictatedDraft {
  private ranges: Range[] = [];
  private original = 0;
  private changed = 0;
  private lexical = false;
  private mixed = false;
  private clips = 0;
  private unknown = false;
  private expected = 0;
  private fields: Fields = {};
  private first = 0;
  private resubmitted = false;
  private observe: Observe | undefined;
  private last = 0;
  constructor(
    readonly key: string,
    readonly environment: string,
  ) {}
  matches(key: string, environment: string, part?: Dictation) {
    return (
      this.key === key &&
      (!part || part.observe.context === this.observe?.context) &&
      this.environment === environment &&
      performance.now() - this.last <= 1_800_000
    );
  }
  append(before: number, end: number, length: number, part: Dictation) {
    if (this.clips && before !== this.expected) this.unknown = true;
    this.mixed ||= !this.clips && before > 0;
    if (!this.clips) this.first = part.start;
    this.last = performance.now();
    this.observe = part.observe;
    const merged = { ...part.fields };
    for (const key of ["engineClass", "correction", "languageGroup"]) {
      if (this.clips && this.fields[key] !== merged[key]) merged[key] = "mixed";
    }
    if (this.clips && this.fields.modelSize !== merged.modelSize) merged.modelSize = "unknown";
    this.fields = merged;
    this.clips++;
    this.original += length;
    if (this.clips <= 32) this.ranges.push({ start: end - length, end });
    else this.unknown = true;
    this.expected = end;
  }
  change(before: string, after: string) {
    if (before.length !== this.expected || Math.max(before.length, after.length) > 100_000)
      this.unknown = true;
    this.expected = after.length;
    if (this.unknown || before === after) return;
    let left = 0,
      right = before.length,
      next = after.length;
    while (left < right && left < next && before[left] === after[left]) left++;
    while (right > left && next > left && before[right - 1] === after[next - 1]) {
      right--;
      next--;
    }
    const delta = next - right;
    let removed = 0,
      inside = false;
    for (const range of this.ranges) {
      if (right <= range.start) {
        range.start += delta;
        range.end += delta;
        continue;
      }
      if (left >= range.end) continue;
      inside = true;
      removed += Math.max(0, Math.min(right, range.end) - Math.max(left, range.start));
      if (left < range.start || right > range.end) this.unknown = true;
      range.start = Math.min(range.start, left);
      range.end = Math.max(range.start, range.end + delta);
    }
    if (!inside) {
      this.mixed = true;
      return;
    }
    this.changed += Math.max(removed, next - left);
    this.lexical ||= /[\p{L}\p{N}]/u.test(before.slice(left, right) + after.slice(left, next));
  }
  private summary() {
    const edit = this.unknown
      ? "unknown"
      : this.changed === 0
        ? "none"
        : this.ranges.every((r) => r.start === r.end)
          ? "removed"
          : !this.lexical
            ? "punctuation"
            : this.changed / Math.max(1, this.original) <= 0.2
              ? "minor"
              : "substantial";
    return { ...this.fields, clips: this.clips, mixedTyping: this.mixed, edit };
  }
  close(step: "discarded" | "expired") {
    this.observe?.(step, this.summary());
    this.observe = undefined;
  }
  dispatch(
    currentLength = this.expected,
    ownership?: (draft: DictatedDraft, attached: boolean) => void,
  ): Receipt {
    if (currentLength !== this.expected) this.unknown = true;
    const observe = this.observe;
    const fields = { ...this.summary(), resubmitted: this.resubmitted };
    const first = this.first;
    let done = false;
    let attempted = false;
    let cleared = false;
    let accepted = false;
    let restored = false;
    observe?.("dispatched", { ...fields, elapsedMs: Math.round(performance.now() - this.last) });
    return (result) => {
      if (result === "restored") {
        if (restored || accepted) return;
        restored = true;
        observe?.("restored", fields);
        if (cleared) ownership?.(this, true);
        return;
      }
      if (done) return;
      if (result === "cleared") {
        cleared = true;
        ownership?.(this, false);
        return;
      }
      if (result === "attempted") {
        attempted = true;
        return;
      }
      done = true;
      const outcome = result === "settled" ? (attempted ? "unconfirmed" : "blocked") : result;
      accepted = outcome === "accepted" || outcome === "queued";
      if (accepted) ownership?.(this, false);
      else if (outcome !== "blocked") this.resubmitted = true;
      observe?.(outcome, { ...fields, elapsedMs: Math.round(performance.now() - first) });
    };
  }
}
