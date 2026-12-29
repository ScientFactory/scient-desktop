import { describe, expect, it } from "@effect/vitest";

import {
  decodeScanCache,
  makeScanCacheWriter,
  type CachedFile,
  type ScanCache,
} from "./usageScanCache.ts";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";

import { TEST_FORMAT_MAP } from "./usageTestFormats.ts";
import { initialCodexScanState, parseCodexLine } from "../provider/Drivers/codexUsage.ts";

const parse = (parts: Iterable<string>) => JSON.parse([...parts].join(""));

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    provider: "claude",
    timestampMs: 1_786_000_000_000,
    model: "claude-fable-5",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 2,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: "msg_1:",
    ...overrides,
  };
}

function position(overrides: Partial<CachedFile["position"]> = {}): CachedFile["position"] {
  return {
    resumeOffset: 120,
    guardLength: 64,
    guardHash: 0xdeadbeef,
    state: null,
    ...overrides,
  };
}

function cacheWith(entries: readonly [string, number, readonly UsageRecord[]][]): ScanCache {
  const cache: ScanCache = new Map();
  for (const [path, mtimeMs, records] of entries) {
    cache.set(path, {
      size: records.length * 10,
      mtimeMs,
      provider: "claude",
      records,
      tailRecords: [],
      malformedRecords: [],
      position: position(),
    });
  }
  return cache;
}

