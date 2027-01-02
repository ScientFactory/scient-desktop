import { latexSourceArgument } from "../latexSourceSyntax";

/** Mathtools uses two passes. The setting in force at the equation decides
 * whether to filter it, but an active reference anywhere can request it. */
export interface EquationFilter {
  readonly referenced: ReadonlySet<string>;
  readonly manual: boolean;
}

export class EquationReferences {
  private readonly keys = new Set<string>();
  settings = { only: false, manual: false };

  configure(options: string) {
    for (const option of options.split(",")) {
      const match = /^\s*(showonlyrefs|showmanualtags)\s*(?:=\s*(true|false)\s*)?$/u.exec(option);
      if (!match) continue;
      const key = match[1] === "showonlyrefs" ? "only" : "manual";
      this.settings = { ...this.settings, [key]: match[2] !== "false" };
    }
  }

  get filter(): EquationFilter | undefined {
    return this.settings.only ? { referenced: this.keys, manual: this.settings.manual } : undefined;
  }

  /** A plain ref doesn't ask mathtools to print a number. noeqref always
   * registers its keys, even outside a showonlyrefs group. */
  read(name: string, source: string, at: number) {
    if (name !== "noeqref" && !(this.settings.only && (name === "eqref" || name === "refeq")))
      return;
    const argument = latexSourceArgument(source, at);
    if (!argument || /[{}\\%#]/u.test(argument.value)) return;
    const keys = name === "noeqref" ? argument.value.split(",") : [argument.value];
    for (const key of keys) this.keys.add(key.trim().replace(/\s+/gu, " "));
  }

  /** Arguments consumed as a unit by the numbering reader, such as a title. */
  readInside(value: string) {
    for (const match of value.matchAll(/\\(noeqref|eqref|refeq)(?![A-Za-z@])|\\[^]/gu))
      if (match[1]) this.read(match[1], value, match.index + match[0].length);
  }
}
