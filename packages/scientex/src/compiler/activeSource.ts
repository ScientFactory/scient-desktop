import { latexDefinitionEnd, latexDefinitionSites } from "@scientfactory/scient-document/latex";
import { latexOpensConditional } from "../latexDocumentOwnCommands";
import { latexSourceArgument, latexSourceCommands, maskLatexSource } from "../latexSourceSyntax";

/** A run of kept text and the source it came from. */
export interface SourceSlice {
  readonly at: number;
  readonly from: number;
  readonly length: number;
}

/** A word that names a command or environment as text: `{blind}`, `=blind`, `\csname blindtrue`. */
const NAMED = /[{,=]\s*([A-Za-z@]+\*?)(?=\s*[,}])|\\csname\s*([A-Za-z@]+)/gu;
/** Commands whose argument is a name of another kind, never a flag to set. */
const NAMES_OTHER = /^(?:begin|end|documentclass|usepackage|RequirePackage|label)$/u;
/** Commands after which TeX still runs the next one: they read no argument there. */
const READS_NOTHING =
  /^(?:if[A-Za-z@]*|else|fi|[A-Za-z@]+(?:true|false)|global|relax|par|makeatletter|makeatother)$/u;
/** Commands that change what the next one means. */
const CHANGES_NEXT =
  /^(?:unless|expandafter|noexpand|string|meaning|show|aftergroup|afterassignment|futurelet)$/u;
// A package, a computed name and a call to a user macro can all change a
// flag without spelling its name. Only carry its value across known inert
// statements. A subsequent explicit switch can establish the value again.
const INERT = /^(?:relax|par|makeatletter|makeatother|global|label)$/u;
const COPY = /\s*\\(?:[A-Za-z@]+|[^])\s*=?\s*(?:\\(?:[A-Za-z@]+|[^])|[^])/uy;
/** A definition read no further than its name, so its body is the next command. */
const NAME_ONLY = /^\s*\*?\s*(?:\{[^{}]*\}|\\(?:[A-Za-z@]+|[^]))\s*(?:\[[^[\]]*\]\s*)*$/u;
const NEXT_COMMAND = /\s*\\(?:[A-Za-z@]+|[^])/uy;
const SWITCH = /^(.+)(true|false)$/u;
/** The flag that `\iffoo`, `\footrue` or `\foofalse` belongs to. */
const flagOf = (name: string) => /^if(.+)$/u.exec(name)?.[1] ?? SWITCH.exec(name)?.[1];

interface Branch {
  readonly known: boolean;
  /** Whether this or an enclosing condition is unknown. */
  readonly undecided: boolean;
  active: boolean;
  readonly otherwise: boolean;
  /** How many groups were open: a branch must close where it opened. */
  readonly groups: number;
}

/**
 * The source with each `\newif` condition replaced by the branch it certainly selects, read once
 * in TeX's order. Anything but a plain `\footrue` that names a flag makes it unknown from there
 * on. Undefined when what `matters` may not run: under an unknown condition or environment.
 */
