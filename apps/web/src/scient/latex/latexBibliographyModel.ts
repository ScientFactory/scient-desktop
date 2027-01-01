import { latexWithoutComments } from "./latexSourceSyntax";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { latexOwnedSourcePatch, type LatexSourceEdit } from "./latexSourceEditPlan";
import {
  bibtexEntries,
  groupEnd,
  type BibliographyEntry,
} from "@scientfactory/scient-sources/bibtex";
import { msg } from "gt-react";

export {
  bibtexEntries,
  type BibliographyEntry,
  type BibliographyField,
} from "@scientfactory/scient-sources/bibtex";

export interface BibliographyContainer {
  from: number;
  to: number;
  insertAt: number;
}

/** Keep TeX offsets, labels and formatted entry bodies instead of reconstructing a list. */
/** `error` is a `msg()` string: resolve it with `useMessages()` (or `m` in events) where it is shown. */
export function manualBibliography(source: string) {
  const entries: BibliographyEntry[] = [];
  const containers: BibliographyContainer[] = [];
  if (!source.includes("thebibliography")) return { entries, containers, error: null };
  const clean = latexWithoutComments(source);
  const pattern = /\\begin\s*\{thebibliography\}\s*\{/gu;
  let opening: RegExpExecArray | null;
  while ((opening = pattern.exec(clean))) {
    const widthEnd = groupEnd(clean, pattern.lastIndex - 1);
    const ending = /\\end\s*\{thebibliography\}/gu;
    ending.lastIndex = widthEnd + 1;
    const close = widthEnd >= 0 ? ending.exec(clean) : null;
    if (!close)
      return {
        entries,
        containers,
        error: msg("A manual bibliography is not closed. Repair it in Source first."),
      };
    const itemPattern = /\\bibitem\b\s*/gu;
    itemPattern.lastIndex = widthEnd + 1;
    const items: { from: number; commandEnd: number; key: string; label: string }[] = [];
    let item: RegExpExecArray | null;
    while ((item = itemPattern.exec(clean)) && item.index < close.index) {
      let cursor = itemPattern.lastIndex,
        label = "";
      if (clean[cursor] === "[") {
        // Braced text inside a label can contain literal closing brackets.
        let depth = 0,
          labelEnd = -1;
        for (let at = cursor + 1; at < close.index; at++) {
          if (clean[at] === "\\") at++;
          else if (clean[at] === "{") depth++;
          else if (clean[at] === "}") depth--;
          else if (clean[at] === "]" && depth === 0) {
            labelEnd = at;
            break;
          }
        }
        if (labelEnd < 0)
          return { entries, containers, error: msg("An entry label is not closed.") };
        label = source.slice(cursor + 1, labelEnd);
        cursor = labelEnd + 1;
      }
      cursor += /^\s*/u.exec(clean.slice(cursor))![0].length;
      const end = clean[cursor] === "{" ? groupEnd(clean, cursor) : -1;
      if (end < 0 || end >= close.index)
        return { entries, containers, error: msg("An entry has no valid citation key.") };
      const key = source.slice(cursor + 1, end);
      if (!validBibliographyKey(key))
        return { entries, containers, error: msg("An entry has an unsupported citation key.") };
      items.push({ from: item.index, commandEnd: end + 1, key, label });
      itemPattern.lastIndex = end + 1;
    }
    items.forEach((item, index) => {
      const to = items[index + 1]?.from ?? close.index;
      const content = source.slice(item.commandEnd, to);
      const bodyFrom = item.commandEnd + /^\s*/u.exec(content)![0].length;
      const bodyTo = Math.max(bodyFrom, to - /\s*$/u.exec(content)![0].length);
      entries.push({
        key: item.key,
        kind: "bibitem",
        type: "bibitem",
        from: item.from,
        to,
        bodyFrom,
        bodyTo,
        body: source.slice(bodyFrom, bodyTo),
        label: item.label,
        fields: [],
        raw: source.slice(item.from, to),
      });
    });
    containers.push({
      from: opening.index,
      to: close.index + close[0].length,
      insertAt: close.index,
    });
    pattern.lastIndex = close.index + close[0].length;
  }
  return { entries, containers, error: null };
}

export function validBibliographyKey(key: string) {
  return !!key && !/[\s{},\\%#[\]]/u.test(key);
}

/** Ignore line endings and the trailing separator after a manual entry. */
export function normalizedBibliographyEntryText(raw: string) {
  return raw.replace(/\r\n/gu, "\n").trimEnd();
}

type BibliographyPublicationEntry = { key: string; raw: string | null };

function changedBibliographyKeys(
  before: BibliographyPublicationEntry[],
  after: BibliographyPublicationEntry[],
) {
  const keys = new Set([...before, ...after].map((entry) => entry.key));
  return [...keys].filter((key) => {
    const texts = (entries: BibliographyPublicationEntry[]) =>
      entries
        .filter((entry) => entry.key === key)
        .map((entry) => (entry.raw === null ? null : normalizedBibliographyEntryText(entry.raw)));
    const original = texts(before),
      replacement = texts(after);
    return (
      original.length !== replacement.length ||
      original.some((raw, index) => raw !== replacement[index])
    );
  });
}

/** Inspect every published record, including malformed records that could duplicate the submitted key. */
function publishedBibtexEntries(source: string) {
  const entries: BibliographyPublicationEntry[] = [];
  for (let at = 0; at < source.length;) {
    if (source[at] === "%") {
      const end = source.indexOf("\n", at);
      if (end < 0) break;
      at = end + 1;
      continue;
    }
    const command = source[at] === "@" ? /^@([A-Za-z]+)\s*([({])/u.exec(source.slice(at)) : null;
    if (!command) {
      at++;
      continue;
    }
    const opening = at + command[0].length - 1;
    const end = groupEnd(source, opening, command[2]!, command[2] === "{" ? "}" : ")");
    if (!/^(comment|string|preamble)$/iu.test(command[1]!)) {
      const key = /^\s*([^,\s{}]+)(?:\s*,|\s*$)/u.exec(
        source.slice(opening + 1, end < 0 ? undefined : end),
      );
      if (key) {
        const raw = end < 0 ? null : source.slice(at, end + 1);
        const parsed = raw === null ? null : bibtexEntries(raw);
        entries.push({ key: key[1]!, raw: parsed?.error === null ? raw : null });
      }
    }
    // An unclosed unrelated record must not hide later entry headers.
    at = end < 0 ? opening + 1 : end + 1;
  }
  return entries;
}

/** Parse manual entries separately so one malformed item cannot hide a later key. */
function publishedManualEntries(source: string) {
  const clean = latexWithoutComments(source);
  const entries: BibliographyPublicationEntry[] = [];
  const containers = /\\begin\s*\{thebibliography\}\s*\{/gu;
  while (containers.exec(clean)) {
    const widthEnd = groupEnd(clean, containers.lastIndex - 1);
    if (widthEnd < 0) continue;
    const ending = /\\end\s*\{thebibliography\}/gu;
    ending.lastIndex = widthEnd + 1;
    const close = ending.exec(clean);
    const end = close?.index ?? source.length;
    const items = /\\bibitem\b/gu;
    items.lastIndex = widthEnd + 1;
    const offsets: number[] = [];
    let item: RegExpExecArray | null;
    while ((item = items.exec(clean)) && item.index < end) offsets.push(item.index);
    offsets.forEach((from, index) => {
      const raw = source.slice(from, offsets[index + 1] ?? end);
      const parsed = manualBibliography(
        `\\begin{thebibliography}{99}\n${raw}\n\\end{thebibliography}`,
      );
      const entry = parsed.error === null ? parsed.entries[0] : undefined;
      if (entry) entries.push({ key: entry.key, raw });
      else {
        const key = /^\\bibitem\s*(?:\[[\s\S]*?\]\s*)?\{([^{}]+)\}/u.exec(
          latexWithoutComments(raw),
        );
        if (key) entries.push({ key: key[1]!, raw: null });
      }
    });
    containers.lastIndex = close ? ending.lastIndex : source.length;
  }
  return entries;
}

/** A clean save lane only confirms this submission if its entry is in the published source. */
export function bibliographyChangePublished(
  expected: string,
  next: string,
  published: string,
  kind: BibliographyEntry["kind"],
) {
  const parse = kind === "bibtex" ? publishedBibtexEntries : publishedManualEntries;
  const before = parse(expected),
    after = parse(next);
  const saved = parse(published);
  const confirms = (key: string) => {
    const original = before.filter((entry) => entry.key === key);
    const replacement = after.filter((entry) => entry.key === key);
    const existing = saved.filter((entry) => entry.key === key);
    if (
      original.length > 1 ||
      replacement.length > 1 ||
      original[0]?.raw === null ||
      replacement[0]?.raw === null
    )
      return false;
    if (replacement.length === 0) return existing.length === 0;
    return (
      existing.length === 1 &&
      existing[0]!.raw !== null &&
      normalizedBibliographyEntryText(existing[0]!.raw) ===
        normalizedBibliographyEntryText(replacement[0]!.raw!)
    );
  };
  const changed = changedBibliographyKeys(before, after);
  if (changed.length === 0) return after.every((entry) => confirms(entry.key));
  if (changed.length !== 1) return false;
  return confirms(changed[0]!);
}

function replaceRanges(source: string, changes: { from: number; to: number; value: string }[]) {
  let next = source;
  for (const change of changes.sort((a, b) => b.from - a.from))
    next = next.slice(0, change.from) + change.value + next.slice(change.to);
  return next;
}

/** Only changed fields are replaced; unknown fields and BibTeX expressions retain their slices. */
function editedBibliographyEntrySource(
  entry: BibliographyEntry,
  draft: { type: string; fields: Record<string, string>; body: string; label: string },
) {
  if (entry.kind === "bibitem") {
    if (draft.body === entry.body && draft.label === entry.label) return entry.raw;
    if (draft.label === entry.label)
      return replaceRanges(entry.raw, [
        { from: entry.bodyFrom - entry.from, to: entry.bodyTo - entry.from, value: draft.body },
      ]);
    const eol = entry.raw.includes("\r\n") ? "\r\n" : "\n";
    return `\\bibitem${draft.label ? `[${draft.label}]` : ""}{${entry.key}} ${draft.body}${eol}`;
  }
  const changes: { from: number; to: number; value: string }[] = [];
  const additions: string[] = [];
  for (const [name, value] of Object.entries(draft.fields)) {
    const field = entry.fields.find((field) => field.name === name);
    if (field?.text === null || field?.text === value || (!field && !value)) continue;
    if (entry.fields.filter((field) => field.name === name).length > 1) return null;
    if (value && groupEnd(`{${value}}`, 0) !== value.length + 1) return null;
    if (field)
      changes.push(
        value
          ? {
              from: field.valueFrom - entry.from,
              to: field.valueTo - entry.from,
              value: `{${value}}`,
            }
          : { from: field.from - entry.from, to: field.to - entry.from, value: "" },
      );
    else additions.push(`  ${name} = {${value}},`);
  }
  if (draft.type !== entry.type) {
    if (!/^[A-Za-z]+$/u.test(draft.type)) return null;
    changes.push({ from: 1, to: 1 + entry.type.length, value: draft.type });
  }
  let next = replaceRanges(entry.raw, changes);
  if (additions.length) {
    const eol = entry.raw.includes("\r\n") ? "\r\n" : "\n";
    const end = next.length - 1;
    const before = next.slice(0, end).trimEnd();
    next = before + (before.endsWith(",") ? "" : ",") + eol + additions.join(eol) + eol + next[end];
  }
  return next;
}

export function bibliographyEntrySource(
  entry: BibliographyEntry,
  draft: {
    type: string;
    fields: Record<string, string>;
    body: string;
    label: string;
    isNew?: boolean;
    key?: string;
  },
) {
  const raw = editedBibliographyEntrySource(entry, draft);
  const key = draft.isNew ? draft.key : entry.key;
  if (!raw || key === entry.key) return raw;
  if (!key || !validBibliographyKey(key)) return null;
  return entry.kind === "bibtex"
    ? raw.replace(/^(@[A-Za-z]+\s*[({]\s*)[^,\s]+/u, (_match, prefix: string) => prefix + key)
    : raw.replace(
        /(\\bibitem\s*(?:\[[^\]]*\]\s*)?\{)[^{}]+\}/u,
        (_match, prefix: string) => prefix + key + "}",
      );
}

export function bibliographyEntryTitle(entry: BibliographyEntry) {
  return entry.kind === "bibtex"
    ? (entry.fields.find((field) => field.name === "title")?.text ?? entry.key)
    : entry.body
        .replace(/\\(?:emph|textit|textbf)\s*\{/gu, "")
        .replace(/[{}]/gu, "")
        .replace(/\s+/gu, " ")
        .slice(0, 180) || entry.key;
}

export function replaceBibliographyEntry(source: string, entry: BibliographyEntry, raw: string) {
  if (source.slice(entry.from, entry.to) !== entry.raw) return null;
  const parsed =
    entry.kind === "bibtex"
      ? bibtexEntries(raw)
      : manualBibliography(`\\begin{thebibliography}{99}\n${raw}\n\\end{thebibliography}`);
  if (parsed.error || parsed.entries.length !== 1 || parsed.entries[0]?.key !== entry.key)
    return null;
  if (entry.kind === "bibtex" && parsed.entries[0]!.raw.trim() !== raw.trim()) return null;
  return source.slice(0, entry.from) + raw + source.slice(entry.to);
}

export function addBibliographyEntry(
  source: string,
  kind: "bibitem" | "bibtex",
  key: string,
  raw: string,
  insertAt?: number,
) {
  if (!validBibliographyKey(key)) return null;
  const parsed =
    kind === "bibtex"
      ? bibtexEntries(raw)
      : manualBibliography(`\\begin{thebibliography}{99}\n${raw}\n\\end{thebibliography}`);
  if (parsed.error || parsed.entries.length !== 1 || parsed.entries[0]?.key !== key) return null;
  if (kind === "bibtex") {
    if (parsed.entries[0]!.raw.trim() !== raw.trim()) return null;
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    return (
      source +
      (source.endsWith("\n") || !source ? "" : eol) +
      eol +
      raw.trimEnd().replace(/\r?\n/gu, eol) +
      eol
    );
  }
  if (insertAt === undefined) return null;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  return (
    source.slice(0, insertAt) + raw.trimEnd().replace(/\r?\n/gu, eol) + eol + source.slice(insertAt)
  );
}

/** Rebase one entry edit over unrelated writing; concurrent edits to that entry are rejected. */
function mergeBibliographyChange(
  expected: string,
  next: string,
  current: string,
  kind: "bibitem" | "bibtex",
) {
  const parse = (source: string) =>
    kind === "bibtex" ? bibtexEntries(source) : manualBibliography(source);
  const before = parse(expected),
    after = parse(next),
    live = parse(current);
  if (before.error || after.error || live.error) return null;
  const changed = changedBibliographyKeys(before.entries, after.entries);
  if (changed.length === 0) return current === expected || current === next ? next : null;
  if (changed.length !== 1) return null;
  const key = changed[0]!;
  if (
    [before, after, live].some(
      (parsed) => parsed.entries.filter((entry) => entry.key === key).length > 1,
    )
  )
    return null;
  if (current === expected) return next;
  if (current === next) return current;
  const original = before.entries.find((entry) => entry.key === key);
  const replacement = after.entries.find((entry) => entry.key === key);
  const existing = live.entries.find((entry) => entry.key === key);
  if (existing && replacement && existing.raw === replacement.raw) return current;
  if (original) {
    if (!existing || existing.raw !== original.raw) return null;
    return replacement
      ? replaceBibliographyEntry(current, existing, replacement.raw)
      : current.slice(0, existing.from) + current.slice(existing.to);
  }
  if (!replacement || existing) return null;
  if (kind === "bibtex") return addBibliographyEntry(current, kind, key, replacement.raw);
  const afterContainers = manualBibliography(next).containers;
  const originalContainers = manualBibliography(expected).containers;
  const containers = manualBibliography(current).containers;
  if (
    containers.length !== originalContainers.length ||
    afterContainers.length !== containers.length
  )
    return null;
  const index = afterContainers.findIndex(
    (container) => replacement.from > container.from && replacement.to <= container.insertAt,
  );
  if (index < 0) return null;
  return addBibliographyEntry(current, kind, key, replacement.raw, containers[index]?.insertAt);
}

/** Rebase and retain the single entry/container boundary that owns this operation. */
export function mergeBibliographySourceEdit(
  expected: string,
  next: string,
  current: string,
  kind: "bibitem" | "bibtex",
): { source: string; edit: LatexSourceEdit } | null {
  const merged = mergeBibliographyChange(expected, next, current, kind);
  if (merged === null) return null;
  if (merged === current) return { source: current, edit: { source: current, patches: [] } };
  const before = kind === "bibtex" ? bibtexEntries(current) : manualBibliography(current);
  const after = kind === "bibtex" ? bibtexEntries(merged) : manualBibliography(merged);
  if (before.error || after.error) return null;
  const keys = changedBibliographyKeys(before.entries, after.entries);
  if (keys.length !== 1) return null;
  const original = before.entries.find((entry) => entry.key === keys[0]);
  const replacement = after.entries.find((entry) => entry.key === keys[0]);
  let from: number, to: number, value: string;
  if (original) {
    from = original.from;
    to = original.to;
    value = replacement?.raw ?? "";
  } else {
    if (!replacement) return null;
    from =
      kind === "bibtex"
        ? current.length
        : (manualBibliography(current).containers[
            manualBibliography(merged).containers.findIndex(
              (container) =>
                replacement.from > container.from && replacement.to <= container.insertAt,
            )
          ]?.insertAt ?? -1);
    if (from < 0) return null;
    to = from;
    // Only the authoring insertion boundary owns added separators.
    value = merged.slice(from, from + merged.length - current.length);
  }
  const patch = latexOwnedSourcePatch(current, from, to, value, "before");
  const edit: LatexSourceEdit = {
    source: current,
    patches: patch ? [patch] : [],
  };
  if (applyDocumentSourcePatches(current, edit.patches) !== merged) return null;
  return { source: merged, edit };
}
