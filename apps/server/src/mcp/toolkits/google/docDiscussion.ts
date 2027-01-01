import { diffArrays } from "diff";

import { OfficeFormatError, parseXml, readOfficeXml } from "./officeXml.ts";

export interface DocReply {
  readonly author: string;
  readonly date?: string;
  readonly text: string;
}

export interface DocComment extends DocReply {
  /** The text the comment is anchored to. */
  readonly quote: string;
  /** Where the anchor starts in `body`. */
  readonly at?: number;
  readonly resolved?: boolean;
  readonly replies: ReadonlyArray<DocReply>;
}

export interface DocSuggestion {
  readonly kind: "insert" | "delete" | "replace";
  readonly author: string;
  readonly date?: string;
  /** Inserted text, or deleted text for a deletion. */
  readonly text: string;
  /** For a replacement, the text it replaces. */
  readonly replaces?: string;
  /** The paragraph's text just before the change. */
  readonly after: string;
}

/**
 * Comments, replies and pending suggestions from a DOCX export. Google's Markdown and text exports
 * drop comments and merge a suggestion's text into the body; the DOCX export keeps them as Word
 * comments and tracked changes.
 */
export async function readDocDiscussion(bytes: Uint8Array) {
  const parts = await readOfficeXml(bytes);
  const document = parts.get("word/document.xml");
  if (!document) throw new OfficeFormatError({ message: "Not a valid document export." });

  const raw = new Map<string, { author: string; date?: string; text: string; paraIds: string[] }>();
  const comments = parts.get("word/comments.xml");
  if (comments) {
    let current: {
      id: string;
      author: string;
      date?: string;
      text: string;
      paraIds: string[];
    } | null = null;
    let inText = false;
    let paragraphs = 0;
    parseXml(comments, {
      open(tag, { attributes }) {
        if (tag === "comment") {
          const date = attributes["w:date"];
          current = {
            id: String(attributes["w:id"]),
            author: String(attributes["w:author"] ?? ""),
            ...(date === undefined ? {} : { date: String(date) }),
            text: "",
            paraIds: [],
          };
          paragraphs = 0;
        } else if (current && tag === "p") {
          if (paragraphs++ > 0) current.text += "\n";
          const paraId = attributes["w14:paraId"];
          if (paraId !== undefined) current.paraIds.push(String(paraId));
        } else if (current && tag === "t") inText = true;
      },
      close(tag) {
        if (tag === "t") inText = false;
        else if (tag === "comment" && current) {
          const { id, ...rest } = current;
          raw.set(id, rest);
          current = null;
        }
      },
      text(text) {
        if (current && inText) current.text += text;
      },
    });
  }

  // Replies name their parent's paragraph; resolution is kept on the thread's first comment.
  const parentOf = new Map<string, string>();
  const done = new Set<string>();
  const extended = parts.get("word/commentsExtended.xml");
  if (extended)
    parseXml(extended, {
      open(tag, { attributes }) {
        if (tag !== "commentEx") return;
        const paraId = String(attributes["w15:paraId"]);
        if (attributes["w15:paraIdParent"] !== undefined)
          parentOf.set(paraId, String(attributes["w15:paraIdParent"]));
        if (attributes["w15:done"] === "1") done.add(paraId);
      },
    });

  const quotes = new Map<string, string>();
  const anchors = new Map<string, number>();
  let body = "";
  const open = new Set<string>();
  const suggestions: Array<DocSuggestion & { paragraph: number }> = [];
  let change: { kind: "insert" | "delete"; author: string; date?: string; text: string } | null =
    null;
  let paragraph = "";
  let paragraphIndex = 0;
  let textTag: "t" | "delText" | null = null;
  parseXml(document, {
    open(tag, { attributes }) {
      if (tag === "p") paragraph = "";
      else if (tag === "commentRangeStart") {
        const id = String(attributes["w:id"]);
        open.add(id);
        quotes.set(id, "");
        anchors.set(id, body.length);
      } else if (tag === "commentRangeEnd") open.delete(String(attributes["w:id"]));
      else if ((tag === "ins" || tag === "del") && attributes["w:author"] !== undefined) {
        const date = attributes["w:date"];
        change = {
          kind: tag === "ins" ? "insert" : "delete",
          author: String(attributes["w:author"]),
          ...(date === undefined ? {} : { date: String(date) }),
          text: "",
        };
      } else if (tag === "t" || tag === "delText") textTag = tag;
    },
    text(text) {
      if (textTag === null) return;
      if (change) change.text += text;
      // Quote the accepted document. A pending deletion still belongs to the original
      // text, while its suggested replacement does not. Anchor offsets use the same view.
      if (change?.kind === "insert" || (textTag === "delText" && !change)) return;
      body += text;
      if (!change) paragraph += text;
      for (const id of open) quotes.set(id, quotes.get(id)! + text);
    },
    close(tag) {
      if (tag === "t" || tag === "delText") {
        textTag = null;
        return;
      }
      if ((tag === "ins" || tag === "del") && change) {
        const finished = change;
        change = null;
        // The context is the paragraph's original text before the change.
        if (finished.text !== "")
          suggestions.push({ ...finished, after: paragraph.slice(-60), paragraph: paragraphIndex });
        return;
      }
      if (tag === "p") {
        paragraphIndex++;
        body += "\n";
      }
    },
  });
  // A deletion followed by an insertion from the same person at the same moment is one replacement.
  const merged: DocSuggestion[] = [];
  for (let index = 0; index < suggestions.length; index++) {
    const { paragraph: at, ...current } = suggestions[index]!;
    const following = suggestions[index + 1];
    if (
      following &&
      following.paragraph === at &&
      current.kind !== following.kind &&
      following.author === current.author &&
      following.date === current.date
    ) {
      const { paragraph: _paragraph, ...next } = following;
      const deleted = current.kind === "delete" ? current : next;
      const inserted = current.kind === "insert" ? current : next;
      merged.push({ ...inserted, kind: "replace", replaces: deleted.text, after: current.after });
      index++;
    } else merged.push(current);
  }

  const threads: DocComment[] = [];
  const byPara = new Map<string, { replies: DocReply[] }>();
  const ordered = [...raw].toSorted(([left], [right]) => Number(left) - Number(right));
  for (const [id, comment] of ordered) {
    const lastPara = comment.paraIds.at(-1);
    const parent = lastPara === undefined ? undefined : parentOf.get(lastPara);
    const reply = {
      author: comment.author,
      ...(comment.date ? { date: comment.date } : {}),
      text: comment.text,
    };
    const thread = parent === undefined ? undefined : byPara.get(parent);
    if (thread) {
      thread.replies.push(reply);
      continue;
    }
    const created: DocComment & { replies: DocReply[] } = {
      ...reply,
      quote: quotes.get(id) ?? "",
      ...(anchors.has(id) ? { at: anchors.get(id)! } : {}),
      ...(lastPara !== undefined && done.has(lastPara) ? { resolved: true } : {}),
      replies: [],
    };
    threads.push(created);
    for (const paraId of comment.paraIds) byPara.set(paraId, created);
  }
  return { comments: threads, suggestions: merged, body };
}

