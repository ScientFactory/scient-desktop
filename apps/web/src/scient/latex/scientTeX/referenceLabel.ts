import { metadataText } from "./inline";

// The bibliography editor retains the original entry. A list label may only
// show decoded text, with the citation key identifying an unsupported title.
export function referenceLabel(title: string, key: string) {
  if (!/[\\$]/u.test(title)) return title;
  return metadataText(title) ?? key;
}
