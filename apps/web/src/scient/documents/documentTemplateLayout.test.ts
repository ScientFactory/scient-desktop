import { describe, expect, it } from "vite-plus/test";

import {
  TEMPLATE_PAGE_LIMIT,
  defaultTemplateLayout,
  hideTemplate,
  moveTemplateToMore,
  moveTemplateToPage,
  reorderTemplates,
  resolveTemplateLayout,
  sameTemplateLayout,
} from "./documentTemplateLayout";

const templates = ["blank", "article", "thesis", "problem-set", "lab-report", "letter", "cv"];
const initial = defaultTemplateLayout(templates);

describe("template layout", () => {
  it("keeps a stored layout whole as templates come and go", () => {
    const stored = { page: ["cv", "gone", "cv", "blank"], more: ["letter"], hidden: ["thesis"] };
    expect(resolveTemplateLayout(stored, [...templates, "user:notes"])).toEqual({
      page: ["cv", "blank"],
      more: ["letter", "article", "problem-set", "lab-report", "user:notes"],
      hidden: ["thesis"],
    });
  });

  it("moves to the page at its end, and a full page makes room", () => {
    const one = moveTemplateToPage(initial, "cv");
    expect(one.page).toEqual(["blank", "article", "thesis", "problem-set", "cv"]);
    expect(one.page).toHaveLength(TEMPLATE_PAGE_LIMIT);
    const full = moveTemplateToPage(one, "letter");
    expect(full.page).toEqual(["blank", "article", "thesis", "problem-set", "letter"]);
    expect(full.more).toEqual(["cv", "lab-report"]);
  });

  it("moves to the top of More, hides, and reorders within a list", () => {
    const moved = moveTemplateToMore(initial, "thesis");
    expect(moved.page).toEqual(["blank", "article", "problem-set"]);
    expect(moved.more[0]).toBe("thesis");
    const hidden = hideTemplate(moved, "letter");
    expect(hidden.more).not.toContain("letter");
    expect(hidden.hidden).toEqual(["letter"]);
    expect(reorderTemplates(initial, "page", "problem-set", "blank").page).toEqual([
      "problem-set",
      "blank",
      "article",
      "thesis",
    ]);
    expect(reorderTemplates(initial, "more", "cv", "lab-report").more).toEqual([
      "cv",
      "lab-report",
      "letter",
    ]);
    expect(sameTemplateLayout(initial, defaultTemplateLayout(templates))).toBe(true);
    expect(sameTemplateLayout(initial, moved)).toBe(false);
  });
});
