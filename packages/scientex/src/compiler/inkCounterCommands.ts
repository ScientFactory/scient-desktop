import { latexSourceArgument } from "../latexSourceSyntax";

export type CounterChange = {
  /** Written in an argument of a command Visual does not know, so LaTeX may never run it. */
  readonly grouped: boolean;
} & (
  | {
      readonly kind: "set" | "add";
      readonly name: string;
      /** Undefined when it is not a literal number. */
      readonly value: number | undefined;
      /** The counter whose value it reads, as in `\setcounter{equation}{\value{saved}}`. */
      readonly from?: string | undefined;
    }
  /** `labels` when a `\label` after it names this counter. */
  | { readonly kind: "step"; readonly name: string; readonly labels: boolean }
  /** `\newcounter`, with the counter that restarts it. */
  | { readonly kind: "new"; readonly name: string; readonly within: string | undefined }
  | {
      readonly kind: "format";
      readonly name: string;
      readonly value: string;
      /** `\gdef` outlives the group it stands in. */
      readonly global: boolean;
    }
  | {
      readonly kind: "within";
      readonly name: string;
      readonly parent: string;
      /** `\counterwithout` takes the parent away. */
      readonly removes: boolean;
      readonly prints: boolean;
      /** The command that prints the counter, as in `\numberwithin[\alph]{…}{…}`. */
      readonly style: string;
    }
  /** memoir's `\setsecnumdepth`, and `\maxsecnumdepth` that `\mainmatter` returns to. */
  | { readonly kind: "depth"; readonly value: number | undefined; readonly lasting: boolean }
  /** Something here may have changed the counter in a way Visual cannot follow. */
  | { readonly kind: "uncertain"; readonly name: string }
  /** A group opens or ends. Counters are global, but formats end with their group. */
  | { readonly kind: "scope"; readonly open: boolean; readonly of: string }
  /** A condition Visual cannot decide. What its branches count alike is still known after it. */
  | { readonly kind: "condition"; readonly at: "if" | "else" | "fi" }
);

export const COUNTER_COMMANDS = new Set(
  (
    "setcounter addtocounter stepcounter refstepcounter newcounter numberwithin counterwithin " +
    "counterwithout @addtoreset @removefromreset"
  ).split(" "),
);

/** Parse a single operation the same way in running text and in a displayed formula. */
export function counterCommandAt(
  source: string,
  command: string,
  after: number,
  grouped: boolean,
  starred = false,
): { end: number; change: CounterChange } | undefined {
  const option = latexSourceArgument(source, after, "[", "]");
  const counter = latexSourceArgument(source, option?.end ?? after);
  if (!counter) return;
  const name = counter.value.trim();
  if (command.endsWith("stepcounter"))
    return {
      end: counter.end,
      change: { kind: "step", name, labels: command === "refstepcounter", grouped },
    };
  if (command === "newcounter") {
    const within = latexSourceArgument(source, counter.end, "[", "]");
    return {
      end: within?.end ?? counter.end,
      change: { kind: "new", name, within: within?.value.trim(), grouped },
    };
  }
  const second = latexSourceArgument(source, counter.end);
  if (!second) return;
  const written = second.value.trim();
  const change: CounterChange = command.endsWith("counter")
    ? {
        kind: command === "setcounter" ? "set" : "add",
        name,
        value: /^[+-]?\d{1,9}$/u.test(written) ? Number(written) : undefined,
        from: /^\\value\s*\{\s*([A-Za-z@]+)\s*\}$/u.exec(written)?.[1],
        grouped,
      }
    : {
        kind: "within",
        name,
        parent: written,
        removes: command === "counterwithout" || command === "@removefromreset",
        prints: !command.startsWith("@") && !starred,
        style: option?.value.trim() || "\\arabic",
        grouped,
      };
  return { end: second.end, change };
}
