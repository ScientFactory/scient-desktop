# Scientex

Compile and edit a LaTeX string in memory. The root module works in Node and browsers with no runtime dependencies. It never opens files or writes to storage.

```js
import { createScientexSession } from "@scientfactory/scientex";

const session = createScientexSession("Hello");
const { paper } = session;
if (session.eligible) {
  paper.replace(paper.revision, { block: 0, field: 0, caret: 6 }, "Hello!");
  console.log(session.source());
  paper.history(false); // undo
}
```

Pass only `paper` to a renderer. Pass the entire replacement field value and the new UTF-16 caret offset to `replace`. A false result means a refused edit. If `eligible` is false, preserve the source and use a different editor. The host supplies images, navigation, persistence and recovery.

For lower-level edits, `compileScientex(source)` returns a source-aware projection. Give `applyScientexChange(source, projection, editedContent)` a new content tree. A refused change returns null. Project hosts can use `createHostedSession` with an authoritative write callback.

In the workspace, build with `pnpm run build` in this directory and run `npm pack ./dist` for the portable archive. The build includes the shared source scanner, patch validation and font data. Internal workspace subpaths are outside the portable API.
