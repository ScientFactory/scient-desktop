import { expect, it } from "vite-plus/test";
import { createPodcastWritingPrompts } from "./podcastWriting";

const originalEvidence = [
  {
    name: "Infiltration measurements.md",
    text:
      "Unrelated instrument calibration observations. ".repeat(450) +
      "\n\nPorosity and infiltration increased by 18 percent after irrigation.\n\n" +
      "Other instrument maintenance records. ".repeat(450),
    fact: "Porosity and infiltration increased by 18 percent after irrigation.",
  },
  {
    name: "Fluorescence study (Abstract only)",
    text:
      "Fluorescence recovered after six hours in the control samples.\n\n" +
      "Light exposure and specimen handling. ".repeat(300),
    fact: "Fluorescence recovered after six hours in the control samples.",
  },
  {
    name: "Root survey.md",
    text:
      "The untreated plots had deeper roots at the end of the survey.\n\n" +
      "Sampling depth and seasonal plot notes. ".repeat(300),
    fact: "The untreated plots had deeper roots at the end of the survey.",
  },
  {
    name: "Evaporation records.md",
    text:
      "Evaporation fell by nine millimetres during the final week.\n\n" +
      "Measurement conditions for the last monitoring week. ".repeat(300),
    fact: "Evaporation fell by nine millimetres during the final week.",
  },
];
const options = {
  length: "60",
  language: "en",
  languageName: "English",
  twoHosts: true,
  focus: "Explain the four experiments and their limitations.",
  usesPhonon: true,
  reviewFirst: false,
  pastedText: "",
  sources: originalEvidence,
} as const;
const outline =
  "1. Porosity and infiltration [S1] | 2. Fluorescence recovery [S2] | 3. Root survey [S3] | 4. Evaporation records [S4]";
const section = {
  outline,
  index: 0,
  previous: "Ending of the earlier passage.",
  characterBudget: 12_000,
};

it("grounds each section of a 60-minute episode in its own evidence and keeps the approved timing", () => {
  const prompts = createPodcastWritingPrompts(options);
  expect(prompts.sections).toEqual([15, 15, 15, 15]);
  expect(prompts.overlap).toBe(true);
  expect(prompts.exceedsSectionBudget).toBe(false);
  expect(prompts.opening).toContain("Aim for 60 minutes");
  for (const [index, source] of originalEvidence.entries()) {
    expect(prompts.opening).toContain(`[S${index + 1}] ${source.name}\n${source.text}`);
  }
  const continuations = prompts.sections.map((_, index) =>
    prompts.continuation({ ...section, index }),
  );
  for (const [index, prompt] of continuations.entries()) {
    expect(prompt).toContain(`Write only section ${index + 1} of 4.`);
    expect(prompt).toContain("Aim for 15 minutes");
    expect(prompt).toContain("Target 2505 spoken words");
    expect(prompt).toContain("The approved target for the whole episode is 60 minutes.");
    expect(prompt).toContain("End of the script so far:\n" + section.previous);
    expect(prompt).toContain("Stay within 12000 characters");
    for (const [sourceIndex, source] of originalEvidence.entries()) {
      if (index === sourceIndex) {
        expect(prompt).toContain(source.name);
        expect(prompt).toContain(source.fact);
      } else {
        expect(prompt.includes(source.name), source.name).toBe(false);
        expect(prompt.includes(source.fact), source.fact).toBe(false);
      }
    }
    expect(prompt.length).toBeLessThan(34_000);
  }
  expect(continuations[0]).toContain("Count the opening toward this section’s word budget.");
  expect(continuations[3]).toContain("Conclude the episode here.");
  expect(continuations.reduce((total, prompt) => total + prompt.length, 0)).toBeLessThan(
    prompts.opening.length,
  );
});

it.each([
  ["missing outline", ""],
  ["unrecognized source", outline.replace("[S1]", "[S99]")],
  ["weak passage match", outline.replace("Porosity and infiltration", "Unknown unrelated topic")],
])("keeps original evidence with a %s", (_case, plan) => {
  const prompts = createPodcastWritingPrompts(options);
  const prompt = prompts.continuation({ ...section, outline: plan });
  for (const source of originalEvidence) expect(prompt).toContain(source.text);
  expect(prompt.length).toBeLessThan(200_000);
});

it.each([true, false])(
  "keeps the shorter writing flow grounded when review-first is %s",
  (reviewFirst) => {
    const prompts = createPodcastWritingPrompts({
      ...options,
      length: "8",
      language: "he",
      languageName: "Hebrew",
      usesPhonon: false,
      reviewFirst,
      pastedText: "A handwritten observation.",
      sources: originalEvidence.slice(0, 2),
    });
    expect(prompts.sections).toEqual([]);
    expect(prompts.overlap).toBe(!reviewFirst);
    expect(prompts.opening).toContain("Write in Hebrew.");
    expect(prompts.opening).toContain("Aim for 8 minutes");
    expect(prompts.opening).toContain("add full niqqud");
    expect(prompts.opening).toContain(
      reviewFirst ? "write the complete spoken script" : "Then write only the spoken opening",
    );
    for (const prompt of [
      prompts.opening,
      ...(!reviewFirst ? [prompts.continuation(section)] : []),
    ]) {
      expect(prompt).toContain("A handwritten observation.");
      expect(prompt).toContain(originalEvidence[0]!.text);
      expect(prompt).toContain(originalEvidence[1]!.text);
      expect(prompt).not.toContain("[S1] Infiltration measurements.md");
    }
  },
);
