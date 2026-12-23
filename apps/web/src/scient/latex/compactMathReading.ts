/** Passive ink only. Never retain an editor, a source position or a measured pixel. */
export function compactMathEnabled() {
  if (!import.meta.env.DEV) return false;
  try {
    return localStorage.getItem("scient.compactMath") === "on";
  } catch {
    return false;
  }
}

const fraction = /^\\frac\{([a-zA-Z0-9]+)\}\{([a-zA-Z0-9]+)\}$/u;
const script = /^([a-zA-Z0-9]+)([_^])(?:([a-zA-Z0-9])|\{([a-zA-Z0-9]+)\})$/u;

// Accept only the bundled inline MathLive grammar. Unknown wrappers, style
// changes and extra cells must take the normal preview path unchanged.
const em = "[0-9]+(?:\\.[0-9]+)?em";
const glyphs =
  '(?:<span class="ML__(?:mathit|cmr)"(?: style="margin-right:' + em + '")?>[a-zA-Z0-9]+</span>)+';
const header =
  '<span class="ML__latex"><span class="ML__strut" style="height:' +
  em +
  '"></span>(?:<span class="ML__strut--bottom" style="height:' +
  em +
  ";vertical-align:-" +
  em +
  '"></span>)?<span class="ML__base">';
const strut = '<span class="ML__pstrut" style="height:3em"></span>';
const scaled =
  '<span style="height:' +
  em +
  ';display:inline-block;font-size: 70%">' +
  glyphs +
  "</span></span>";
const center = '<span class="ML__center" style="top:-' + em + '">' + strut + scaled;
const rule =
  '<span style="top:-' +
  em +
  '">' +
  strut +
  '<span class="ML__frac-line" style="height:' +
  em +
  ';display:inline-block"></span></span>';
const offset = '<span style="top:-' + em + ";margin-right:" + em + '">' + strut + scaled;
const cell = '<span class="ML__vlist-r"><span class="ML__vlist" style="height:(' + em + ')">';
const spacer = '</span><span class="ML__vlist-s">\u200b</span></span>';
const close = "</span>".repeat(3);
const delimiter = (side: string) =>
  '<span class="ML__nulldelimiter ML__' + side + '" style="width:0\\.12em"></span>';

function stackPattern(prefix: string, body: string, depth: boolean, suffix = "") {
  return new RegExp(
    "^(" +
      header +
      prefix +
      ')<span class="ML__vlist-t' +
      (depth ? " ML__vlist-t2" : "") +
      '">' +
      cell +
      "(" +
      body +
      ")" +
      (depth ? spacer + cell : "") +
      close +
      "(" +
      suffix +
      close +
      ")$",
    "u",
  );
}

const fractionStack = stackPattern(
  '<span class="ML__mfrac">' + delimiter("open"),
  "(" + center + ")" + rule + "(" + center + ")",
  true,
  delimiter("close"),
);
const scriptPrefix = glyphs + '<span class="ML__msubsup">';
const superStack = stackPattern(scriptPrefix, offset, false);
const subStack = stackPattern(scriptPrefix, offset, true);

export function compactMathMarkup(source: string, markup: string): string {
  if (source.length > 48 || markup.length > 3500) return markup;
  const parts = fraction.exec(source);
  const power = parts ? null : script.exec(source);
  if (!parts && !power) return markup;
  const above = power?.[2] === "^";
  const match = (parts ? fractionStack : above ? superStack : subStack).exec(markup);
  if (!match) return markup;
  const [, prefix, ascent, body] = match;
  const depth = above ? "0" : match[parts ? 6 : 4];
  const suffix = match[parts ? 7 : above ? 4 : 5];
  const text = (run: string) => run.replace(/<[^>]+>/gu, "");
  // MathLive emits the denominator first. Validate slots separately even
  // when two different expressions would produce identical joined text.
  if (parts) {
    if (text(match[4]!) !== parts[2] || text(match[5]!) !== parts[1]) return markup;
  } else if (text(prefix!) !== power![1] || text(body!) !== (power![3] ?? power![4])) {
    return markup;
  }
  // Separate padding preserves independently rounded row heights. Layout
  // containment gives the external bottom baseline without a table.
  return (
    prefix +
    '<span class="ML__vlist" data-compact-ink="stack" ' +
    'style="display:inline-block;contain:layout;padding-top:' +
    ascent +
    ";vertical-align:-" +
    depth +
    ";padding-bottom:" +
    depth +
    '">' +
    body +
    "</span>" +
    suffix
  );
}
