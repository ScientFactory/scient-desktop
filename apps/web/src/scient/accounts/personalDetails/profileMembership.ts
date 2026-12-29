import type { DetailKind, DetailSummary } from "@t3tools/contracts/scient/accounts";

// Keep names like "R/D" intact. A role is an optional part of an information profile.
export const roleSeparator = " / ";
export function profileName(path: string) {
  const at = path.indexOf(roleSeparator);
  return at < 1 ? path : path.slice(0, at);
}
export function inProfile(cards: readonly string[], path: string | null) {
  if (path === null) return true;
  if (path === "") return !cards.length;
  return cards.some((name) => name === path || profileName(name) === path);
}
export type Browse = { by: "type"; kind?: DetailKind } | { by: "profile"; path: string | null };
export function inView(item: Pick<DetailSummary, "kind" | "cards">, view: Browse) {
  return view.by === "type"
    ? view.kind === undefined || item.kind === view.kind
    : inProfile(item.cards, view.path);
}
export const profilePaths = (items: readonly DetailSummary[]) =>
  [...new Set(items.flatMap((item) => item.cards))].sort((a, b) => a.localeCompare(b));
export function profilePath(name: string, role: string) {
  return [name.trim(), role.trim()].filter(Boolean).join(roleSeparator);
}

export function draftPath(
  draft: { name: string; role: string } | null,
  selected: readonly string[],
) {
  if (
    !draft?.name.trim() ||
    draft.name.includes(roleSeparator) ||
    draft.role.includes(roleSeparator)
  )
    return;
  const path = profilePath(draft.name, draft.role);
  if (path.length <= 100 && selected.length < 32 && !selected.includes(path)) return path;
}