// Scient still reads v5 and v6 caches that older Scient builds wrote.
describe("scan cache round trip (Scient)", () => {
  it("restores current records and retains prior pricing and tails while invalidating obsolete state", () => {
    const original = cacheWith([
      [
        "/a.jsonl",
        100,
        [
          record(),
          record({
            dedupeKey: "msg_2:",
            model: "claude-opus-5-5",
            speed: "fast",
            cacheCreation1hTokens: 8,
          }),
        ],
      ],
      [
        "/b.jsonl",
        200,
        [
          record({
            sessionId: "session-b",
            reportedCostUsd: 1.5,
            totals: {
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheCreationTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
            },
          }),
        ],
      ],
    ]);
    original.set("/grok.jsonl", {
      size: 40,
      malformedRecords: [1, 2],
      mtimeMs: 300,
      provider: "grok",
      records: [
        record({
          provider: "grok",
          model: "grok-4.5-build",
          modelCalls: 8,
          dedupeKey: "s:p:grok-4.5-build",
        }),
        record({ provider: "grok", model: "<synthetic>", dedupeKey: "s:p:<synthetic>" }),
      ],
      tailRecords: [record({ provider: "grok", model: "<synthetic>", dedupeKey: null })],
      position: position({ fileId: "2049:131", resumeOffset: 30, guardLength: 30, guardHash: 123 }),
    });
    const state = initialCodexScanState();
    for (const line of [
      { type: "session_meta", payload: { id: "session-c", model_provider: "openai" } },
      { type: "turn_context", payload: { model: "gpt-6-astra", turn_id: "native-turn" } },
      {
        type: "event_msg",
        timestamp: "2026-08-01T10:00:00Z",
        payload: {
          type: "token_count",
          info: { last_token_usage: { input_tokens: 1, output_tokens: 2 } },
        },
      },
    ])
      parseCodexLine(JSON.stringify(line), state);
    const pending = {
      ...record({
        provider: "codex",
        model: "gpt-6-astra",
        sessionId: "session-c",
        dedupeKey: null,
      }),
      unresolvedServiceTierTurnId: "native-turn",
    };
    const pendingTail = { ...pending, unresolvedServiceTierTurnId: "native-tail" };
    original.set("/codex.jsonl", {
      size: 80,
      malformedRecords: [1, 2, 3],
      mtimeMs: 400,
      provider: "codex",
      records: [
        record({
          provider: "codex",
          model: "gpt-6-astra",
          rateModel: "gpt-6",
          dedupeKey: null,
          speed: "ultrafast",
        }),
        pending,
      ],
      tailRecords: [pendingTail],
      position: position({ state }),
    });
    original.set("/pi.jsonl", {
      size: 160,
      malformedRecords: [],
      mtimeMs: 500,
      provider: "pi",
      records: [
        record({
          provider: "pi",
          model: "custom/actual-model",
          rateModel: "actual-model",
          sessionId: "session-pi",
        }),
      ],
      tailRecords: [
        record({
          provider: "pi",
          model: "custom/actual-model",
          rateModel: "actual-model",
          sessionId: "session-pi",
          dedupeKey: "tail",
        }),
      ],
      position: position({ state: { sessionId: "session-pi" } }),
    });

    original.set("/a.jsonl", {
      ...original.get("/a.jsonl")!,
      tailRecords: [record({ dedupeKey: "msg_tail:" })],
    });
    const claude = original.get("/a.jsonl")!;
    const cached = new Map(original);
    cached.set("/a.jsonl", {
      ...claude,
      records: [...claude.records, record({ model: "<synthetic>" })],
      tailRecords: [
        ...claude.tailRecords,
        record({ model: "<synthetic>", dedupeKey: "msg_tail:" }),
      ],
    });
    const encoded = parse(makeScanCacheWriter()(cached, {})) as {
      version: number;
      files: Record<string, { r: unknown[][]; t: unknown[][] }>;
    };
    for (const version of [encoded.version, 6, 5]) {
      // Earlier v5 writers omitted the optional pricing-model column.
      const files = Object.fromEntries(
        Object.entries(encoded.files).map(([path, file]) => [
          path,
          {
            ...file,
            r: file.r.map((row) => (row[11] == null && version < 7 ? row.slice(0, 11) : row)),
            t: file.t.map((row) => (row[11] == null && version < 7 ? row.slice(0, 11) : row)),
          },
        ]),
      );
      const restored = decodeScanCache(
        // Older writers did not mark repeated Codex snapshots as safe to resume.
        JSON.parse(
          JSON.stringify({
            ...encoded,
            version,
            files,
            ...(version < encoded.version ? { codexRepeatedSnapshot: undefined } : {}),
          }),
        ),
        TEST_FORMAT_MAP,
      );

      const expected = new Map(original);
      if (version < encoded.version) {
        for (const [file, entry] of expected) {
          // v5/v6 writers had neither turn provenance nor the v13 1-hour cache-write column.
          // Writers before v18 had no Grok modelCalls column.
          const withoutProvenance = (record: UsageRecord) => {
            const compatible = { ...record };
            delete compatible.unresolvedServiceTierTurnId;
            delete compatible.cacheCreation1hTokens;
            if (version < 18) delete compatible.modelCalls;
            return compatible;
          };
          // Every older Claude entry re-parses so advisor usage is counted.
          // Every pre-v17 Grok entry re-parses, keyed by time.
          const legacy =
            entry.provider === "claude" ||
            entry.provider === "grok" ||
            (TEST_FORMAT_MAP.get(entry.provider)?.state !== undefined &&
              (version < 6 || entry.provider === "codex"));
          const timedGrokKey = (record: UsageRecord) =>
            entry.provider === "grok" && record.dedupeKey === `s:p:${record.model}`
              ? { ...record, dedupeKey: `s:p:${record.timestampMs}:${record.model}` }
              : record;
          expected.set(file, {
            ...entry,
            records: entry.records.map(withoutProvenance).map(timedGrokKey),
            tailRecords: entry.tailRecords.map(withoutProvenance),
            ...(legacy
              ? {
                  size: -1,
                  position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
                }
              : {}),
          });
        }
      }
      expect(restored).toEqual(expected);
    }
    // A count saved without its dates re-parses the file whole.
    const current = parse(makeScanCacheWriter()(original, {}));
    const { mt: _dates, ...undated } = current.files["/codex.jsonl"]!;
    const reparsed = decodeScanCache(
      { ...current, files: { ...current.files, "/codex.jsonl": undated } },
      TEST_FORMAT_MAP,
    ).get("/codex.jsonl")!;
    expect(reparsed.size).toBe(-1);
    expect(reparsed.position.resumeOffset).toBe(0);
    expect(reparsed.records).toEqual(original.get("/codex.jsonl")!.records);
    expect(reparsed.malformedRecords).toEqual([]);
  });
});
