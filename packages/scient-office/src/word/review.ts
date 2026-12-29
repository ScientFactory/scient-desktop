import type { EditorModule } from "@docx-editor.dev/core/contracts/modules";
import { collectReviewItems, revisionItemsOf } from "@docx-editor.dev/core/store";

/** Turns on comments and tracked changes, with the engine's own reading of them. */
export const wordReview: EditorModule = {
  id: "scient-review",
  review: {
    // Our cards open it. The editor would also for an edit that is taken back at once.
    pane: { opening: "manual" },
    displayModes: ["all-markup", "proposed", "original", "simple-markup"],
    collectReviewItems,
    revisionItemsOfParagraph: (part, paragraphId) =>
      revisionItemsOf(part).filter((item) =>
        item.ranges.some(
          ({ start, end }) => start.paragraphId === paragraphId || end.paragraphId === paragraphId,
        ),
      ),
  },
};
