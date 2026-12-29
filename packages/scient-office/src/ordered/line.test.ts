import { expect, it } from "vite-plus/test";

import { openWord } from "../word/open.ts";
import type { Entry } from "./change.ts";
import { type Said, WordLine } from "./line.ts";
import { OrderedSession } from "./session.ts";
import { pair } from "./testRoom.ts";
import type { TurnWord } from "./turns.ts";

/** Ada writes in a window of her own; Ben's editor is at the other end of a line. */
function connected() {
  const { server, a, b } = pair();
  b.window.destroy();
  const line = new WordLine();
  const sent: Said[] = [];
  const answers = (from = line.have) => ({
    entries: JSON.parse(JSON.stringify(server.room.log.slice(from))) as Entry[],
    seq: server.room.log.length,
  });
  const ada = (text: string) => {
    a.type(0, text);
    a.push();
  };
  const start = () => {
    const session = line.start(
      (log) =>
        new OrderedSession({
          documentId: "d",
          identity: { actorId: b.by, name: "Ben" },
          opening: openWord(server.file),
          log,
          send: line.send,
          say: line.say,
          tell: () => {},
          onDrafts: () => {},
        }),
    );
    return { session, attach: () => session.attach(b.port) };
  };
  const put = (said: Said) => void sent.push(said);
  return { server, a, b, line, sent, answers, ada, start, put };
}

it("keeps what comes while the editor is still opening", () => {
  const { b, line, answers, ada, start } = connected();
  line.hear(answers());
  ada("1");
  line.hear(answers());
  const { attach } = start();
  ada("2");
  line.hear(answers());
  attach();
  ada("3");
  line.hear(answers());
  expect(b.texts[0]).toBe("32110 mg");
});

it("takes each answer once, and notices when one is missing", () => {
  const { b, line, answers, ada, start } = connected();
  start().attach();
  ada("1");
  const first = answers();
  ada("2");
  const second = answers(3);
  expect([line.hear(second), line.have]).toEqual([false, 0]);
  expect([line.hear(first), line.hear(first), line.hear(answers(0))]).toEqual([true, true, true]);
  expect([line.have, b.texts[0]]).toEqual([4, "2110 mg"]);
});

it("does not count an answer that the window did not get", () => {
  const { line, answers, ada, start } = connected();
  const { session } = start();
  ada("1");
  const { receive } = session;
  session.receive = () => {
    throw new Error("not now");
  };
  expect(() => line.hear(answers())).toThrow("not now");
  expect(line.have).toBe(0);
  session.receive = receive;
  expect(line.hear(answers())).toBe(true);
  expect(line.have).toBe(3);
});

it("sends again what was never answered, in a new turn, before anything newer", () => {
  const { server, b, line, sent, answers, start, put } = connected();
  const { session, attach } = start();
  const words: TurnWord[] = [];
  b.hear = (word) => void words.push(word);
  /** The server gets what was sent, but its answers may be lost. */
  const arrive = () => {
    for (const said of sent.splice(0))
      if ("change" in said) server.room.submit(said.change, b.by);
      else server.room.turns.hear(b.by, said.turn);
  };
  const answer = () => {
    line.hear(answers());
    for (const word of words.splice(0)) session.hearTurn(word);
  };
  const type = (text: string) => {
    const ops = { op: "insertText", paragraphId: b.place(1), text, offset: 0 } as const;
    expect(session.gateOperations([ops], { kind: "body" })).toBe(null);
    b.store.transact({ kind: "body" }, (context) => void context.apply(ops), { actorId: b.by });
    session.flushPendingJournals();
  };
  attach();
  line.open(put);
  session.turn.do({ run: () => {} });
  arrive();
  answer();
  type("x");
  arrive();
  line.close();
  type("y");
  expect([sent, session.window!.pending.length]).toEqual([[], 2]);
  line.hear(answers());
  line.open(put);
  arrive();
  answer();
  arrive();
  answer();
  expect([session.window!.pending, server.taken.length, b.texts[1]]).toEqual([[], 2, "yxB"]);
});
