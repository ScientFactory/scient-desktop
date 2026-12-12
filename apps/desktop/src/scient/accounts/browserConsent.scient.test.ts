import { it, expect } from "@effect/vitest";
import { Effect } from "effect";
import { authorizeBrowserImport, ConfirmBrowserImport } from "./browserConsent.ts";

it.effect(
  "blocks background imports and requires a new decision for each listed profile and purpose",
  () =>
    Effect.gen(function* () {
      const asks: string[] = [];
      const attempt = (
        directory: string,
        automatic: boolean,
        kind: "sign-ins" | "saved passwords" = "sign-ins",
      ) =>
        authorizeBrowserImport({ browser: "Chrome", directory, kind }, automatic).pipe(
          Effect.provideService(ConfirmBrowserImport, async (scope) => {
            asks.push(scope.kind);
            return asks.length === 1;
          }),
        );
      for (const path of ["../Default", "..", ".", "bad\\path", "a\nb", ""])
        expect(yield* attempt(path, false)).toBe(false);
      expect(yield* attempt("Default", true)).toBe(false);
      expect(yield* attempt("Default", true, "saved passwords")).toBe(false);
      expect(yield* attempt("Default", false)).toBe(true);
      expect(yield* attempt("Default", false)).toBe(false);
      expect(yield* attempt("Default", false, "saved passwords")).toBe(false);
      expect(asks).toEqual(["sign-ins", "sign-ins", "saved passwords"]);
    }),
);
