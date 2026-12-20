import { expect, it } from "@effect/vitest";
import { pageCall } from "./pageScripts.ts";

// Exercise the actual expression with a dialog whose clock only advances on waits.
const replace = async (
  count: number,
  occurrence: number,
  expectedCount: number,
  all = false,
  selectOnly = false,
) => {
  let now = 0;
  let current = 1;
  const clicks: string[] = [];
  class Input {
    set value(_text: string) {}
    focus() {}
    dispatchEvent() {}
  }
  const button = (textContent: string) => ({
    textContent,
    dispatchEvent(event: Event) {
      if (event.type !== "click") return;
      clicks.push(textContent);
      if (textContent === "Previous") current = current === 1 ? count : current - 1;
      if (textContent === "Next") current = (current % count) + 1;
    },
  });
  const dialog = {
    get textContent() {
      return current + " of " + count;
    },
    querySelector: (selector: string) =>
      selector.includes("Close") ? button("Close") : new Input(),
    querySelectorAll: (selector: string) =>
      selector.includes("checkbox")
        ? []
        : ["Next", "Previous", "Replace", "Replace all"].map(button),
  };
  const env = {
    document: { querySelector: () => dialog },
    getComputedStyle: () => ({}),
    HTMLInputElement: Input,
    MouseEvent: Event,
    window: {},
    Date: { now: () => now },
    setTimeout: (resolve: () => void, ms: number) => {
      now += ms;
      resolve();
    },
  };
  const expression = pageCall(
    selectOnly ? "docFind" : "docReplace",
    { text: "foo", replacement: "bar", occurrence, all, expectedCount },
    1000,
  );
  const result = await new Function(...Object.keys(env), "return " + expression)(
    ...Object.values(env),
  );
  return { result, clicks };
};

it("stops before Replace if a long search exhausts its budget", async () => {
  const { result, clicks } = await replace(500, 500, 500);
  expect(clicks).not.toContain("Replace");
  expect(result.error).toMatch(/time|deadline/i);
});
it("rejects a different editor count before changing any match", async () => {
  const { result, clicks } = await replace(3, 2, 2);
  expect(clicks).not.toContain("Replace");
  expect(result.error).toMatch(/3.*2/);
});
it("does not cycle through every match when the first is selected or replacing all", async () => {
  for (const all of [true, false]) {
    const { result, clicks } = await replace(500, 1, 500, all);
    expect(clicks).toEqual(
      all ? ["Replace all", "Close"] : ["Next", "Previous", "Replace", "Close"],
    );
    expect(result.ok.replaced).toBe(all ? 500 : 1);
  }
});

it("actively selects the only match before closing Find for an insert or comment", async () => {
  const { result, clicks } = await replace(1, 1, 1, false, true);
  expect(result.ok).toEqual({ current: 1, count: 1 });
  expect(clicks).toEqual(["Next", "Close"]);
});
