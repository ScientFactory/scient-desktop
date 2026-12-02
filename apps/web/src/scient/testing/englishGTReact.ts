import type * as GTReact from "gt-react";
import type { ReactNode } from "react";

/**
 * English gt-react for unit tests, whose server entry needs a provider: replaces only the
 * context-bound parts, as T3's PullRequestThreadDialog.test.ts does. Use it as
 * `vi.mock("gt-react", async (o) => (await import(…)).englishGTReact(await o()))`.
 */
export function englishGTReact(actual: typeof GTReact): typeof GTReact {
  const { mFallback, msg } = actual;
  type Tag = (strings: TemplateStringsArray, ...holes: never[]) => string | GTReact.Msg;
  const english =
    (tag: Tag) =>
    (strings: TemplateStringsArray, ...holes: never[]) =>
      mFallback(tag(strings, ...holes));
  // v12's gt is a tag, gt`…`, or takes options first, gt({ context })`…`; both render English here.
  const gt = ((first: unknown, ...holes: never[]) =>
    Array.isArray(first)
      ? english(msg as unknown as Tag)(first as unknown as TemplateStringsArray, ...holes)
      : english((msg as unknown as (options: unknown) => Tag)(first))) as unknown as ReturnType<
    typeof GTReact.useGT
  >;
  const passThrough = ({ children }: { readonly children?: ReactNode }) => children;
  return {
    ...actual,
    useGT: () => gt,
    useMessages: () => mFallback as ReturnType<typeof GTReact.useMessages>,
    useLocale: () => "en",
    T: passThrough as typeof GTReact.T,
    Var: passThrough as typeof GTReact.Var,
  };
}
