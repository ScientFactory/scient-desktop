import { describe, expect, it } from "vite-plus/test";

import { decodePiModelSlug } from "./model.ts";

describe("PiModel", () => {
  it.each(["provider", "/model", "provider/", "provider/model/extra", "a/%", "a/%2f", " a/model"])(
    "rejects invalid or noncanonical slug %s",
    (slug) => expect(decodePiModelSlug(slug)).toBeUndefined(),
  );
});
