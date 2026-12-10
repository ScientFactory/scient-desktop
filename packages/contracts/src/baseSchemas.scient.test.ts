import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import { ForwardCompatibleUnionArray } from "./baseSchemas.ts";

const fromWire = <S extends Schema.Top>(schema: S) =>
  Schema.decodeUnknownSync(Schema.toCodecJson(schema) as never) as (value: unknown) => S["Type"];

describe("ForwardCompatibleUnionArray", () => {
  it("keeps a portable historical notice that decodes to a canonical boundary", () => {
    const Notice = Schema.Struct({ kind: Schema.Literal("notice"), boundary: Schema.String });
    const Boundary = Schema.Struct({ kind: Schema.Literal("boundary"), source: Schema.String });
    const PortableBoundary = Notice.pipe(
      Schema.decodeTo(Boundary, {
        decode: SchemaGetter.transform((notice) => ({
          kind: "boundary" as const,
          source: notice.boundary,
        })),
        encode: SchemaGetter.transform((boundary) => ({
          kind: "notice" as const,
          boundary: boundary.source,
        })),
      }),
    );
    const codec = ForwardCompatibleUnionArray([PortableBoundary], "kind");
    const decode = fromWire(codec);
    expect(decode([{ kind: "notice", boundary: "message-1" }, { kind: "future" }])).toEqual([
      { kind: "boundary", source: "message-1" },
    ]);
    expect(() => decode([{ kind: "notice", boundary: 1 }])).toThrow();
    expect(Schema.encodeSync(codec)([{ kind: "boundary", source: "message-1" }])).toEqual([
      { kind: "notice", boundary: "message-1" },
    ]);
  });
});
