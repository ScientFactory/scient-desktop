// Repeated identical source fragments have no ID. Count only equal siblings so
// inserting an unrelated row, point or reply keeps the existing keys stable.
export function withOccurrenceKeys<T>(values: readonly T[], identify: (value: T) => string) {
  const counts = new Map<string, number>();
  return values.map((value) => {
    const base = identify(value);
    const occurrence = counts.get(base) ?? 0;
    counts.set(base, occurrence + 1);
    return { value, key: base + ":" + occurrence };
  });
}
