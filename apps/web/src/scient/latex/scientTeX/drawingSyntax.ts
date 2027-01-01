import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";

// Flatten only complete, non-nested graph scopes. Use the last explicit
// numbered overlay for a static preview, leaving the original TikZ untouched.
export function graphScopes(input: string) {
  const body = maskLatexSource(input);
  let result = "";
  let at = 0;
  for (const scope of body.matchAll(/\\begin\{scope\}([\s\S]*?)\\end\{scope\}/gu)) {
    if (body.slice(at, scope.index).trim()) return;
    at = scope.index + scope[0].length;
    let content = scope[1]!.trim();
    const options = latexSourceArgument(content, 0, "[", "]");
    if (options) content = content.slice(options.end).trim();
    const style = options?.value ?? "";
    if (
      style
        .replace(/(?:every (?:node|edge)\/\.style|>)\s*=\s*\{[^{}]*\}/gu, "")
        .replace(/[,\s]/gu, "")
    )
      return;
    const defaults = /every node\/\.style\s*=\s*\{([^{}]*)\}/u.exec(style)?.[1] ?? "";
    if (/\\|(?:shift|rotate|scale|transform)/u.test(defaults)) return;
    if (content.startsWith("\\onslide")) {
      let last = 0,
        selected = "";
      while (content) {
        const marker = /^\\onslide<(\d+)>/u.exec(content);
        if (!marker || Number(marker[1]) <= last) return;
        const group = latexSourceArgument(content, marker[0].length);
        if (!group) return;
        last = Number(marker[1]);
        selected = group.value;
        content = content.slice(group.end).trim();
      }
      content = selected;
    }
    // Bound expansion even when an unusually long style is shared by many nodes.
    if (defaults.length > 256 || content.split(";").length > 193) return;
    result += content
      .replace(
        /\\node\s*(?:\[([^\]]*)\])?/gu,
        (_, opts = "") => "\\node[" + opts + "," + defaults + "]",
      )
      .replace(/\{\\(?:Large|large|small)\s+/gu, "{")
      .replace(/,\s*>=\{Stealth\[[\w!]+\]\}/gu, "")
      .replace(
        /\\path\s*\[([^\]]*\bdraw=[^\]]*)\]\s*\(([\w-]+)\)\s+edge\s+(?:node\s*\{\}\s*)?\(([\w-]+)\)/gu,
        "\\draw[$1] ($2) -- ($3)",
      );
    if (result.length > 16384) return;
  }
  if (!body.slice(at).trim()) return result;
}

// A sketch never invokes TeX. Only literal coordinates, labels and a bounded
// list of substitutions can become SVG primitives. Decline the whole drawing
// if any command falls outside this subset.
export function expandList(body: string) {
  if (!body.includes("\\foreach")) return body;
  const loop =
    /\\foreach\s+((?:\\[a-zA-Z]+\/)*\\[a-zA-Z]+)\s+in\s*\{([^{}]+)\}\s*\{([\s\S]*)\}\s*$/u.exec(
      body,
    );
  if (!loop || loop[3]!.includes("\\foreach")) return;
  const keys = loop[1]!.split("/");
  const rows = loop[2]!.split(",");
  if (keys.length > 8 || rows.length > 48 || rows.length * loop[3]!.length > 16000) return;
  let result = body.slice(0, loop.index);
  for (const row of rows) {
    const values = row.trim().split("/");
    if (values.length !== keys.length || values.some((v) => !/^[-.\w]{1,20}$/u.test(v))) return;
    result += loop[3]!.replace(/\\[a-zA-Z]+/gu, (key) => values[keys.indexOf(key)] ?? key);
  }
  return result;
}
export function scalar(value: string) {
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))([+-](?:\d+(?:\.\d*)?|\.\d+))?$/u.exec(value.trim());
  return m ? Number(m[1]) + Number(m[2] ?? 0) : NaN;
}
