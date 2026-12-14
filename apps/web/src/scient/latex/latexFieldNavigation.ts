/** Each field owns its Enter semantics. Arrow keys move only at an empty selection on the edge. */
export const latexFieldNavigation = {
  inline: {
    Tab: "next",
    "Shift+Tab": "previous",
    Enter: "next",
    ArrowLeft: "start",
    ArrowRight: "end",
  },
  description: { Enter: "split" },
  title: { Tab: "next", "Shift+Tab": "previous", Enter: "exit" },
} as const;

export function fieldNavigation<T extends keyof typeof latexFieldNavigation>(
  field: T,
  event: Pick<KeyboardEvent, "key" | "shiftKey">,
) {
  const keys = latexFieldNavigation[field];
  const key = event.shiftKey && event.key === "Tab" ? "Shift+Tab" : event.key;
  return Object.hasOwn(keys, key) ? keys[key as keyof typeof keys] : undefined;
}
