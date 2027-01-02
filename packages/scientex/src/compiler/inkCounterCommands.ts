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
  | {
      readonly kind: "new";
      readonly name: string;
      readonly within: string | undefined;
      /** The float package takes a trailing parent. Newfloat defaults to the chapter if any. */
      readonly float?: "float" | "newfloat";
    }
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
  /** What captions in the innermost group step. LaTeX keeps the name in `\@captype`. */
  | { readonly kind: "captions"; readonly name: string }
  /** A group opens or ends. Counters are global, but formats end with their group. */
  | { readonly kind: "scope"; readonly open: boolean; readonly of: string }
  /** A condition Visual cannot decide. What its branches count alike is still known after it. */
  | { readonly kind: "condition"; readonly at: "if" | "else" | "fi" }
);

export const COUNTER_COMMANDS = new Set(
  (
    "setcounter addtocounter stepcounter refstepcounter newcounter numberwithin counterwithin " +
    "counterwithout @addtoreset @removefromreset newfloat DeclareFloatingEnvironment DeclareCaptionType"
  ).split(" "),
);

/** A command that takes a caption's number. */
export interface NumberedCaption {
  /** The counter it names itself, as `\captionof{table}` does. */
  readonly name: string | undefined;
  /** A panel's caption, as `\subcaption` prints. */
  readonly panel: boolean;
  readonly starred: boolean;
  /** The labels inside its text. */
  readonly labels: readonly string[];
}
export const CAPTION_COMMANDS = new Set(
  (
    "caption captionabove captionbelow captionof captionbox subcaption subcaptionbox " +
    "phantomcaption phantomsubcaption tablecaption topcaption bottomcaption tbl"
  ).split(" "),
);

/** The caption whose command ends at `after`. Undefined where a source only names the command. */
export function captionCommandAt(
  source: string,
  command: string,
  after: number,
): { end: number; text: string; name: string | undefined } | undefined {
  if (command.startsWith("phantom")) return { end: after, text: "", name: undefined };
  const kind = command === "captionof" ? latexSourceArgument(source, after) : undefined;
  const from = kind?.end ?? after;
  const short = latexSourceArgument(source, from, "[", "]");
  const text = latexSourceArgument(source, short?.end ?? from);
  if (!text) return;
  // Long tables and the journals' own commands name no kind.
  const name = kind?.value.trim() ?? (/^(?:t|bott)/u.test(command) ? "table" : undefined);
  return { end: text.end, text: text.value, name };
}

/** What captions in an environment step. `sub` stands for the panels of the float around it. */
export function captionCounter(env: string): string | undefined {
  const float = /^(?:wrap|sideways|floating|margin|SC)?(figure|table)\*?$/u.exec(env)?.[1];
  if (float) return float;
  if (/^(?:longtab(?:le|u)|xltabular|(?:long)?deluxetable)\*?$/u.test(env)) return "table";
  if (/^sub(?:figure|table|caption(?:block|group))\*?$/u.test(env)) return "sub";
  return /^(algorithm(?:2e)?|listing)\*?$/u.exec(env)?.[1];
}

/** The kind that a reference names. Two packages use different counters for algorithms. */
export function captionKind(counter = "") {
  if (counter === "algorithm" || counter === "algocf") return "algorithm";
  return /^(?:sub)?(figure|table)$/u.exec(counter)?.[1];
}
/** These take a table's number as they open, and every caption inside prints that one. */
export const LONG_TABLE = /^(?:longtab(?:le|u)|xltabular)$/u;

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
  if (command === "newfloat") {
    const placement = latexSourceArgument(source, counter.end);
    const extension = placement && latexSourceArgument(source, placement.end);
    if (!extension) return;
    const parent = latexSourceArgument(source, extension.end, "[", "]");
    return {
      end: parent?.end ?? extension.end,
      change: { kind: "new", name, within: parent?.value.trim(), float: "float", grouped },
    };
  }
  if (command === "DeclareFloatingEnvironment" || command === "DeclareCaptionType") {
    const within = /(?:^|,)\s*within\s*=\s*\{?\s*([A-Za-z]+)/u.exec(option?.value ?? "")?.[1];
    return {
      end: counter.end,
      change: { kind: "new", name, within, float: "newfloat", grouped },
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
