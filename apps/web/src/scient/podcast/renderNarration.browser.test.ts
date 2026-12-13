import { expect, it, vi } from "vitest";
import { encodeWavClip } from "../voice/voiceWavEncoder";
import { createNarrationTrack, renderNarration } from "./renderNarration";

const samples = Float32Array.from({ length: 2400 }, (_, i) => Math.sin(i * 0.1) * 0.2);
const clip = encodeWavClip([samples], 24000).wavBytes;
const speech = () =>
  vi.fn(async (_text: string, _speaker: "first" | "second") => Uint8Array.from(clip).buffer);

it("narrates finished turns once and waits for the trailing turn", async () => {
  const track = await createNarrationTrack();
  const say = speech();
  const { signal } = new AbortController();
  const progress = vi.fn();
  await track.update("Host 1: Welcome.\nHost 2: Hel", true, false, signal, progress, say);
  expect(say.mock.calls).toEqual([["Welcome.", "first"]]);
  expect(progress.mock.calls).toEqual([
    [0, 1],
    [1, 1],
  ]);
  progress.mockClear();
  const final = "Host 1: Welcome.\nHost 2: Hello!";
  await track.update(final, true, true, signal, progress, say);
  expect(say.mock.calls).toEqual([
    ["Welcome.", "first"],
    ["Hello!", "second"],
  ]);
  expect(progress.mock.calls).toEqual([
    [1, 2],
    [2, 2],
  ]);
  expect((await track.finish(final)).mp3.length).toBeGreaterThan(0);
});

it("discards audio for a paragraph replaced by the writer", async () => {
  const track = await createNarrationTrack();
  const say = speech();
  const { signal } = new AbortController();
  const progress = vi.fn();
  await track.update("First draft.\nDropped paragraph.\n", false, false, signal, progress, say);
  const final = "Corrected narration.";
  await track.update(final, false, true, signal, progress, say);
  const clean = await createNarrationTrack();
  await clean.update(final, false, true, signal, progress, speech());
  expect((await track.finish(final)).mp3).toEqual((await clean.finish(final)).mp3);
});

it("rejects unassigned speech before combining a separately written continuation", async () => {
  const say = speech();
  const opening = "Host 1: Welcome.\nHost 2: Let's begin.";
  const remainder = "Twenty of 60 participants withdrew.\nHost 1: Here are the results.";
  await expect(
    renderNarration(opening, true, new AbortController().signal, vi.fn(), say, {
      remainder: Promise.resolve(remainder),
      onOpeningProgress: vi.fn(),
    }),
  ).rejects.toThrow(/unassigned/i);
  expect(say.mock.calls).toEqual([
    ["Welcome.", "first"],
    ["Let's begin.", "second"],
  ]);
});

it("submits short sentence groups without changing the saved narration script", async () => {
  const first = "בְּמַפָּה טוֹפּוֹגְרָפִית, כָּל הַנְּקֻדּוֹת עַל אוֹתוֹ קַו גֹּבַהּ נִמְצָאוֹת בְּאוֹתוֹ גֹּבַהּ.";
  const second = "כְּשֶׁקַּוֵּי הַגֹּבַהּ צְפוּפִים יוֹתֵר, הַמִּדְרוֹן תָּלוּל יוֹתֵר.";
  const third = "בּוֹאוּ נִרְאֶה אֵיךְ זֶה עוֹזֵר לִבְחֹר מַסְלוּל עֲלִיָּה.";
  const script = [first, second, third].join(" ");
  const say = speech();
  const progress = vi.fn();

  const rendered = await renderNarration(
    script,
    false,
    new AbortController().signal,
    progress,
    say,
    undefined,
    172,
  );

  expect(say.mock.calls).toEqual([
    [`${first} ${second}`, "first"],
    [third, "first"],
  ]);
  expect(progress).toHaveBeenLastCalledWith(2, 2);
  expect(rendered.script).toBe(script);
});

it("rejects an unexpected label in a non-English draft before finalizing its audio", async () => {
  const track = await createNarrationTrack();
  const say = speech();
  const { signal } = new AbortController();
  const script = "Host 1: שלום.\nHost 2: נתחיל.\n**מנחה 3:** זו הערה חשובה.";
  await expect(track.update(script, true, true, signal, vi.fn(), say)).rejects.toThrow(/מנחה 3/u);
  expect(say).not.toHaveBeenCalled();

  const corrected = "**Host 1:** שלום.\n**Host 2**: נתחיל.\nזו הערה חשובה.";
  await track.update(corrected, true, true, signal, vi.fn(), say);
  expect(say.mock.calls).toEqual([
    ["שלום.", "first"],
    ["נתחיל.", "second"],
    ["זו הערה חשובה.", "second"],
  ]);
  expect((await track.finish(corrected)).script).toBe(corrected);
});
