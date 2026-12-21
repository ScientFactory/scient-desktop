import { describe, expect, it } from "vite-plus/test";

import {
  applyHunks,
  composeHunks,
  DEFAULT_JOURNAL_LIMITS,
  diffSources,
  hashSource,
  JournalCorruption,
  journalBudget,
  planJournalWrite,
  readJournal,
  sliceThrough,
  type Hunk,
  type JournalPlan,
  type JournalRecord,
  type JournalSources,
  type JournalState,
} from "./markdownDraftJournal";

function random(seed: number) {
  let state = seed >>> 0;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % limit;
  };
}
const pieces = ["a", "שלום", "\r\n", "\n", "😀", "$x^2$", " ", "עברית and English", "\t", "é"];
function mixedDocument(chars: number, seed = 1): string {
  const next = random(seed);
  const parts: string[] = [];
  let length = 0;
  while (length < chars) {
    const line = `${["# ", "", "- ", "| "][next(4)]}${pieces[next(pieces.length)]} שורה ${next(1e6)} line 😀${["\r\n", "\n"][next(2)]}`;
    parts.push(line);
    length += line.length;
  }
  return parts.join("");
}
/** A random edit that always changes the text. */
function editAt(text: string, next: (limit: number) => number): string {
  const position = next(text.length + 1);
  const removed = next(4);
  const edited =
    text.slice(0, position) + pieces[next(pieces.length)] + text.slice(position + removed);
  return edited === text ? `${text}~` : edited;
}

/** Records kept the way IndexedDB keeps them: puts, deletes and a wipe on a new layout. */
class Records {
  readonly map = new Map<number, JournalRecord>();
  apply(plan: JournalPlan) {
    if (plan.replaceAll) this.map.clear();
    for (const id of plan.deletes) this.map.delete(id);
    for (const record of plan.puts) this.map.set(record.id, structuredClone(record));
  }
}
function write(
  records: Records,
  sources: JournalSources,
  previous?: JournalState,
  token = "token",
) {
  const plan = planJournalWrite({
    token,
    layout: `layout-${token}`,
    fields: {},
    sources,
    previous,
    nextId: previous?.head.next ?? 1,
  });
  records.apply(plan);
  return plan;
}
const putBytes = (plan: JournalPlan) =>
  plan.puts.reduce(
    (sum, record) =>
      sum +
      2 *
        (record.kind === "delta"
          ? record.hunks.reduce((total, hunk) => total + hunk[2].length, 0)
          : record.kind === "edit"
            ? record.text.length + record.lead.length + record.trail.length
            : record.text.length),
    0,
  );

describe("journal hunks", () => {
  it("composes and slices exactly through random edits of mixed text", () => {
    const next = random(7);
    for (let round = 0; round < 60; round++) {
      const base = mixedDocument(200 + next(400), round);
      let text = base;
      let hunks: Hunk[] = [];
      for (let step = 0; step < 40; step++) {
        const from = next(text.length + 1);
        const to = Math.min(text.length, from + next(6));
        const inserted = next(3) === 0 ? "" : pieces[next(pieces.length)]!;
        text = text.slice(0, from) + inserted + text.slice(to);
        hunks = composeHunks(hunks, [from, to, inserted]);
        expect(applyHunks(base, hunks)).toBe(text);
        const start = next(text.length + 1);
        const end = Math.min(text.length, start + next(30));
        expect(sliceThrough(base, hunks, start, end)).toBe(text.slice(start, end));
      }
      for (let index = 1; index < hunks.length; index++)
        expect(hunks[index]![0]).toBeGreaterThan(hunks[index - 1]![1] - 1);
    }
  });

  it("diffs into one exact hunk that keeps surrogate pairs and CRLF whole", () => {
    expect(diffSources("same", "same")).toBeNull();
    const before = "a😀b\r\nc";
    for (const after of ["a😁b\r\nc", "a😀b\nc", "a😀b\r\r\nc", "😀"]) {
      const hunk = diffSources(before, after)!;
      expect(applyHunks(before, [hunk])).toBe(after);
      const [from, to] = hunk;
      for (const offset of [from, to]) {
        const code = before.charCodeAt(offset);
        expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
        expect(before[offset - 1] === "\r" && before[offset] === "\n").toBe(false);
      }
    }
  });

  it("refuses hunks that do not fit their base", () => {
    expect(() => applyHunks("abc", [[2, 1, ""]])).toThrow(JournalCorruption);
    expect(() =>
      applyHunks("abc", [
        [1, 2, ""],
        [0, 1, ""],
      ]),
    ).toThrow(JournalCorruption);
    expect(() => applyHunks("abc", [[0, 4, ""]])).toThrow(JournalCorruption);
  });
});

