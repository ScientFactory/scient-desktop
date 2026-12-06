import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  installSpellingSampler,
  type SampleOutcome,
  type SpellingSampler,
} from "./preloadSampler.ts";

const FRENCH = "Les résultats montrent une amélioration significative.";

let send: ReturnType<typeof vi.fn<(sample: string) => Promise<SampleOutcome>>>;
let sampler: SpellingSampler;

beforeEach(() => {
  vi.useFakeTimers();
  send = vi.fn<(sample: string) => Promise<SampleOutcome>>().mockResolvedValue("unchanged");
  sampler = installSpellingSampler(send, window);
});

afterEach(() => {
  sampler.uninstall();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function focus(element: Element) {
  element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
}

/** The event that precedes the user editing a field; by default, typing one letter. */
function edit(element: Element, options: InputEventInit = {}) {
  element.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "a",
      ...options,
    }),
  );
}

/**
 * The spellcheck value before each change to a field. Passing through "false"
 * is what makes Chromium check the field again.
 */
function watchSpellcheck(element: Element): (string | null)[] {
  const previousValues: (string | null)[] = [];
  new MutationObserver((records) => {
    for (const record of records) previousValues.push(record.oldValue);
  }).observe(element, { attributeFilter: ["spellcheck"], attributeOldValue: true });
  return previousValues;
}

describe("installSpellingSampler", () => {
  it("sends a rich editor's text when it gains focus, without its code", () => {
    document.body.innerHTML = `<div contenteditable="true"><p>${FRENCH}</p><pre spellcheck="false"><code>const value = computeSomething();</code></pre><p>Fin.</p></div>`;
    focus(document.querySelector("p")!);
    expect(send).toHaveBeenCalledExactlyOnceWith(`${FRENCH} Fin.`);
  });

  it("rechecks a field whose language another field added first", async () => {
    document.body.innerHTML = `<textarea>${FRENCH}</textarea><textarea>${FRENCH} Encore.</textarea>`;
    const [pasted, other] = document.querySelectorAll("textarea");
    const pastedValues = watchSpellcheck(pasted!);
    let answer: (outcome: SampleOutcome) => void = () => {};
    send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    send.mockResolvedValueOnce("added");
    focus(pasted!);
    focus(other!);
    await vi.runAllTimersAsync();
    answer("unchanged");
    await vi.runAllTimersAsync();
    edit(pasted!);
    await vi.runAllTimersAsync();
    expect(pastedValues).toEqual([null, "false"]);
  });

  it("sends the same text again after the main process failed to use it", async () => {
    document.body.innerHTML = `<textarea>${FRENCH}</textarea>`;
    const field = document.querySelector("textarea")!;
    send.mockResolvedValueOnce("failed");
    focus(field);
    await vi.runAllTimersAsync();
    focus(field);
    await vi.runAllTimersAsync();
    focus(field);
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
