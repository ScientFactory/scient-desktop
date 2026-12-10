import { describe, expect, it } from "vite-plus/test";

import {
  getVisibleSettingsSectionIds,
  observeSettingsSectionVisibility,
  type SettingsSectionVisibilityEnvironment,
} from "./settingsSectionVisibility";

type VisibilityEntry = Pick<
  IntersectionObserverEntry,
  "intersectionRatio" | "isIntersecting" | "target"
>;

function createHarness(targetIds: ReadonlyArray<string>) {
  const targets = new Map(
    targetIds.map((targetId) => [targetId, { targetId } as unknown as Element]),
  );
  const intersectionCallbacks: Array<(entries: ReadonlyArray<VisibilityEntry>) => void> = [];
  const environment: SettingsSectionVisibilityEnvironment = {
    findRoot: () => ({ name: "root" }) as unknown as Element,
    findTarget: (_root, targetId) => targets.get(targetId) ?? null,
    createIntersectionObserver(callback) {
      intersectionCallbacks.push(callback);
      return { observe: () => {}, unobserve: () => {}, disconnect: () => {} };
    },
    createMutationObserver() {
      return { disconnect: () => {} };
    },
  };

  return {
    environment,
    targets,
    intersect(entries: ReadonlyArray<VisibilityEntry>) {
      intersectionCallbacks.at(-1)?.(entries);
    },
  };
}

function visibleEntry(target: Element): VisibilityEntry {
  return { target, isIntersecting: true, intersectionRatio: 1 };
}

describe("settings section visibility", () => {
  it("shows results only on the settled page they were observed on", () => {
    const generalVisibility = {
      path: "/settings/general",
      targetIds: new Set(["text-generation"]),
    };

    expect(
      getVisibleSettingsSectionIds({
        activePath: "/settings/general",
        observedPath: "/settings/general",
        // Matched by path, so any record of this page counts, not one particular object.
        visibility: { ...generalVisibility },
      }),
    ).toEqual(new Set(["text-generation"]));
    expect(
      getVisibleSettingsSectionIds({
        activePath: "/settings/appearance",
        observedPath: "/settings/general",
        visibility: generalVisibility,
      }),
    ).toEqual(new Set());
    expect(
      getVisibleSettingsSectionIds({
        activePath: "/settings/appearance",
        observedPath: "/settings/appearance",
        visibility: generalVisibility,
      }),
    ).toEqual(new Set());
    expect(
      getVisibleSettingsSectionIds({
        activePath: undefined,
        observedPath: undefined,
        visibility: generalVisibility,
      }),
    ).toEqual(new Set());
  });

  it("accumulates visible sections and emits them in sidebar order", () => {
    const harness = createHarness(["one", "two", "three"]);
    const emissions: ReadonlyArray<string>[] = [];
    observeSettingsSectionVisibility({
      container: {} as Element,
      targetIds: ["one", "two", "three"],
      onChange: (visible) => emissions.push(visible),
      environment: harness.environment,
    });

    harness.intersect([visibleEntry(harness.targets.get("two")!)]);
    harness.intersect([visibleEntry(harness.targets.get("one")!)]);

    expect(emissions).toEqual([["two"], ["one", "two"]]);
  });
});