describe("journal layout", () => {
  it("rebuilds every text exactly across typing, saves, intents, renames and restarts", () => {
    const next = random(11);
    const records = new Records();
    let draft = mixedDocument(20_000, 3);
    let baseline = draft;
    let publication: string | undefined;
    let rename: { baseline: string; source: string; draft: string } | undefined;
    let state: JournalState | undefined;
    for (let step = 0; step < 1500; step++) {
      const roll = next(100);
      if (roll < 80) draft = editAt(draft, next);
      else if (roll < 84) publication = draft;
      else if (roll < 87 && publication !== undefined) {
        baseline = publication;
        publication = undefined;
      } else if (roll < 88) draft = baseline;
      else if (roll < 89)
        draft = draft.slice(0, 100) + mixedDocument(3_000, step) + draft.slice(100);
      else if (roll < 90) rename = { baseline, source: draft, draft };
      else if (roll < 91) rename = undefined;
      const sources: JournalSources = {
        draft,
        baseline,
        ...(publication === undefined ? {} : { publication, intent: publication }),
        ...(rename === undefined
          ? {}
          : {
              renameBaseline: rename.baseline,
              renameSource: rename.source,
              renameDraft: rename.draft,
            }),
      };
      const plan = write(records, sources, state, `t${step}`);
      expect(plan.head.bytes).toBeLessThanOrEqual(journalBudget(sources));
      const read = readJournal(plan.head, records.map);
      expect(read.sources).toEqual(sources);
      // Exactly the head's records exist: no garbage, nothing missing.
      expect([...records.map.keys()].toSorted((a, b) => a - b)).toEqual(
        plan.head.records.map(([id]) => id),
      );
      expect(plan.head.records.length).toBeLessThanOrEqual(
        DEFAULT_JOURNAL_LIMITS.maxEdits + 2 * 7 + 7,
      );
      // A restart continues from what it read; otherwise from the planned state.
      state = step % 23 === 0 ? undefined : step % 7 === 0 ? read.state : plan.state;
    }
  });

  it("stores identical copies once and appends only the edit while typing", () => {
    const records = new Records();
    const document = mixedDocument(512 * 1024, 5);
    const first = write(records, {
      draft: document,
      baseline: document,
      publication: document,
      intent: document,
    });
    expect(first.head.sources.baseline).toEqual({ same: "draft" });
    expect(first.head.sources.intent).toEqual({ same: "draft" });
    expect(putBytes(first)).toBe(2 * document.length);
    let state = first.state;
    let draft = document;
    const next = random(3);
    for (let step = 0; step < 10; step++) {
      draft = editAt(draft, next);
      const plan = write(records, { draft, baseline: document }, state, `t${step}`);
      expect(plan.puts.map((record) => record.kind)).toEqual(["edit"]);
      expect(putBytes(plan)).toBeLessThan(256);
      expect(plan.deletes).toEqual([]);
      state = plan.state;
    }
    expect(readJournal(state.head, records.map).sources.draft).toBe(draft);
  });

  it("compacts a full journal into one delta, then rebases a large change onto a new blob", () => {
    const records = new Records();
    const document = mixedDocument(100_000, 9);
    let state = write(records, { draft: document, baseline: document }).state;
    let draft = document;
    const next = random(5);
    let kinds: string[] = [];
    for (let step = 0; step <= DEFAULT_JOURNAL_LIMITS.maxEdits; step++) {
      draft = editAt(draft, next);
      const plan = write(records, { draft, baseline: document }, state, `t${step}`);
      kinds = plan.puts.map((record) => record.kind);
      state = plan.state;
    }
    expect(kinds).toEqual(["delta"]);
    const draftRef = state.head.sources.draft;
    expect(draftRef !== undefined && "edits" in draftRef && draftRef.edits).toEqual([]);
    // The journal's edit records are deleted with the compaction.
    expect(records.map.size).toBe(state.head.records.length);
    // Past the journal's edit budget: compacting would carry more than half the text.
    draft = mixedDocument(400_000, 77);
    const rebased = write(records, { draft, baseline: document }, state, "rebase");
    expect(rebased.puts.every((record) => record.kind === "part")).toBe(true);
    expect(readJournal(rebased.head, records.map).sources).toEqual({ draft, baseline: document });
  });

  it("splits base snapshots into parts without splitting a surrogate pair", () => {
    const records = new Records();
    const document = `${"x".repeat(DEFAULT_JOURNAL_LIMITS.partChars - 1)}😀${mixedDocument(3 * 1024 * 1024, 2)}`;
    const plan = write(records, { draft: document, baseline: document });
    const parts = plan.puts.filter((record) => record.kind === "part");
    expect(parts.length).toBeGreaterThan(3);
    for (const part of parts) {
      const last = part.text.charCodeAt(part.text.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
    expect(readJournal(plan.head, records.map).sources.draft).toBe(document);
  });

  it("keeps the budget at three copies of the largest text and never below 4 MiB", () => {
    expect(journalBudget({ draft: "a" })).toBe(4 * 1024 * 1024);
    expect(journalBudget({ draft: "a".repeat(10 * 1024 * 1024) })).toBe(61 * 1024 * 1024);
    expect(journalBudget({ draft: "a".repeat(100 * 1024 * 1024) })).toBe(400 * 1024 * 1024);
  });
});

describe("journal verification", () => {
  function journaled(seed = 21) {
    const records = new Records();
    const document = mixedDocument(4_000, seed);
    let plan = write(records, { draft: document, baseline: document });
    let draft = document;
    const next = random(seed);
    for (let step = 0; step < 6; step++) {
      draft = editAt(draft, next);
      plan = write(records, { draft, baseline: document }, plan.state, `t${step}`);
    }
    const ref = plan.head.sources.draft;
    if (ref === undefined || !("edits" in ref) || ref.edits.length < 6)
      throw new Error("Expected a journal of six edits.");
    return { records, head: plan.head, edits: ref.edits, draft };
  }
  const refuses = (head: JournalPlan["head"], records: ReadonlyMap<number, unknown>) =>
    expect(() => readJournal(head, records)).toThrow(JournalCorruption);
  const sameLength = (text: string) =>
    [...text]
      .map((char) => (char === "Z" ? "Y" : "Z"))
      .join("")
      .slice(0, text.length);

  it("refuses same-length changes to inserted, removed and context text", () => {
    const { records, head, edits } = journaled();
    let probes = 0;
    for (const id of edits) {
      const edit = records.map.get(id)!;
      if (edit.kind !== "edit") throw new Error("Expected an edit record.");
      for (const field of ["text", "lead", "trail"] as const) {
        if (edit[field].length === 0) continue;
        const copy = new Map(records.map);
        copy.set(id, { ...edit, [field]: sameLength(edit[field]) });
        refuses(head, copy);
        probes++;
      }
      for (const field of ["from", "to", "before"] as const) {
        const copy = new Map(records.map);
        copy.set(id, { ...edit, [field]: edit[field] + 1 });
        refuses(head, copy);
      }
    }
    expect(probes).toBeGreaterThan(6);
  });

  it("refuses edits out of order, missing, from another journal or past the head", () => {
    const { records, head, edits } = journaled();
    const [first, second] = [edits[1]!, edits[2]!];
    const swapped = new Map(records.map);
    swapped.set(first, { ...records.map.get(second)!, id: first });
    swapped.set(second, { ...records.map.get(first)!, id: second });
    refuses(head, swapped);
    const missing = new Map(records.map);
    missing.delete(edits[3]!);
    refuses(head, missing);
    // A head that lost its last edit no longer ends where the chain does.
    const ref = head.sources.draft!;
    if (!("edits" in ref)) throw new Error("Expected a draft reference.");
    refuses(
      { ...head, sources: { ...head.sources, draft: { ...ref, edits: ref.edits.slice(0, -1) } } },
      records.map,
    );
    // The same edit facts recorded by another journal (another base) are refused.
    const other = journaled(22);
    const foreign = new Map(records.map);
    const stranger = other.records.map.get(other.edits[0]!)!;
    foreign.set(edits[0]!, { ...stranger, id: edits[0]! });
    refuses(head, foreign);
  });

  it("refuses damaged base snapshots and deltas, and a delta of another head", () => {
    const records = new Records();
    const document = mixedDocument(50_000, 31);
    let plan = write(records, { draft: document, baseline: document });
    let draft = document;
    const next = random(6);
    for (let step = 0; step <= DEFAULT_JOURNAL_LIMITS.maxEdits; step++) {
      draft = editAt(draft, next);
      plan = write(records, { draft, baseline: document }, plan.state, `t${step}`);
    }
    const delta = plan.puts.find((record) => record.kind === "delta");
    const part = [...records.map.values()].find((record) => record.kind === "part");
    if (delta?.kind !== "delta" || part?.kind !== "part") throw new Error("Expected records.");
    const hunk = delta.hunks.find((candidate) => candidate[2].length > 0)!;
    const damagedDelta = new Map(records.map);
    damagedDelta.set(delta.id, {
      ...delta,
      hunks: delta.hunks.map((candidate) =>
        candidate === hunk ? ([hunk[0], hunk[1], sameLength(hunk[2])] as const) : candidate,
      ),
    });
    refuses(plan.head, damagedDelta);
    const restamped = new Map(records.map);
    restamped.set(delta.id, { ...delta, hash: hashSource("other") });
    refuses(plan.head, restamped);
    const damagedPart = new Map(records.map);
    damagedPart.set(part.id, { ...part, text: sameLength(part.text) });
    refuses(plan.head, damagedPart);
    expect(readJournal(plan.head, records.map).sources.draft).toBe(draft);
  });
});