/** Paragraph text from a Markdown export, without Markdown marks, one entry per non-blank line. */
export function markdownLines(markdown: string): string[] {
  return markdown
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s+|[*+-]\s+|\d+[.)]\s+|>\s?)/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        // Emphasis marks first, then escapes, so an escaped `\*` stays a literal star.
        .replaceAll(/(?<!\\)(?:\*\*|__|~~|`)|(?<![\w*\\])[*_](?=\S)|(?<=[^\s\\])[*_](?![\w*])/g, "")
        .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
        .replace(/^\|(.*)\|$/, "$1")
        .replace(/\s+$/, ""),
    )
    .filter((line) => line.trim() !== "" && !/^[\s|:-]+$/.test(line));
}

/**
 * The shortest tail of the paragraph holding `anchor` that occurs once in the document, so
 * finding it selects the paragraph's end. Returns the paragraph too.
 */
export function anchorTail(lines: ReadonlyArray<string>, anchor: string, occurrence = 1) {
  const wanted = anchor.trim();
  const holding = lines.filter((line) => line.includes(wanted));
  const paragraph = holding[occurrence - 1];
  if (paragraph === undefined) return undefined;
  const text = lines.join("\n");
  const count = (needle: string) => text.split(needle).length - 1;
  for (let length = Math.min(24, paragraph.length); length <= paragraph.length; length += 8) {
    const tail = paragraph.slice(-length).trimStart();
    if (count(tail) === 1) return { paragraph, tail };
  }
  return { paragraph, tail: paragraph.trim(), ambiguous: count(paragraph.trim()) > 1 };
}

/** Non-overlapping occurrences of `needle` in `text`. */
export const occurrences = (text: string, needle: string) =>
  needle === "" ? 0 : text.split(needle).length - 1;

const markerLabel = (index: number) => {
  let label = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(97 + ((n - 1) % 26)) + label;
  return label;
};

/**
 * Body paragraphs of a plain-text export. The export ends with the comments: lines starting with
 * `[a]`, `[b]`, … in order, each marker also placed after its anchor in the body. Only that
 * trailing block and those markers are left out, so bracketed text such as `[x]` stays.
 */
export function textExportLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  let cut = lines.length;
  let markers = 0;
  for (let start = lines.length - 1; start >= 0; start--) {
    if (!lines[start]!.startsWith("[a]")) continue;
    const body = lines.slice(0, start).join("\n");
    let count = 0;
    let valid = true;
    for (const line of lines.slice(start)) {
      const marker = /^\[([a-z]{1,3})\]/.exec(line);
      if (!marker) continue;
      if (marker[1] !== markerLabel(count) || !body.includes(`[${marker[1]}]`)) {
        valid = false;
        break;
      }
      count++;
    }
    if (valid) {
      cut = start;
      markers = count;
      break;
    }
  }
  const known = Array.from({ length: markers }, (_, index) => `[${markerLabel(index)}]`);
  return lines
    .slice(0, cut)
    .map((line) => known.reduce((rest, marker) => rest.replaceAll(marker, ""), line).trimEnd());
}

/** The text of `text` with match `occurrence` (1-based) of `find`, or every match, replaced. */
export function replaceOccurrence(
  text: string,
  find: string,
  replacement: string,
  occurrence: number | "all",
): string {
  if (occurrence === "all") return text.split(find).join(replacement);
  const parts = text.split(find);
  if (occurrence > parts.length - 1) return text;
  return parts.slice(0, occurrence).join(find) + replacement + parts.slice(occurrence).join(find);
}

/** Paragraph text as the editor shows it, without list bullets or table tabs, one cell per entry. */
export const contentLines = (lines: ReadonlyArray<string>) =>
  lines
    .flatMap((line) => line.split(/\t| \| /))
    .map((line) => line.trim().replace(/^(?:[*•◦▪-]|\d+[.)]|[a-z][.)])\s+/, ""))
    .filter((line) => line !== "");

/**
 * Checks an insertion between two plain-text exports: every earlier paragraph is still there in
 * order, the new paragraphs sit in one place right after the paragraph ending in `anchorTail`,
 * and they hold exactly the inserted lines, in order, once. `trailingBlank` flags an empty
 * paragraph left after the new content, which a forward delete removes.
 */
export function checkInsertion(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  anchorTail: string,
  insertedLines: ReadonlyArray<string>,
) {
  // Identical blank lines just before exported comments can split one insertion
  // into two diff runs. First check the entire unchanged prefix and suffix at the
  // known anchor. Falling back to a diff gives useful diagnostics on failure.
  const at = before.findIndex((line) => line.includes(anchorTail.trim())) + 1;
  const size = after.length - before.length;
  const exact =
    at > 0 && size > 0 && before.every((line, i) => after[i < at ? i : i + size] === line);
  const parts = exact
    ? [
        { value: before.slice(0, at), count: at, added: false, removed: false },
        { value: after.slice(at, at + size), count: size, added: true, removed: false },
      ]
    : diffArrays([...before], [...after]);
  const removed = parts.filter((part) => part.removed).flatMap((part) => part.value);
  const addedRuns = parts.filter((part) => part.added);
  const added = addedRuns.flatMap((part) => part.value);
  const problems: string[] = [];
  if (removed.length > 0)
    problems.push(
      `Paragraphs changed or removed elsewhere: ${removed
        .slice(0, 5)
        .map((line) => JSON.stringify(line))
        .join(", ")}${removed.length > 5 ? ` and ${removed.length - 5} more` : ""}.`,
    );
  if (addedRuns.length > 1) problems.push(`Text was added in ${addedRuns.length} places.`);
  let index = 0;
  for (const part of parts) {
    if (part.added) {
      const previous = after[index - 1];
      if (previous === undefined || !previous.includes(anchorTail.trim()))
        problems.push(
          `The new text follows ${JSON.stringify(previous ?? "the start")} rather than the anchor paragraph.`,
        );
      break;
    }
    if (!part.removed) index += part.count ?? part.value.length;
  }
  const got = contentLines(added);
  const wanted = contentLines(insertedLines);
  if (got.join("\u0000") !== wanted.join("\u0000"))
    problems.push(
      `The new paragraphs read ${JSON.stringify(got.slice(0, 12))}, not the inserted ${JSON.stringify(wanted.slice(0, 12))}.`,
    );
  const blank = added.length > 1 && added.at(-1)!.trim() === "";
  // An export alone cannot distinguish padding from empty paragraphs here.
  const ambiguous = blank && (before[at]?.trim() === "" || added.at(-2)?.trim() === "");
  return {
    added: added.filter((line) => line.trim() !== ""),
    problems,
    trailingBlank: exact && blank && !ambiguous,
    ...(ambiguous ? { ambiguousBlankLines: true } : {}),
  };
}

/** Visible text lines of an HTML fragment, for checking an insertion. Not a sanitizer. */
export function htmlTextLines(html: string): string[] {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(p|h[1-6]|li|tr|div|blockquote|pre)>|<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .split("\n")
    .flatMap((line) => line.split("\t"))
    .map((line) => line.trim())
    .filter((line) => line !== "");
}
