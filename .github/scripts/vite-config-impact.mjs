// SCIENT-FORK:START — zero-dependency, fail-closed classifier for apps/server/vite.config.ts diffs.

/**
 * Tokenize JS/TS source, discarding comments and whitespace.
 * Handles single/double strings, template literals (including nested `${...}`),
 * line comments, and block comments. Returns null on unterminated strings/comments
 * or regex-literal ambiguity so callers fail closed.
 */
function tokenize(source) {
  if (typeof source !== "string") return null;
  const tokens = [];
  const n = source.length;
  let i = 0;

  // Stack tracks template literal `${` brace nesting depth.
  const templateBraceDepth = [];

  const readTemplateChunk = (startQuote) => {
    const start = i;
    i++; // consume ` or }
    while (i < n) {
      const ch = source[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        return {
          kind: startQuote === "`" ? "string" : "template-tail",
          text: source.slice(start, i),
        };
      }
      if (ch === "$" && source[i + 1] === "{") {
        i += 2;
        templateBraceDepth.push(0);
        return { kind: "template-head", text: source.slice(start, i) };
      }
      i++;
    }
    return null;
  };

  while (i < n) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    // Line comment
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    // Block comment
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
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
    // String literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i++;
      let closed = false;
      while (i < n) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          closed = true;
          break;
        }
        if (source[i] === "\n") return null;
        i++;
      }
      if (!closed) return null;
      tokens.push({ kind: "string", text: source.slice(start, i) });
      continue;
    }
    // Template literal
    if (ch === "`") {
      const tok = readTemplateChunk("`");
      if (!tok) return null;
      tokens.push(tok);
      continue;
    }
    // Regex literal heuristic: `/` after an operator/punctuator/keyword where division is invalid
    if (ch === "/") {
      const prev = tokens[tokens.length - 1];
      const canBeRegex =
        !prev ||
        (prev.kind === "punct" && !["}", ")", "]"].includes(prev.text)) ||
        (prev.kind === "ident" &&
          ["return", "case", "throw", "in", "of", "typeof", "void"].includes(prev.text));
      if (canBeRegex) {
        const start = i++;
        let inClass = false;
        let closed = false;
        while (i < n) {
          const c = source[i];
          if (c === "\\") {
            i += 2;
            continue;
          }
          if (c === "\n") return null;
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) {
            i++;
            while (i < n && /[a-z]/i.test(source[i])) i++;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) return null;
        tokens.push({ kind: "regex", text: source.slice(start, i) });
        continue;
      }
    }
    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i++;
      while (i < n && /[A-Za-z0-9_$]/.test(source[i])) i++;
      tokens.push({ kind: "ident", text: source.slice(start, i) });
      continue;
    }
    // Numbers
    if (/[0-9]/.test(ch)) {
      const start = i++;
      while (i < n && /[0-9A-Za-z_.]/.test(source[i])) i++;
      tokens.push({ kind: "number", text: source.slice(start, i) });
      continue;
    }
    // Braces inside template interpolation
    if (ch === "{" && templateBraceDepth.length > 0) {
      templateBraceDepth[templateBraceDepth.length - 1]++;
      tokens.push({ kind: "punct", text: "{" });
      i++;
      continue;
    }
    if (ch === "}" && templateBraceDepth.length > 0) {
      if (templateBraceDepth[templateBraceDepth.length - 1] === 0) {
        templateBraceDepth.pop();
        const tok = readTemplateChunk("}");
        if (!tok) return null;
        tokens.push(tok);
        continue;
      }
      templateBraceDepth[templateBraceDepth.length - 1]--;
      tokens.push({ kind: "punct", text: "}" });
      i++;
      continue;
    }
    // Multi-char spread `...`
    if (ch === "." && source[i + 1] === "." && source[i + 2] === ".") {
      tokens.push({ kind: "punct", text: "..." });
      i += 3;
      continue;
    }
    tokens.push({ kind: "punct", text: ch });
    i++;
  }
  return templateBraceDepth.length === 0 ? tokens : null;
}

