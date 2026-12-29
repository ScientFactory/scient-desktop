import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { score, decodeReference, benchmark } from "./benchmark-dictation.mjs";
NodeTest.test("requires explicit agreement before reading files", () => {
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [NodeURL.fileURLToPath(new URL("./benchmark-dictation.mjs", import.meta.url)), "private"],
    { encoding: "utf8" },
  );
  NodeAssert.equal(result.status, 2);
  NodeAssert.doesNotMatch(result.stderr, /private/);
});
NodeTest.test(
  "accepts only bounded mono PCM16 and counts multilingual substitutions, insertions and deletions",
  () => {
    const b = Buffer.alloc(48);
    b.write("RIFF");
    b.writeUInt32LE(40, 4);
    b.write("WAVEfmt ", 8);
    b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20);
    b.writeUInt16LE(1, 22);
    b.writeUInt32LE(16000, 24);
    b.writeUInt16LE(16, 34);
    b.write("data", 36);
    b.writeUInt32LE(4, 40);
    b.writeInt16LE(-16384, 44);
    NodeAssert.deepEqual([...decodeReference(b)], [-0.5, 0]);
    b.writeUInt16LE(2, 22);
    NodeAssert.throws(() => decodeReference(b));
    NodeAssert.deepEqual(score("שלום, Hello! café", "שלום hello cafe"), { words: 3, errors: 1 });
    NodeAssert.deepEqual(score("abc def", ""), { words: 2, errors: 2 });
    NodeAssert.deepEqual(score("abc", "abc abc"), { words: 1, errors: 1 });
    NodeAssert.throws(() => score("", "word"));
  },
);
NodeTest.test("repeats the same clips and reports aggregate errors with no content", async () => {
  const totals = await benchmark({ transcribe: async () => ({ text: "private test" }) }, [
    { pcm: new Float32Array(16000), expected: "private target" },
  ]);
  NodeAssert.deepEqual(
    totals.map((t) => [t.pass, t.audioMs, t.wordErrorRate]),
    [
      ["first", 1000, 0.5],
      ["warm", 1000, 0.5],
    ],
  );
  NodeAssert.doesNotMatch(JSON.stringify(totals), /private|target/);
});
