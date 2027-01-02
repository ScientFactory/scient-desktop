# Ink

A DOM and canvas renderer for the Scientex display contract. No React, compiler or desktop runtime is required. Supply an element with a defined width and height and an editable paper, for example from an eligible Scientex session.

```js
import { mountInk } from "@scientfactory/ink";

const view = mountInk(element, paper, {
  writing: "Writing", formula: "Math", protectedContent: "Open source",
  refused: "Could not apply this edit", unstored: "Keep a copy before closing",
  editing: reportEditingState, hold: storePendingInput,
});
// Inspect view.state() before closing and call view.unmount() on disposal.
```

The host owns draft storage. The hold callback receives pending text or null to clear it and must return whether storage succeeded. Provide the figures callback for documents with images.

Build with `pnpm run build` here and run `npm pack ./dist` to create a portable archive. The display types are bundled in the declaration file.
