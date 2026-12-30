import type { Entry } from "./ordered/change.ts";
import { type Served, TestWindow } from "./ordered/testRoom.ts";
import type { TurnWord } from "./ordered/turns.ts";
import type { WordLeft } from "./ordered/window.ts";
import { OfficeDocument, type OfficeLogEntry, readWord } from "./officeDocument.ts";
import { smallFile } from "./testPeers.ts";
import { differences } from "./word/compare.ts";
import type { WordParagraph } from "./word/read.ts";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** An open document behind a line, for windows of people. */
export class Shared implements Served {
  clock = 0;
  readonly windows: TestWindow[] = [];
  readonly document: OfficeDocument;
  readonly file: Uint8Array;
  /** What the server said about turns, still on its way. */
  readonly #words: Array<readonly [string, TurnWord]> = [];
  #log: Entry[] = [];

  constructor(file: Uint8Array, log: ReadonlyArray<OfficeLogEntry> = []) {
    this.file = file;
    this.document = new OfficeDocument(file, copy(log), () => this.clock);
    this.document.onNews((news) => {
      if (news.kind === "word") this.#words.push([news.window, news.word]);
    });
  }
  readonly room = ((shared: Shared) => ({
    get log() {
      return shared.#entries();
    },
    name: (person: string) => shared.document.open(person, `person:${person}`),
    submit: (change: Parameters<Served["room"]["submit"]>[0], by: string) =>
      shared.document.hear(by, { change: copy(change) }),
    turns: {
      hear: (by: string, turn: Parameters<Served["room"]["turns"]["hear"]>[1]) => {
        shared.document.hear(by, { turn });
        shared.deliver();
      },
      leave: (by: string) => shared.document.leave(by),
    },
  }))(this);
  #entries() {
    const { log } = this.document.record;
    if (log.length !== this.#log.length) this.#log = copy(log.map(({ entry }) => entry));
    return this.#log;
  }
  /** What was said about turns arrives. */
  deliver() {
    for (let next = this.#words.shift(); next !== undefined; next = this.#words.shift())
      this.windows.find(({ by }) => by === next![0])?.hear(next[1]);
  }
  person = (name: string, left: ReadonlyArray<WordLeft> = []) => new TestWindow(this, name, left);
  /** Everyone hears everything. */
  go() {
    for (let i = 0; i < 3; i += 1) {
      this.deliver();
      for (const each of this.windows) each.push();
      this.document.tick();
      for (const each of this.windows) each.pull();
    }
  }
}

export const textOf = (paragraphs: ReadonlyArray<WordParagraph>) =>
  paragraphs
    .filter(({ story }) => story === "body")
    .map(({ text }) => text)
    .join("|");

/** Two people and the server on one file. */
export function together(body: ReadonlyArray<string>) {
  const file = smallFile(body);
  const shared = new Shared(file);
  const { document } = shared;
  const [ada, ben] = [shared.person("ada"), shared.person("ben")];
  /** The text everyone has: both windows, the server, the file it saves, and after a restart. */
  const everywhere = () => {
    shared.go();
    const saved = document.save();
    const again = new OfficeDocument(document.opening, copy(document.record.log));
    const texts = {
      ada: ada.texts.join("|"),
      ben: ben.texts.join("|"),
      server: textOf(document.read()),
      file: textOf(readWord(saved.bytes)),
      restarted: textOf(again.read()),
      faults: [ada, ben]
        .flatMap(({ window }) => differences(document.pkg, window.shown.pkg))
        .concat(saved.faults)
        .join(", "),
    };
    again.destroy();
    return texts;
  };
  return { file, shared, document, ada, ben, everywhere };
}
export const all = (text: string) => ({
  ada: text,
  ben: text,
  server: text,
  file: text,
  restarted: text,
  faults: "",
});
