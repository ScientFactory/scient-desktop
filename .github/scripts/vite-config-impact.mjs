// SCIENT-FORK:START — zero-dependency, fail-closed classifier for apps/server/vite.config.ts diffs.
// Returns "none" only for comment-only or pure static-literal `pack`/`run` edits; anything else
// (including any `test` or `setupFiles` edit, executable expression, or ASI break) returns "all".

const STATIC_LITERALS = new Set(["true", "false", "null"]);
const isLineTerminator = (ch) => ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
const FOUR_CHAR_PUNCT = new Set([">>>="]);
const THREE_CHAR_PUNCT = new Set([
  "...",
  "===",
  "!==",
  ">>>",
  "<<=",
  ">>=",
  "**=",
  "&&=",
  "||=",
  "??=",
]);
const TWO_CHAR_PUNCT = new Set([
  "=>",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "??",
  "?.",
  "++",
  "--",
  "**",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
]);

/**
 * Minimal JS/TS tokenizer that preserves strings, numbers, identifiers, maximal-munch
 * punctuators, and records whether any ECMAScript line terminator (`\n`, `\r`, U+2028, U+2029)
 * preceded each token. Rejects regex literals, template `${}` interpolations, and non-ASCII
 * tokens outside strings/comments (returns null).
 */
function tokenize(source) {
  if (typeof source !== "string") return null;
  const tokens = [];
  let i = 0;
  const n = source.length;
  let hadNewline = false;

  while (i < n) {
    const ch = source[i];
    if (isLineTerminator(ch)) {
      hadNewline = true;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v") {
      i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < n && !isLineTerminator(source[i])) i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
        if (isLineTerminator(source[i])) hadNewline = true;
        if (source[i] === "*" && source[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      let value = "";
      let closed = false;
      while (j < n) {
        const c = source[j];
        if (c === "\\") {
          if (j + 1 >= n) return null;
          value += c + source[j + 1];
          j += 2;
          continue;
        }
        if (isLineTerminator(c)) return null;
        if (c === quote) {
          closed = true;
          j++;
          break;
        }
        value += c;
        j++;
      }
      if (!closed) return null;
      tokens.push({ type: "string", raw: source.slice(i, j), value, hadNewline });
      hadNewline = false;
      i = j;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const c = source[j];
        if (c === "\\") {
          if (j + 1 >= n) return null;
          j += 2;
          continue;
        }
        if (c === "$" && source[j + 1] === "{") {
          // Template interpolation can run arbitrary expressions; fail closed.
          return null;
        }
        if (c === "`") {
          closed = true;
          j++;
          break;
        }
        j++;
      }
      if (!closed) return null;
      tokens.push({
        type: "string",
        raw: source.slice(i, j),
        value: source.slice(i + 1, j - 1),
        hadNewline,
      });
      hadNewline = false;
      i = j;
      continue;
    }
    if (ch === "/") {
      // Division or regex literal: fail closed rather than risking mis-lexing a regex.
      return null;
    }
    if (ch.charCodeAt(0) > 0x7f) {
      // Non-ASCII whitespace or identifier outside strings/comments: fail closed.
      return null;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(source[j])) j++;
      const raw = source.slice(i, j);
      tokens.push({ type: "ident", raw, hadNewline });
      hadNewline = false;
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObBn._]/.test(source[j])) j++;
      tokens.push({ type: "number", raw: source.slice(i, j), hadNewline });
      hadNewline = false;
      i = j;
      continue;
    }
    const four = source.slice(i, i + 4);
    if (FOUR_CHAR_PUNCT.has(four)) {
      tokens.push({ type: "punct", raw: four, hadNewline });
      hadNewline = false;
      i += 4;
      continue;
    }
    const three = source.slice(i, i + 3);
    if (THREE_CHAR_PUNCT.has(three)) {
      tokens.push({ type: "punct", raw: three, hadNewline });
      hadNewline = false;
      i += 3;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (TWO_CHAR_PUNCT.has(two)) {
      tokens.push({ type: "punct", raw: two, hadNewline });
      hadNewline = false;
      i += 2;
      continue;
    }
    tokens.push({ type: "punct", raw: ch, hadNewline });
    hadNewline = false;
    i++;
  }
  return tokens;
}

function tokenSequenceEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].type !== b[i].type || a[i].raw !== b[i].raw) return false;
    // Preserve every internal line-terminator boundary so ASI/newline-sensitive constructs
    // (`return\n`, `async\nfunction`, `x\n++`, `(x)\n=>`, etc.) never compare equal.
    if (i > 0 && a[i].hadNewline !== b[i].hadNewline) return false;
  }
  return true;
}

