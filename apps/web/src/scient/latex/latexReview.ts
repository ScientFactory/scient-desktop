// Review records are local to the environment, project and Visual root.
// Physical offsets use the unmodified file's UTF-16 coordinates, never rendered text.
export type ReviewFile = {
  path: string;
  source: string;
  revision: string;
  saved?: { revision: string; source: string };
};
export type Anchor = ReviewFile & { from: number; to: number };
export type ReviewItem = {
  id: string;
  anchor: Anchor;
  author: string;
  note: string;
  replies: { author: string; text: string }[];
  replacement: string | null;
  status: "open" | "resolved" | "rejected" | "applying" | "accepted";
};

export function plainReviewText(value: string) {
  return value.length <= 512 && !/[^\p{L}\p{M}\p{N} ,.:;?!'"’()־–—-]/u.test(value);
}

export function excerpt(anchor: Anchor) {
  return anchor.source.slice(anchor.from, anchor.to);
}

export function windowAt(anchor: Anchor) {
  const { source, from, to } = anchor;
  return {
    from: Math.max(0, from - 24),
    to: Math.min(source.length, to + 24),
  };
}

// An exact version has an exact offset. Otherwise require a unique unchanged
// context on both sides, in both versions, outside the changed interval.
// Never search for the quoted text alone. Insertions have two boundaries too.
export function locate(anchor: Anchor, live: ReviewFile): Anchor | null {
  const { source, from, to } = anchor;
  if (
    live.path !== anchor.path ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    from > to ||
    to > source.length ||
    !plainReviewText(excerpt(anchor))
  )
    return null;
  if (source === live.source) return { ...live, from, to };
  const window = windowAt(anchor);
  const token = source.slice(window.from, window.to);
  if (!token || source.indexOf(token) !== window.from || source.lastIndexOf(token) !== window.from)
    return null;
  const index = live.source.indexOf(token);
  if (index < 0 || live.source.lastIndexOf(token) !== index) return null;
  // Restrict automatic rebasing to an unchanged prefix or suffix. In
  // particular a pasted copy elsewhere is not evidence of a move.
  const delta = index - window.from;
  const before = delta === 0 && source.slice(0, window.to) === live.source.slice(0, window.to);
  const after = source.slice(window.from) === live.source.slice(index);
  if (!before && !after) return null;
  return { ...live, from: from + delta, to: to + delta };
}

export type Change = { anchor: Anchor; replacement: string };

export function reviewPlan(items: ReviewItem[], file: ReviewFile): Change[] | null {
  const plan: Change[] = [];
  for (const { status, anchor, replacement } of items) {
    const bound = locate(anchor, file);
    if (
      !bound ||
      status !== "open" ||
      replacement === null ||
      !plainReviewText(replacement) ||
      replacement === excerpt(bound)
    )
      return null;
    plan.push({ anchor: bound, replacement });
  }
  plan.sort((a, b) => a.anchor.from - b.anchor.from);
  for (let i = 1; i < plan.length; i++) {
    // Shared endpoints are ambiguous in the presence of zero-width edits.
    if (plan[i - 1]!.anchor.to >= plan[i]!.anchor.from) return null;
  }
  return plan.length ? plan : null;
}

export function sameVersion(a: ReviewFile, b: ReviewFile) {
  return (
    a.path === b.path &&
    a.source === b.source &&
    a.revision === b.revision &&
    a.saved?.revision === b.saved?.revision &&
    a.saved?.source === b.saved?.source
  );
}

export function versionDifference(base: string, current: string) {
  let start = 0;
  const end = Math.min(base.length, current.length);
  while (start < end && base[start] === current[start]) start++;
  let tail = 0;
  while (tail < end - start && base[base.length - 1 - tail] === current[current.length - 1 - tail])
    tail++;
  return {
    start,
    before: base.slice(start, base.length - tail),
    after: current.slice(start, current.length - tail),
  };
}

// Deduplicate immutable base snapshots within each write. A failed or stale
// write cannot advance the local receipt or remove an outstanding proposal.
export function openReview(scope: string, storage: Pick<Storage, "getItem" | "setItem">) {
  const key = "scient-local-review-v1:" + scope;
  let last = storage.getItem(key);
  const parsed = last === null ? { items: [], sources: [] } : JSON.parse(last);
  if (!Array.isArray(parsed.sources) || !Array.isArray(parsed.items))
    throw Error("Unreadable review");
  const items: ReviewItem[] = parsed.items.map(
    (entry: ReviewItem & { base: number }, index: number) => {
      const source = parsed.sources[entry.base];
      if (
        entry.id !== String(index + 1) ||
        typeof source !== "string" ||
        !Number.isSafeInteger(entry.base) ||
        typeof entry.anchor.path !== "string" ||
        typeof entry.anchor.revision !== "string" ||
        typeof entry.author !== "string" ||
        typeof entry.note !== "string" ||
        !Array.isArray(entry.replies) ||
        entry.replies.some(
          (reply) => typeof reply.author !== "string" || typeof reply.text !== "string",
        ) ||
        !["open", "accepted", "applying", "resolved", "rejected"].includes(entry.status) ||
        (entry.replacement !== null &&
          (typeof entry.replacement !== "string" || !plainReviewText(entry.replacement)))
      )
        throw Error("Unreadable review");
      const anchor = { ...entry.anchor, source };
      if (!locate(anchor, anchor)) throw Error("Unreadable anchor");
      return { ...entry, anchor };
    },
  );
  return {
    key,
    items,
    save(next: ReviewItem[]) {
      if (last !== storage.getItem(key)) throw Error("Review changed");
      const sources: string[] = [];
      const rows = next.map((item) => {
        // Save only the review base, not an extra copy of the on-disk snapshot.
        const { source, saved: _saved, ...anchor } = item.anchor;
        let base = sources.indexOf(source);
        if (base < 0) base = sources.push(source) - 1;
        return { ...item, anchor, base };
      });
      const record = JSON.stringify({ items: rows, sources });
      // Bound each review independently of the browser's shared origin quota.
      if (record.length * 2 > 4 * 1024 * 1024) throw Error("Local review exceeds 4 MiB");
      storage.setItem(key, record);
      if (storage.getItem(key) !== record) throw Error("Review not stored");
      last = record;
    },
  };
}
