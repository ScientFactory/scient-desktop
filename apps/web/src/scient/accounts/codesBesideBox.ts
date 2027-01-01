import { create } from "zustand";

/**
 * The sign-ins whose code buttons are beside the page's own code box right now, by hand-off id.
 * The browser toolbar, the card holding the page and the app's own pop-up don't repeat them.
 */
export const useCodesAtPage = create<{
  readonly handoffs: ReadonlySet<string>;
  readonly set: (handoffId: string, atPage: boolean) => void;
}>()((set) => ({
  handoffs: new Set(),
  set: (handoffId, atPage) =>
    set(({ handoffs }) => {
      if (handoffs.has(handoffId) === atPage) return { handoffs };
      const next = new Set(handoffs);
      if (atPage) next.add(handoffId);
      else next.delete(handoffId);
      return { handoffs: next };
    }),
}));
