import { describe, expect, it } from "vite-plus/test";
import { wordAround } from "./fontTarget";

describe("wordAround", () => {
  it("covers letters, digits, accents and an apostrophe between letters", () => {
    expect(wordAround("I don't know", 4)).toEqual({ start: 2, end: 7 });
    expect(wordAround("l’arbre vert", 0)).toEqual({ start: 0, end: 7 });
    expect(wordAround("café x", 5)).toEqual({ start: 0, end: 5 });
    expect(wordAround("שלום עולם", 2)).toEqual({ start: 0, end: 4 });
  });

  it("is null between words and stops at a quote that ends a word", () => {
    expect(wordAround("a  b", 2)).toBeNull();
    expect(wordAround("'quoted' x", 3)).toEqual({ start: 1, end: 7 });
  });
});
