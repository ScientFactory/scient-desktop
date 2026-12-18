import { describe, expect, it } from "vite-plus/test";
import {
  acceptSpeakerNames,
  parseSpeakerNames,
  speakerNameEvidence,
  speakerNamePrompt,
} from "./speakerNames.ts";

const lines = [
  { id: "1", speaker: "Speaker 1", text: "Good morning everyone, I'm Dana and I run the lab." },
  { id: "2", speaker: "Speaker 1", text: "Ari, what did the samples show?" },
  { id: "3", speaker: "Speaker 2", text: "They look clean." },
  { id: "4", speaker: "Speaker 3", text: "Thanks Ari." },
  { id: "5", speaker: "Speaker 2", text: "Sure." },
  { id: "6", speaker: "Speaker 3", text: "אני נועה, אני מצטרפת מתל אביב." },
];
const propose = (label: string, name: string | null, ...ids: string[]) => ({
  label,
  name,
  evidence_segment_ids: ids,
});

describe("acceptSpeakerNames", () => {
  it("accepts a self-introduction and a name said right before the speaker's turn", () => {
    const names = acceptSpeakerNames(lines, [
      propose("Speaker 1", "Dana", "1"),
      propose("Speaker 2", "Ari", "2"),
      propose("Speaker 3", "נועה", "6"),
    ]);
    expect(Object.fromEntries(names)).toEqual({
      "Speaker 1": "Dana",
      "Speaker 2": "Ari",
      "Speaker 3": "נועה",
    });
  });

  it("rejects a name the cited line does not say", () => {
    expect(acceptSpeakerNames(lines, [propose("Speaker 2", "Ariel", "2")]).size).toBe(0);
    // Part of a longer word is not the name.
    expect(acceptSpeakerNames(lines, [propose("Speaker 1", "Dan", "1")]).size).toBe(0);
  });

  it("rejects a cited line far from the speaker's turns", () => {
    // Line 1 names Dana, but Speaker 2 speaks neither in it nor next to it.
    expect(acceptSpeakerNames(lines, [propose("Speaker 2", "Dana", "1")]).size).toBe(0);
  });

  it("rejects unknown labels and lines, nulls, placeholders and long names", () => {
    const names = acceptSpeakerNames(lines, [
      propose("Speaker 9", "Dana", "1"),
      propose("Speaker 1", "Dana", "nope"),
      propose("Speaker 2", null, "2"),
      propose("Speaker 3", "Speaker 2", "4"),
      propose("Speaker 1", "x".repeat(41), "1"),
    ]);
    expect(names.size).toBe(0);
  });

  it("gives a name to nobody when two speakers would share it", () => {
    // Line 4 thanks Ari and sits next to both Speaker 2's turn and Speaker 3's own.
    const names = acceptSpeakerNames(lines, [
      propose("Speaker 2", "Ari", "2"),
      propose("Speaker 3", "ari", "4"),
    ]);
    expect(names.size).toBe(0);
  });
});

describe("speakerNameEvidence", () => {
  it("keeps the first turns of each speaker and the lines around a likely name", () => {
    const long = Array.from({ length: 30 }, (_, index) => ({
      id: String(index),
      speaker: index % 2 ? "Speaker 2" : "Speaker 1",
      text: index === 20 ? "so let me hand over to you, Noa." : "and then it was fine",
    }));
    expect(speakerNameEvidence(long).map(({ id }) => id)).toEqual([
      ...Array.from({ length: 10 }, (_, index) => String(index)),
      "19",
      "20",
      "21",
    ]);
  });

  it("does not take a sentence's first word for a name", () => {
    const plain = Array.from({ length: 8 }, (_, index) => ({
      id: String(index),
      speaker: "Speaker 1",
      text: "Then it rained. And it stopped.",
    }));
    expect(speakerNameEvidence(plain)).toHaveLength(5);
  });
});

it("parses the model's JSON, also inside a code fence", () => {
  expect(
    parseSpeakerNames(
      '```json\n{"speakers":[{"label":"Speaker 1","name":"Dana","evidence_segment_ids":["1"]}]}\n```',
    ),
  ).toEqual([{ label: "Speaker 1", name: "Dana", evidence_segment_ids: ["1"] }]);
  expect(parseSpeakerNames("no names here")).toBeUndefined();
  expect(parseSpeakerNames('{"speakers":[{"label":1}]}')).toBeUndefined();
});

it("puts the labels and evidence in the prompt as data", () => {
  const prompt = speakerNamePrompt(lines, "Participants: Dana, Ari");
  expect(prompt).toContain('"labels":["Speaker 1","Speaker 2","Speaker 3"]');
  expect(prompt).toContain("Participants: Dana, Ari");
});