function findMatching(tokens, openIndex) {
  const open = tokens[openIndex]?.raw;
  const close = open === "{" ? "}" : open === "[" ? "]" : open === "(" ? ")" : null;
  if (!close) return -1;
  let depth = 0;
  for (let i = openIndex; i < tokens.length; i++) {
    if (tokens[i].raw === open) depth++;
    else if (tokens[i].raw === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Parse a top-level `{ key: value, ... }` object literal into `Map<key, { start, end, tokens }>`.
 * Returns null if the object contains spreads, computed keys, shorthands, methods, or duplicates.
 */
function parseStaticObjectProps(tokens, openBraceIndex, closeBraceIndex) {
  const props = new Map();
  let i = openBraceIndex + 1;
  while (i < closeBraceIndex) {
    const keyTok = tokens[i];
    if (!keyTok || (keyTok.type !== "ident" && keyTok.type !== "string")) return null;
    const key = keyTok.type === "string" ? keyTok.value : keyTok.raw;
    if (props.has(key)) return null;
    if (tokens[i + 1]?.raw !== ":") return null;
    const valueStart = i + 2;
    let depth = 0;
    let j = valueStart;
    while (j < closeBraceIndex) {
      const raw = tokens[j].raw;
      if (raw === "{" || raw === "[" || raw === "(") depth++;
      else if (raw === "}" || raw === "]" || raw === ")") {
        depth--;
        if (depth < 0) return null;
      } else if (raw === "," && depth === 0) {
        break;
      }
      j++;
    }
    if (depth !== 0 || j === valueStart) return null;
    props.set(key, {
      start: valueStart,
      end: j,
      tokens: tokens.slice(valueStart, j),
    });
    i = j < closeBraceIndex && tokens[j].raw === "," ? j + 1 : j;
  }
  return props;
}

/**
 * Verify that a token slice is pure static JSON-like data (strings, numbers, booleans, null,
 * arrays, plain objects with static string/ident keys — zero executable expressions, function
 * calls, variable references, operators, or spreads).
 */
function isPureStaticData(tokens) {
  let index = 0;

  function parseValue() {
    const tok = tokens[index];
    if (!tok) return false;
    if (tok.type === "string" || tok.type === "number") {
      index++;
      return true;
    }
    if (tok.type === "ident" && STATIC_LITERALS.has(tok.raw)) {
      index++;
      return true;
    }
    if (tok.raw === "-") {
      const next = tokens[index + 1];
      if (!next || next.type !== "number") return false;
      index += 2;
      return true;
    }
    if (tok.raw === "[") {
      index++;
      while (index < tokens.length && tokens[index].raw !== "]") {
        if (!parseValue()) return false;
        if (tokens[index]?.raw === ",") {
          index++;
          if (tokens[index]?.raw === "]") break;
        } else if (tokens[index]?.raw !== "]") {
          return false;
        }
      }
      if (tokens[index]?.raw !== "]") return false;
      index++;
      return true;
    }
    if (tok.raw === "{") {
      index++;
      while (index < tokens.length && tokens[index].raw !== "}") {
        const keyTok = tokens[index];
        if (!keyTok || (keyTok.type !== "ident" && keyTok.type !== "string")) return false;
        if (tokens[index + 1]?.raw !== ":") return false;
        index += 2;
        if (!parseValue()) return false;
        if (tokens[index]?.raw === ",") {
          index++;
          if (tokens[index]?.raw === "}") break;
        } else if (tokens[index]?.raw !== "}") {
          return false;
        }
      }
      if (tokens[index]?.raw !== "}") return false;
      index++;
      return true;
    }
    return false;
  }

  return parseValue() && index === tokens.length;
}

function locateDefineConfigObject(tokens) {
  let found = null;
  for (let i = 0; i + 4 < tokens.length; i++) {
    if (
      tokens[i].raw === "export" &&
      tokens[i + 1].raw === "default" &&
      tokens[i + 2].raw === "defineConfig" &&
      tokens[i + 3].raw === "(" &&
      tokens[i + 4].raw === "{"
    ) {
      const openParen = i + 3;
      const closeParen = findMatching(tokens, openParen);
      const openBrace = i + 4;
      const closeBrace = findMatching(tokens, openBrace);
      if (closeParen === -1 || closeBrace === -1 || closeBrace !== closeParen - 1) return null;
      if (found !== null) return null;
      found = { openBrace, closeBrace };
    }
  }
  return found;
}

const INERT_STATIC_CONFIG_SECTIONS = new Set(["pack", "run"]);

export function classifyServerViteConfigDiff(baseSource, headSource) {
  if (typeof baseSource !== "string" || typeof headSource !== "string") return "all";
  if (baseSource === headSource) return "none";

  const baseTokens = tokenize(baseSource);
  const headTokens = tokenize(headSource);
  if (!baseTokens || !headTokens) return "all";

  if (tokenSequenceEqual(baseTokens, headTokens)) return "none";

  const baseLoc = locateDefineConfigObject(baseTokens);
  const headLoc = locateDefineConfigObject(headTokens);
  if (!baseLoc || !headLoc) return "all";

  // Everything outside `export default defineConfig({ ... })` must be identical.
  if (
    !tokenSequenceEqual(
      baseTokens.slice(0, baseLoc.openBrace),
      headTokens.slice(0, headLoc.openBrace),
    ) ||
    !tokenSequenceEqual(
      baseTokens.slice(baseLoc.closeBrace + 1),
      headTokens.slice(headLoc.closeBrace + 1),
    )
  ) {
    return "all";
  }

  const baseProps = parseStaticObjectProps(baseTokens, baseLoc.openBrace, baseLoc.closeBrace);
  const headProps = parseStaticObjectProps(headTokens, headLoc.openBrace, headLoc.closeBrace);
  if (!baseProps || !headProps) return "all";

  const allKeys = new Set([...baseProps.keys(), ...headProps.keys()]);
  for (const key of allKeys) {
    const baseProp = baseProps.get(key);
    const headProp = headProps.get(key);
    if (baseProp && headProp && tokenSequenceEqual(baseProp.tokens, headProp.tokens)) continue;

    // Only pure static-literal changes inside `pack` or `run` can be proven inert for `vp test run`.
    if (!INERT_STATIC_CONFIG_SECTIONS.has(key)) return "all";
    if (baseProp && !isPureStaticData(baseProp.tokens)) return "all";
    if (headProp && !isPureStaticData(headProp.tokens)) return "all";
  }

  return "none";
}
// SCIENT-FORK:END
