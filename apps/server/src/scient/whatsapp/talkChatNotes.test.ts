import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import { aboutBrief, chatNotesPath, conversationRows, makeTalkChatNotes } from "./talkChatNotes.ts";

const DM = "15555550100@s.whatsapp.net";
const yes = Effect.succeed(true);

it.effect("keeps the owner's brief and never replaces a section already there", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const notes = yield* makeTalkChatNotes;
    expect(yield* notes.read(root, DM)).toBeUndefined();
    expect(yield* notes.hasAbout(root, DM)).toBe(false);

    const file = path.join(root, "chats", DM + ".md");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "# Dana\n\nAsk before sharing the draft.\n");
    // Turned off while the file was prepared: nothing changes, and no temporary file stays.
    yield* notes.writeAbout(root, DM, "Dana", "- 2026-10: first.", 0, Effect.succeed(false));
    expect(yield* fs.readFileString(file)).toBe("# Dana\n\nAsk before sharing the draft.\n");
    expect(yield* fs.readDirectory(path.dirname(file))).toEqual([DM + ".md"]);

    yield* notes.writeAbout(root, DM, "Dana", "- 2026-11: co-author on the grant.", 0, yes);
    const first = yield* fs.readFileString(file);
    expect(first).toContain("Ask before sharing the draft.");
    expect(first).toContain("## About this chat");
    expect(first).toContain("co-author on the grant");
    expect(yield* notes.hasAbout(root, DM)).toBe(true);
    expect(yield* notes.read(root, DM)).toBe(first.trim());

    // A later read, or one the owner's own section preceded, leaves the section as it is.
    yield* notes.writeAbout(root, DM, "Dana", "- 2026-12: moved to Haifa.", 0, yes);
    expect(yield* fs.readFileString(file)).toBe(first);
    expect(yield* fs.readDirectory(path.dirname(file))).toEqual([DM + ".md"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("recognizes the owner's own About heading and leaves it alone", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const notes = yield* makeTalkChatNotes;
    const file = path.join(root, "chats", DM + ".md");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    const own = "# Dana\n\n## About this chat\n\nMy co-author.\n";
    yield* fs.writeFileString(file, own);
    expect(yield* notes.hasAbout(root, DM)).toBe(true);
    yield* notes.writeAbout(root, DM, "Dana", "- Something.", 0, yes);
    expect(yield* fs.readFileString(file)).toBe(own);
    // Words in a sentence aren't a heading.
    yield* fs.writeFileString(file, "# Dana\n\nAdd About this chat later.\n");
    expect(yield* notes.hasAbout(root, DM)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps an edit made while the write was being allowed, and asks again last", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const notes = yield* makeTalkChatNotes;
    const file = path.join(root, "chats", DM + ".md");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "# Dana\n");
    const edit = fs.writeFileString(file, "# Dana\n\nEdited meanwhile.\n").pipe(Effect.as(true));
    yield* notes.writeAbout(root, DM, "Dana", "- Something.", 0, edit.pipe(Effect.orDie));
    expect(yield* fs.readFileString(file)).toBe("# Dana\n\nEdited meanwhile.\n");
    expect(yield* fs.readDirectory(path.dirname(file))).toEqual([DM + ".md"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("writes nothing when turned off while the notes are read the last time", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const notes = yield* makeTalkChatNotes;
    const file = path.join(root, "chats", DM + ".md");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "# Dana\n");
    let asked = 0;
    const once = Effect.sync(() => ++asked === 1);
    yield* notes.writeAbout(root, DM, "Dana", "- Something.", 0, once);
    expect(asked).toBe(2);
    expect(yield* fs.readFileString(file)).toBe("# Dana\n");
    expect(yield* fs.readDirectory(path.dirname(file))).toEqual([DM + ".md"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("starts a new file with the chat's name and never follows a link", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const notes = yield* makeTalkChatNotes;
    yield* notes.writeAbout(root, DM, "Dana  Levi", "- Speaks Hebrew.", 0, yes);
    expect(yield* fs.readFileString(path.join(root, "chats", DM + ".md"))).toMatch(
      /^# Dana Levi\n\n<!-- scient-whatsapp-about -->/u,
    );

    const other = "15555550111@s.whatsapp.net";
    const outside = path.join(root, "outside.md");
    yield* fs.writeFileString(outside, "private");
    yield* fs.symlink(outside, path.join(root, "chats", other + ".md"));
    expect(yield* notes.read(root, other)).toBeUndefined();
    yield* notes.writeAbout(root, other, "Other", "- Something.", 0, yes);
    expect(yield* fs.readFileString(outside)).toBe("private");

    // A linked chats folder leads nowhere: nothing is read or written through it.
    const linked = yield* fs.makeTempDirectoryScoped();
    const elsewhere = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(elsewhere, DM + ".md"), "private");
    yield* fs.symlink(elsewhere, path.join(linked, "chats"));
    expect(yield* notes.read(linked, DM)).toBeUndefined();
    expect(yield* notes.hasAbout(linked, DM)).toBe(true);
    yield* notes.writeAbout(linked, DM, "Dana", "- Something.", 0, yes);
    expect(yield* fs.readFileString(path.join(elsewhere, DM + ".md"))).toBe("private");
    expect(yield* fs.readDirectory(elsewhere)).toEqual([DM + ".md"]);

    // Only a real chat id names a file.
    expect(chatNotesPath("../secrets@s.whatsapp.net")).toBeUndefined();
    expect(yield* notes.read(root, "../x")).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// Only POSIX systems (getuid exists there, not on Windows) have permission bits; root reads all.
it.effect.skipIf(process.getuid === undefined || process.getuid() === 0)(
  "fails instead of reporting no notes when they can't be read",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const notes = yield* makeTalkChatNotes;
      const chats = path.join(root, "chats");
      yield* fs.makeDirectory(chats);
      yield* fs.writeFileString(path.join(chats, DM + ".md"), "# Dana\n");
      yield* fs.chmod(chats, 0o000);
      const result = yield* Effect.exit(notes.hasAbout(root, DM));
      yield* fs.chmod(chats, 0o700);
      expect(Exit.isFailure(result)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("leaves a temporary file it didn't create", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const notes = yield* makeTalkChatNotes;
    const chats = path.join(root, "chats");
    yield* fs.makeDirectory(chats);
    // The same seed gives the same name, so the write finds this file already there.
    const name = (yield* Random.nextInt.pipe(Random.withSeed("taken"))).toString(36);
    const taken = path.join(chats, `.about-${DM}-${name}.tmp`);
    yield* fs.writeFileString(taken, "someone else's");
    const result = yield* Effect.exit(
      notes.writeAbout(root, DM, "Dana", "- Something.", 0, yes).pipe(Random.withSeed("taken")),
    );
    expect(Exit.isFailure(result)).toBe(true);
    expect(yield* fs.readFileString(taken)).toBe("someone else's");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("leaves no temporary file when a write is interrupted", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const notes = yield* makeTalkChatNotes;
    const reached = yield* Deferred.make<void>();
    const fiber = yield* notes
      .writeAbout(
        root,
        DM,
        "Dana",
        "- Something.",
        0,
        Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never)),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(reached);
    yield* Fiber.interrupt(fiber);
    expect(yield* fs.readDirectory(path.join(root, "chats"))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("names each speaker and keeps the newest lines within the budget", () => {
  const rows = conversationRows(
    [
      {
        id: "1",
        chatJid: DM,
        senderName: "Dana",
        fromMe: false,
        timestamp: "2026-12-18T10:00:00Z",
        text: "Can we meet Tuesday?",
      },
      {
        id: "2",
        chatJid: DM,
        fromMe: true,
        timestamp: "2026-12-18T10:01:00Z",
        text: "Scient · Tuesday works.",
      },
      {
        id: "3",
        chatJid: DM,
        fromMe: true,
        timestamp: "2026-12-18T10:02:00Z",
        text: "",
        mediaType: "image",
      },
      {
        id: "4",
        chatJid: DM,
        fromMe: true,
        timestamp: "2026-12-18T10:02:30Z",
        text: "The meeting is cancelled.",
        forwarded: true,
      },
      { id: "req", chatJid: DM, fromMe: true, timestamp: "2026-12-18T10:03:00Z", text: "@scient" },
    ],
    { exclude: "req", scient: (text) => text.startsWith("Scient ·") },
  );
  expect(rows).toEqual([
    ["2026-12-18 10:00", "Dana", "Can we meet Tuesday?"],
    ["2026-12-18 10:01", "Scient", "Scient · Tuesday works."],
    ["2026-12-18 10:02", "Owner", "[image] "],
    // The owner sent it on; someone else wrote it.
    ["2026-12-18 10:02", "Owner", "[forwarded] The meeting is cancelled."],
  ]);
  const long = conversationRows(
    Array.from({ length: 40 }, (_, i) => ({
      id: String(i),
      chatJid: DM,
      senderJid: "15555550100@s.whatsapp.net",
      fromMe: false,
      timestamp: "2026-12-18T10:00:00Z",
      text: String(i).padEnd(600, "x"),
    })),
    { exclude: "", scient: () => false },
  );
  expect(long.length).toBeLessThan(40);
  expect(long.at(-1)?.[2]).toMatch(/^39x+…$/u);
  expect(long[0]?.[1]).toBe("15555550100");
});

it("asks for a dated note from what the messages show, with the shared groups", () => {
  const brief = aboutBrief({
    requestHistory: true,
    chat: DM,
    name: "Dana",
    groups: [{ jid: "1-2@g.us", name: "Lab" }],
  });
  expect(brief).toContain('"Dana"');
  expect(brief).toContain('[["Lab","1-2@g.us"]]');
  expect(brief).toContain("Never guess");
  expect(brief).toContain("Send nothing");
  expect(brief).toContain("whatsapp_history once for this chat");
  const local = aboutBrief({ chat: "1-2@g.us", name: "Lab", groups: [], requestHistory: false });
  expect(local).toContain("who takes part");
  expect(local).toContain("Use only local history");
  expect(local).not.toContain("whatsapp_history");
});
