const PERSON_CLASSES = [
  "room-person-0",
  "room-person-1",
  "room-person-2",
  "room-person-3",
  "room-person-4",
  "room-person-5",
] as const;

/**
 * Each person keeps one colour, set as the guest colour for what is inside: the owner's is fixed
 * (null), a guest's follows their participant id.
 */
export function roomPersonClass(participantId: string | null): string {
  if (participantId === null) return "room-person-owner";
  let hash = 0;
  for (const char of participantId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PERSON_CLASSES[hash % PERSON_CLASSES.length] ?? "room-person-0";
}