export function activeSource(
  source: string,
  matters: (name: string, to: number) => boolean,
  environments: ReadonlySet<string>,
): { readonly text: string; readonly slices: readonly SourceSlice[] } | undefined {
  const slices: SourceSlice[] = [];
  let text = "";
  let start = 0;
  const keep = (to: number) => {
    slices.push({ at: text.length, from: start, length: to - start });
    text += source.slice(start, to);
  };
  const commands = /\\if|\\begin\s*(?!\{document\})/u.test(source)
    ? latexSourceCommands(source)
    : [];
  const clean = commands.length ? maskLatexSource(source, { literals: true }) : "";

  // Every place that may change a name without running its switch directly, in source order.
  const changes = commands.length
    ? [
        ...latexDefinitionSites(clean).flatMap(({ name, index }) => {
          const changed = environments.has(name) ? name : flagOf(name);
          return changed ? [{ name: changed, at: index, named: false }] : [];
        }),
        ...Array.from(clean.matchAll(NAMED), ({ 1: listed, 2: built, index }) => {
          const word = (listed ?? built)!;
          return { name: flagOf(word) ?? word, at: index, named: true };
        }).filter(({ name }) => name !== "true" && name !== "false"),
      ].sort((left, right) => left.at - right.at)
    : [];
  let change = 0;
  /** Names whose value or meaning is no longer certain. */
  const doubtful = new Set<string>();
  const flags = new Map<string, { readonly value: boolean; readonly generation: number }>();
  let generation = 0;
  let deferred = false;
  const valueOf = (flag: string) => {
    if (doubtful.has(flag)) return;
    if (flag === "true" || flag === "false") return flag === "true";
    const set = flags.get(flag);
    return set?.generation === generation ? set.value : undefined;
  };
  // `\def\ifb{fb}` names a command, and calling it opens nothing.
  const plain = new Set<string>();
  const branches: Branch[] = [];
  const groups: { readonly name: string; readonly trusted: boolean }[] = [];
  let untrusted = 0;
  let previous = { name: "", to: 0 };
  let definition = 0;

  for (const { name, depth, from, to } of commands) {
    // The lexer also reports the command that opens verbatim text. TeX reads it as characters.
    if (clean[from] !== "\\") continue;
    const branch = branches.at(-1);
    const active = branch?.active ?? true;
    const undecided = branch?.undecided ?? false;
    for (; changes[change] && changes[change]!.at < from; change++)
      if (active && !(changes[change]!.named && NAMES_OTHER.test(previous.name)))
        doubtful.add(changes[change]!.name);
    const before = clean.slice(previous.to, from).trim() ? "" : previous.name;
    previous = { name, to };

    if (depth < 0) return;
    const [, flag, value] = SWITCH.exec(name) ?? [];
    if (depth || from < definition) {
      if (name === "begin" && /^\s*\{document\}/u.test(clean.slice(to, to + 32))) return;
      if (active && flag) doubtful.add(flag);
      if (active && before === "newif") doubtful.add(name.slice(2));
      continue;
    }

    const certain = active && !undecided && !groups.length;
    if (before === "newif") {
      if (!name.startsWith("if")) return;
      if (certain) flags.set(name.slice(2), { value: false, generation });
      else if (active) doubtful.add(name.slice(2));
      continue;
    }
    if (name === "newif") continue;
    if (name === "let") {
      COPY.lastIndex = to;
      if (COPY.test(clean)) definition = COPY.lastIndex;
      continue;
    }
    const defined = latexDefinitionEnd(source, to, name);
    if (defined > to) {
      definition = defined;
      const body = clean.slice(to, defined);
      if (NAME_ONLY.test(body)) {
        NEXT_COMMAND.lastIndex = defined;
        if (NEXT_COMMAND.test(clean)) definition = NEXT_COMMAND.lastIndex;
      }
      const own = /^\*?\s*\{?\s*\\(if[A-Za-z@]*)/u.exec(body);
      if (certain && own && !body.slice(own[0].length).includes("\\if")) plain.add(own[1]!);
      continue;
    }
    if (flag && flags.has(flag)) {
      if (certain && (!before || READS_NOTHING.test(before)))
        flags.set(flag, { value: value === "true", generation });
      else if (active) doubtful.add(flag);
      continue;
    }
    if (/^(?:begin|end)(?:group)?$|^[be]group$/u.test(name)) {
      if (!active) continue;
      const group =
        name === "begin" || name === "end" ? latexSourceArgument(source, to)?.value.trim() : "";
      if (group === "document") {
        if (deferred) generation++;
        continue;
      }
      if (name.startsWith("b")) {
        const trusted =
          group !== undefined && (!group || (environments.has(group) && !doubtful.has(group)));
        groups.push({ name: group ?? "", trusted });
        if (!trusted) untrusted++;
      } else {
        const open = groups.pop();
        if (!open || open.name !== (group ?? "")) return;
        if (!open.trusted) untrusted--;
      }
      continue;
    }

    if (!plain.has(name) && latexOpensConditional(name, source, to, () => source)) {
      const test = CHANGES_NEXT.test(before) ? undefined : valueOf(name.slice(2));
      const known = test !== undefined;
      branches.push({
        known,
        undecided: undecided || !known,
        active: active && test !== false,
        otherwise: active && test !== true,
        groups: groups.length,
      });
      if (!known) continue;
    } else if (name === "else" || name === "fi") {
      if (!branch || branch.groups !== groups.length) return;
      if (name === "fi") branches.pop();
      else branch.active = branch.otherwise;
      if (!branch.known) continue;
    } else {
      if (!active) continue;
      if (matters(name, to)) {
        if (undecided || untrusted) return;
      } else if (name === "AtBeginDocument") deferred = true;
      else if (flags.size && !INERT.test(name) && before !== "ifdefined") generation++;
      continue;
    }
    if (active) {
      keep(from);
      text += "\n";
    }
    start = to;
  }
  if (branches.length) return;
  keep(source.length);
  return { text, slices };
}