/** Find matching closing delimiter index (`}`, `)`, `]`) for `tokens[openIndex]`. */
function findMatching(tokens, openIndex) {
  const open = tokens[openIndex]?.text;
  const close = open === "{" ? "}" : open === "(" ? ")" : open === "[" ? "]" : null;
  if (!close) return -1;
  let depth = 0;
  for (let i = openIndex; i < tokens.length; i++) {
    if (tokens[i].kind === "punct") {
      if (tokens[i].text === open) depth++;
      else if (tokens[i].text === close) {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return -1;
}

/**
 * Parse an object literal `{ k1: v1, k2: v2, ... }` into a Map<key, tokenSlice>.
 * Returns null if the object contains spreads, computed keys, shorthand methods, or parse errors.
 */
function parseStaticObjectProperties(tokens, openBrace, closeBrace) {
  const props = new Map();
  let i = openBrace + 1;
  while (i < closeBrace) {
    if (tokens[i].kind === "punct" && tokens[i].text === ",") {
      i++;
      continue;
    }
    if (tokens[i].kind === "punct" && tokens[i].text === "...") return null;
    let key;
    if (tokens[i].kind === "ident") {
      key = tokens[i].text;
    } else if (tokens[i].kind === "string") {
      key = tokens[i].text.slice(1, -1);
    } else {
      return null;
    }
    if (i + 1 >= closeBrace || tokens[i + 1].kind !== "punct" || tokens[i + 1].text !== ":") {
      return null;
    }
    const valueStart = i + 2;
    let j = valueStart;
    let depth = 0;
    while (j < closeBrace) {
      const t = tokens[j];
      if (t.kind === "punct") {
        if (t.text === "{" || t.text === "(" || t.text === "[") depth++;
        else if (t.text === "}" || t.text === ")" || t.text === "]") depth--;
        else if (t.text === "," && depth === 0) break;
      }
      j++;
    }
    if (depth !== 0 || j === valueStart || props.has(key)) return null;
    props.set(key, tokens.slice(valueStart, j));
    i = j + 1;
  }
  return props;
}

function serializeTokens(tokens) {
  return tokens.map((t) => `${t.kind}:${t.text}`).join("\0");
}

function isStaticStringArray(tokens) {
  if (tokens.length < 2) return false;
  if (tokens[0].kind !== "punct" || tokens[0].text !== "[") return false;
  if (tokens[tokens.length - 1].kind !== "punct" || tokens[tokens.length - 1].text !== "]") {
    return false;
  }
  let expectItem = true;
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i];
    if (expectItem) {
      if (t.kind !== "string") return false;
      expectItem = false;
    } else {
      if (t.kind !== "punct" || t.text !== ",") return false;
      expectItem = true;
    }
  }
  return true;
}

function extractDefineConfig(tokens) {
  let matchIndex = -1;
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (
      tokens[i].kind === "ident" &&
      tokens[i].text === "defineConfig" &&
      tokens[i + 1].kind === "punct" &&
      tokens[i + 1].text === "(" &&
      tokens[i + 2].kind === "punct" &&
      tokens[i + 2].text === "{"
    ) {
      if (matchIndex !== -1) return null; // Multiple defineConfig calls: fail closed.
      matchIndex = i;
    }
  }
  if (matchIndex === -1) return null;
  const openParen = matchIndex + 1;
  const closeParen = findMatching(tokens, openParen);
  const openBrace = matchIndex + 2;
  const closeBrace = findMatching(tokens, openBrace);
  if (closeParen === -1 || closeBrace === -1 || closeBrace + 1 !== closeParen) return null;
  const props = parseStaticObjectProperties(tokens, openBrace, closeBrace);
  if (!props) return null;
  const outside = [...tokens.slice(0, openBrace + 1), ...tokens.slice(closeBrace)];
  return { outside, props };
}

const NON_TEST_SECTIONS = new Set(["pack", "run"]);

/**
 * Classify how a change to `apps/server/vite.config.ts` can affect Vitest server/Compute tests:
 * - `"none"`: only `pack` and/or `run` inside `defineConfig({...})` changed (or comments/formatting).
 * - `"setup-only"`: only `test.setupFiles` (static string literals) and/or `pack`/`run` changed.
 * - `"all"`: anything else (fail-closed: top-level changes, other `test` properties, parse errors).
 */
export function classifyServerViteConfigDiff(baseSource, headSource) {
  if (typeof baseSource !== "string" || typeof headSource !== "string") return "all";
  if (baseSource === headSource) return "none";

  const baseTokens = tokenize(baseSource);
  const headTokens = tokenize(headSource);
  if (!baseTokens || !headTokens) return "all";
  if (serializeTokens(baseTokens) === serializeTokens(headTokens)) return "none";

  const baseCfg = extractDefineConfig(baseTokens);
  const headCfg = extractDefineConfig(headTokens);
  if (!baseCfg || !headCfg) return "all";

  // Any change outside `defineConfig({ ... })` (imports, env/constants, mergeConfig wrapper) fails closed.
  if (serializeTokens(baseCfg.outside) !== serializeTokens(headCfg.outside)) return "all";

  const allKeys = new Set([...baseCfg.props.keys(), ...headCfg.props.keys()]);
  let testChanged = false;
  for (const key of allKeys) {
    const baseVal = baseCfg.props.get(key);
    const headVal = headCfg.props.get(key);
    const same =
      baseVal !== undefined &&
      headVal !== undefined &&
      serializeTokens(baseVal) === serializeTokens(headVal);
    if (same) continue;
    if (NON_TEST_SECTIONS.has(key)) continue;
    if (key === "test") {
      testChanged = true;
      continue;
    }
    return "all";
  }

  if (!testChanged) return "none";

  // Inspect `test: { ... }`: only static `setupFiles` array changes qualify as `"setup-only"`.
  const baseTest = baseCfg.props.get("test");
  const headTest = headCfg.props.get("test");
  if (
    !baseTest ||
    !headTest ||
    baseTest[0]?.text !== "{" ||
    baseTest[baseTest.length - 1]?.text !== "}" ||
    headTest[0]?.text !== "{" ||
    headTest[headTest.length - 1]?.text !== "}"
  ) {
    return "all";
  }
  const baseTestProps = parseStaticObjectProperties(baseTest, 0, baseTest.length - 1);
  const headTestProps = parseStaticObjectProperties(headTest, 0, headTest.length - 1);
  if (!baseTestProps || !headTestProps) return "all";

  const testKeys = new Set([...baseTestProps.keys(), ...headTestProps.keys()]);
  for (const key of testKeys) {
    const baseVal = baseTestProps.get(key);
    const headVal = headTestProps.get(key);
    const same =
      baseVal !== undefined &&
      headVal !== undefined &&
      serializeTokens(baseVal) === serializeTokens(headVal);
    if (same) continue;
    if (
      key === "setupFiles" &&
      baseVal &&
      headVal &&
      isStaticStringArray(baseVal) &&
      isStaticStringArray(headVal)
    ) {
      continue;
    }
    return "all";
  }
  return "setup-only";
}
// SCIENT-FORK:END
