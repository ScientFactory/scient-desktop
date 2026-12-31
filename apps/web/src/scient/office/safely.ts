/** Reporting how an editor is used must never disturb the editor. */
export const safely = (work: () => void) => {
  try {
    work();
  } catch {
    // The editor goes on as if nothing were measured.
  }
};
