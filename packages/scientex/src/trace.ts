export const development =
  (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV === true;

export function traceLive(kind: string, detail: (number | string | boolean)[]) {
  if (!development) return;
  const { performance } = globalThis as typeof globalThis & {
    performance?: {
      getEntriesByName(name: string): unknown[];
      clearMarks(name: string): void;
      mark(name: string, options: { detail: unknown }): void;
    };
  };
  if (!performance) return;
  const name = "live:" + kind;
  if (performance.getEntriesByName(name).length >= 64) performance.clearMarks(name);
  performance.mark(name, { detail });
}
