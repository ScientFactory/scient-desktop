import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
// SCIENT-FORK:START
import * as SchemaGetter from "effect/SchemaGetter";
// SCIENT-FORK:END

import {
  ForwardCompatibleArray,
  ForwardCompatibleOptional,
  ForwardCompatibleUnion,
  ForwardCompatibleUnionArray,
  isUnknownUnionMember,
  UnknownUnionMember,
} from "./baseSchemas.ts";

const at = "2026-10-05T00:00:00.000Z";
const Shape = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("circle"), radius: Schema.Number, at: Schema.DateTimeUtc }),
  Schema.Struct({ kind: Schema.Literal("square"), side: Schema.Number }),
]);
const members = Shape.members;
const fromWire = <S extends Schema.Top>(schema: S) =>
  Schema.decodeUnknownSync(Schema.toCodecJson(schema) as never) as (value: unknown) => S["Type"];

describe("ForwardCompatibleArray", () => {
  it("decodes elements through their own codec and drops ones it cannot read", () => {
    const shapes = ForwardCompatibleArray(Shape);
    const exit = Schema.toCodecJson(Schema.Exit(shapes, Schema.Never, Schema.Never));
    const wire = [
      { kind: "circle", radius: 1, at },
      { kind: "triangle" },
      { kind: "square", side: "wide" },
    ];
    const decoded = fromWire(shapes)(wire);
    expect(decoded).toHaveLength(1);
    expect(DateTime.isDateTime((decoded[0] as { at: unknown }).at)).toBe(true);
    expect(Schema.decodeSync(exit)({ _tag: "Success", value: wire })).toEqual(
      Exit.succeed(decoded),
    );
    expect(Schema.encodeSync(exit)(Exit.succeed(decoded))).toEqual({
      _tag: "Success",
      value: [wire[0]],
    });
  });
});

describe("ForwardCompatibleOptional", () => {
  const Settings = Schema.Struct({ mode: ForwardCompatibleOptional(Schema.Literals(["a", "b"])) });
  const encodeSettings = Schema.encodeUnknownSync(Schema.toCodecJson(Settings));

  it("encodes back to JSON after dropping a value it cannot read", () => {
    expect(encodeSettings(fromWire(Settings)({ mode: "future" }))).toEqual({});
  });
});

describe("ForwardCompatibleUnion", () => {
  const decode = fromWire(ForwardCompatibleUnion(members, "kind"));

  it("decodes a member from a newer server as unknown", () => {
    const decoded = decode({ kind: "triangle", corners: 3 });
    expect(isUnknownUnionMember(decoded)).toBe(true);
    expect(decoded).toEqual(new UnknownUnionMember("kind", "triangle"));
  });

  it("still fails a known member whose payload is broken", () => {
    expect(() => decode({ kind: "square", side: "wide" })).toThrow();
  });
});

describe("ForwardCompatibleUnionArray", () => {
  // SCIENT-FORK:START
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
  // SCIENT-FORK:END

  const decode = fromWire(ForwardCompatibleUnionArray(members, "kind"));

  it("drops members a newer server added and keeps the rest", () => {
    const decoded = decode([
      { kind: "triangle" },
      { kind: "circle", radius: 1, at },
      { kind: "square", side: 2 },
    ]);
    expect(decoded.map((shape) => shape.kind)).toEqual(["circle", "square"]);
  });
});
