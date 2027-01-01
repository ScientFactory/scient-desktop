type Tasks = typeof import("./editorBackgroundTask");

const waiting = new Set<() => void>();

/**
 * Editor tasks that keep their own quiet time and paint, and whose quiet time `typingPaused`
 * ends. For `vi.mock("./editorBackgroundTask", …)`, given the original module.
 */
export function pausableTasks({ createEditorBackgroundTask }: Tasks): Tasks {
  return {
    createEditorBackgroundTask: (...times) => {
      const quiet = createEditorBackgroundTask(...times);
      const paused = createEditorBackgroundTask(0);
      let work: (() => void) | null = null;
      const cancel = () => {
        waiting.delete(pause);
        quiet.cancel();
        paused.cancel();
        work = null;
      };
      const run = () => {
        const due = work;
        cancel();
        due?.();
      };
      const pause = () => {
        waiting.delete(pause);
        quiet.cancel();
        paused.schedule(run);
      };
      return {
        schedule: (callback) => {
          paused.cancel();
          work = callback;
          waiting.add(pause);
          quiet.schedule(run);
        },
        flush: run,
        cancel,
      };
    },
  };
}

/**
 * Typing has stopped: each waiting save runs after the next paint, as it would once the quiet
 * time had passed. Keys sent before this call still coalesce as they do for a person.
 */
export function typingPaused() {
  for (const pause of waiting) pause();
}
