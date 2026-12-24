import { ThreadSectionId } from "@t3tools/contracts/baseSchemas";
import type { ThreadSection } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vitest";

import { sectionPickerList } from "./picker";

const sections: ThreadSection[] = [
  "Voice",
  "Compute",
  "Résumé",
  "Overleaf",
  "Design",
  "Mobile",
].map((name, order) => ({ id: ThreadSectionId.make(name.toLowerCase()), name, order }));

describe("sectionPickerList", () => {
  it("offers no new section when one, in any project, already has the name", () => {
    const inScope = new Set(["voice"]);
    const createName = (query: string) =>
      sectionPickerList({ sections, inScope, lastActivity: new Map(), query }).createName;
    expect(createName("resume")).toBeNull();
    expect(createName("general")).toBeNull();
    expect(createName("research notes")).toBe("Research notes");
  });
});
