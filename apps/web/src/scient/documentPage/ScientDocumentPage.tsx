/* oxlint-disable t3code/no-untranslated-copy -- the standalone page the desktop prints to PDF (main.tsx) mounts no GT provider and has no UI language; its placeholders stay English */
import { DOCUMENT_ASSET_URL_PREFIX } from "@t3tools/contracts/scientConversationExport";
import type {
  ScientDocumentPageAsset,
  ScientDocumentPageInput,
} from "@t3tools/contracts/scientDocumentExport";
import {
  Children,
  createContext,
  isValidElement,
  use,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type Options as ReactMarkdownOptions,
} from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";

import { resolveMarkdownDirection } from "../bidi/contentDirection";
import { rehypeScientBidi } from "../bidi/rehypeScientBidi";
import { isMermaidSyntaxError } from "../diagrams/mermaidRecovery";
import { isMermaidRenderError, renderMermaidDiagram } from "../diagrams/mermaidRuntime";
import { renderCachedScientMath } from "../math/ScientMath";
import { scientMathMarkdownText, scientMathRemarkPluginsForMessage } from "../math/scientMathText";
import { isScientMathCodeClassName } from "../math/scientWordsMath";
import { resolveScientRichFenceKind } from "../presentation/scientRichFenceKind";
import { orderedListGutter, type MarkerFont } from "../markdown/orderedListGutter";
import { SCIENT_DOCUMENT_REMARK_PLUGINS } from "../markdown/scientMarkdownProfiles";
import type { DocumentPageTracker } from "./documentPageReadiness";
import {
  DOCUMENT_FONT_SANITIZE_ATTRIBUTES,
  DOCUMENT_FONT_SANITIZE_TAGS,
  documentFontFamilyCss,
  documentMarkerFont,
  documentFontOfMarkdown,
  rehypeApplyFontSpans,
  rehypeMarkFontSpans,
} from "./documentFont";
import { remarkDocumentFrontMatter } from "./remarkDocumentFrontMatter";

import "../bidi/scient-bidi.css";
import "../math/scient-math.css";
import "./scient-document-page.css";

/**
 * Print a complete non-virtualized capture without contacting the server beyond that bundle. File
 * links, citations, and chips must render as plain text rather than chat interactions.
 */

type KatexRuntime = typeof import("../math/katexRuntime");

interface DocumentPageContext {
  readonly assets: ReadonlyMap<string, ScientDocumentPageAsset>;
  readonly assetBaseUrl: URL;
  readonly katex: KatexRuntime;
  readonly markerFont: MarkerFont;
  readonly tracker: DocumentPageTracker;
}

const DocumentPageContextValue = createContext<DocumentPageContext | null>(null);

function useDocumentPage(): DocumentPageContext {
  const context = use(DocumentPageContextValue);
  if (context === null) throw new Error("The document page context is missing.");
  return context;
}

/** Code blocks up to this many lines are kept on one page; longer ones may split. */
export const SHORT_CODE_BLOCK_LINES = 18;

interface HastNode {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** GitHub-style safe HTML, plus the attributes Scient's own Markdown emits. */
const DOCUMENT_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), ...DOCUMENT_FONT_SANITIZE_TAGS],
  attributes: {
    ...defaultSchema.attributes,
    blockquote: [...(defaultSchema.attributes?.blockquote ?? []), "dataAlert"],
    span: [...(defaultSchema.attributes?.span ?? []), ...DOCUMENT_FONT_SANITIZE_ATTRIBUTES.span],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "scient-asset"],
    src: [...(defaultSchema.protocols?.src ?? []), "scient-asset", "data"],
  },
} satisfies Parameters<typeof rehypeSanitize>[0];

const ALLOWED_TAGS = new Set(DOCUMENT_SANITIZE_SCHEMA.tagNames ?? []);

/** Reports raw HTML elements the sanitizer is about to remove, before it removes them. */
function rehypeReportUnsupportedHtml(options: { readonly tracker: DocumentPageTracker }) {
  return (tree: HastNode) => {
    const visit = (node: HastNode) => {
      if (node.type === "element" && node.tagName && !ALLOWED_TAGS.has(node.tagName)) {
        options.tracker.warn(
          "raw-html-sanitized",
          `HTML <${node.tagName}> is not supported in exported documents and was left out.`,
        );
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** A document without its own level-one heading gets its title as one, for the outline. */
function rehypeEnsureTitle(options: { readonly title: string }) {
  return (tree: HastNode) => {
    const hasTitle = (node: HastNode): boolean =>
      (node.type === "element" && node.tagName === "h1") || (node.children ?? []).some(hasTitle);
    if (hasTitle(tree)) return;
    tree.children = [
      {
        type: "element",
        tagName: "h1",
        properties: { className: ["scient-document-title"] },
        children: [{ type: "text", value: options.title } as HastNode],
      },
      ...(tree.children ?? []),
    ];
  };
}

function urlTransform(url: string): string {
  if (url.startsWith(DOCUMENT_ASSET_URL_PREFIX) || /^data:image\//iu.test(url)) return url;
  return defaultUrlTransform(url);
}

function plainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(plainText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return plainText(node.props.children);
  return "";
}

function codeBlockOf(children: ReactNode): { language: string; code: string } | null {
  const nodes = Children.toArray(children);
  const only = nodes[0];
  if (nodes.length !== 1 || !isValidElement<{ className?: string; children?: ReactNode }>(only)) {
    return null;
  }
  const className = only.props.className ?? "";
  if (isScientMathCodeClassName(className)) return { language: "math", code: plainText(only) };
  const language = /(?:^|\s)language-([^\s]+)/u.exec(className)?.[1] ?? "";
  return { language, code: plainText(only.props.children).replace(/\n$/u, "") };
}

function PrintMath({ tex, display }: { readonly tex: string; readonly display: boolean }) {
  const { katex, tracker } = useDocumentPage();
  const html = renderCachedScientMath(katex, tex, display);
  const kind = display ? "display" : "inline";
  if (html === null) {
    tracker.warn(
      "math-unrendered",
      `Math "${tex.length > 80 ? `${tex.slice(0, 80)}…` : tex}" could not be typeset and is shown as TeX.`,
    );
    return (
      <code className="scient-document-math-source" dir="ltr" data-scient-math={kind}>
        {display ? `$$${tex}$$` : `$${tex}$`}
      </code>
    );
  }
  // KaTeX escapes its own input, so its output is the only markup injected here.
  return (
    <span
      className={display ? "scient-math-display" : "scient-math-inline"}
      dir="ltr"
      data-scient-math={kind}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

type DiagramState =
  | { readonly status: "pending" }
  | ({
      readonly source: string;
      readonly tracker: DocumentPageTracker;
      readonly finish: () => void;
    } & (
      | { readonly status: "rendered"; readonly svg: string }
      | { readonly status: "failed" | "error" }
    ));

/**
 * Whether Mermaid refused the diagram's content (syntax, unknown diagram
 * type, size limits). Anything else, such as a runtime that failed to load,
 * means the page did not finish and must not be printed.
 */
function isMermaidContentError(cause: unknown): boolean {
  if (isMermaidRenderError(cause)) {
    return (
      isMermaidSyntaxError(cause.cause) ||
      (cause.cause instanceof Error &&
        "code" in cause.cause &&
        ["syntax", "unsupported-diagram", "semantic", "limit"].includes(
          String(cause.cause.code),
        )) ||
      /\b(?:edge limit|maximum text size)\b/iu.test(cause.details)
    );
  }
  return (
    cause instanceof Error &&
    /^The diagram (?:source is empty|is too large to render)/u.test(cause.message)
  );
}

function mermaidErrorDetail(cause: unknown): string {
  if (isMermaidRenderError(cause)) return cause.details;
  return cause instanceof Error && cause.message ? cause.message : "Mermaid could not render it.";
}

function PrintMermaid({ source }: { readonly source: string }) {
  const { tracker } = useDocumentPage();
  const [state, setState] = useState<DiagramState>({ status: "pending" });
  const current =
    "source" in state && state.source === source && state.tracker === tracker
      ? state
      : { status: "pending" as const };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- renders the diagram through the async Mermaid renderer into the capture tracker, ignoring replies after unmount
  useEffect(() => {
    let active = true;
    const finish = tracker.track();
    renderMermaidDiagram(source, "light").then(
      (rendered) => {
        if (!active) return;
        // The page never loads what the capture does not hold; the diagram prints without it.
        for (const address of rendered.blocked ?? []) {
          tracker.warn(
            "remote-image-omitted",
            `Outside content "${address}" named by a Mermaid diagram was not loaded into the PDF.`,
          );
        }
        setState({ status: "rendered", svg: rendered.svg, source, tracker, finish });
      },
      (cause: unknown) => {
        if (!active) return;
        const detail = mermaidErrorDetail(cause);
        if (isMermaidContentError(cause)) {
          tracker.warn("diagram-failed", `A Mermaid diagram could not be rendered: ${detail}`);
          setState({ status: "failed", source, tracker, finish });
        } else {
          tracker.fatal(
            "diagram-incomplete",
            `Mermaid failed while rendering a diagram: ${detail}`,
          );
          setState({ status: "error", source, tracker, finish });
        }
      },
    );
    return () => {
      active = false;
      finish();
    };
  }, [source, tracker]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finishes the capture tracker entry when the render state settles
  useEffect(() => {
    if ("finish" in state) state.finish();
  }, [state]);

  if (current.status === "rendered") {
    return (
      <figure
        className="scient-document-diagram"
        data-scient-diagram="rendered"
        // Chat and exports share the upstream resource-disabled, sanitized Pele mount.
        dangerouslySetInnerHTML={{ __html: current.svg }}
      />
    );
  }
  return (
    <figure className="scient-document-diagram" data-scient-diagram={current.status}>
      {current.status === "failed" ? (
        <figcaption className="scient-document-placeholder-label">
          Diagram could not be rendered; its Mermaid source follows.
        </figcaption>
      ) : null}
      <pre className="scient-document-code-body">
        <code>{source}</code>
      </pre>
    </figure>
  );
}

function PrintCodeBlock(props: { readonly language: string; readonly code: string }) {
  const lines = props.code.split("\n").length;
  return (
    <figure
      className="scient-document-code"
      data-scient-code-block=""
      data-short={lines <= SHORT_CODE_BLOCK_LINES ? "" : undefined}
    >
      {props.language ? (
        <figcaption className="scient-document-code-label">{props.language}</figcaption>
      ) : null}
      <pre className="scient-document-code-body" dir="ltr">
        <code>{props.code}</code>
      </pre>
    </figure>
  );
}

function Placeholder({ label }: { readonly label: string }) {
  return (
    <span className="scient-document-placeholder" role="img" aria-label={label}>
      {label}
    </span>
  );
}

const UNAVAILABLE_REASONS: Readonly<Record<string, string>> = {
  missing: "not found",
  unreadable: "could not be read",
  unsupported: "not a supported image",
  "too-large": "too large to include",
};

function PrintImage({
  src,
  alt,
  title,
}: {
  readonly src: string;
  readonly alt: string;
  readonly title: string | undefined;
}) {
  const { assets, assetBaseUrl, tracker } = useDocumentPage();
  const [finish] = useState(() => tracker.track());
  const [failed, setFailed] = useState(false);
  const asset = src.startsWith(DOCUMENT_ASSET_URL_PREFIX)
    ? assets.get(src.slice(DOCUMENT_ASSET_URL_PREFIX.length))
    : undefined;
  const resolved =
    asset?.content._tag === "captured"
      ? new URL(asset.content.path, assetBaseUrl).toString()
      : /^data:image\//iu.test(src)
        ? src
        : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finishes the capture tracker entry when the image resolves to nothing
  useEffect(() => {
    if (resolved === null) finish();
  }, [finish, resolved]);
  // A captured image with a recorded digest is checked whether or not it
  // decodes; a decoded image with other bytes than the capture is not the
  // capture either.
  const capturedDigest = asset?.content._tag === "captured" ? asset.content.sha256 : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- verifies the captured asset digest against the resolved image through the capture tracker
  useEffect(() => {
    if (asset === undefined || resolved === null || capturedDigest === undefined) return;
    void tracker.checkCapturedAsset(
      { id: asset.id, fileName: asset.fileName, sha256: capturedDigest },
      resolved,
    );
  }, [asset, capturedDigest, resolved, tracker]);

  if (resolved === null) {
    const name = asset?.fileName ?? (alt || src);
    if (asset?.content._tag === "unavailable") {
      return (
        <Placeholder
          label={`Image unavailable: ${name} (${UNAVAILABLE_REASONS[asset.content.reason] ?? asset.content.reason})`}
        />
      );
    }
    if (/^(?:https?:)?\/\//iu.test(src)) {
      tracker.warn(
        "remote-image-omitted",
        `Remote image "${src}" was not downloaded into the PDF.`,
      );
      return <Placeholder label={`Remote image not included: ${src}`} />;
    }
    tracker.warn("missing-image", `Image "${src}" was not available to the export.`);
    return <Placeholder label={`Image unavailable: ${name}`} />;
  }
  if (failed) {
    return (
      <Placeholder label={`Image could not be displayed: ${asset?.fileName ?? (alt || "image")}`} />
    );
  }
  const undisplayable = async () => {
    const name = asset?.fileName ?? (alt || "untitled");
    if (asset?.content._tag === "captured") {
      // The browser reports a missing file, a blocked request, and bytes it
      // cannot decode the same way. Only bytes that were served, and match the
      // capture's digest, are a content limitation; the check reports the rest.
      const check = await tracker.checkCapturedAsset(
        { id: asset.id, fileName: name, sha256: asset.content.sha256 },
        resolved,
      );
      if (check === "served") {
        tracker.warn(
          "missing-image",
          `The image "${name}" could not be decoded and is shown as a placeholder.`,
        );
      }
    } else {
      tracker.warn("missing-image", `Image "${name}" could not be displayed and was left out.`);
    }
    setFailed(true);
    finish();
  };
  // An image with no measurable size (for example an SVG with only a
  // viewBox) cannot be laid out on paper either.
  const onLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    if (image.naturalWidth > 0 && image.naturalHeight > 0) finish();
    else void undisplayable();
  };
  return (
    <span className="scient-document-image">
      <img
        src={resolved}
        alt={alt}
        data-scient-asset={asset?.id}
        onLoad={onLoad}
        onError={() => void undisplayable()}
      />
      {title ? <span className="scient-document-image-caption">{title}</span> : null}
    </span>
  );
}

function PrintLink({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  const { assets } = useDocumentPage();
  if (href.startsWith(DOCUMENT_ASSET_URL_PREFIX)) {
    const asset = assets.get(href.slice(DOCUMENT_ASSET_URL_PREFIX.length));
    return (
      <span className="scient-document-attachment">
        {children}
        {asset ? ` (attachment: ${asset.fileName})` : " (attachment)"}
      </span>
    );
  }
  // Web and in-document links survive as PDF link annotations. Links into the
  // workspace, citations, and chips are meaningful only inside Scient.
  if (/^(?:https?:|mailto:)/iu.test(href) || href.startsWith("#")) {
    return <a href={href}>{children}</a>;
  }
  return <span className="scient-document-inert-link">{children}</span>;
}

const COMPONENTS = {
  code: function DocumentCode({ node: _node, className, children }) {
    if (isScientMathCodeClassName(className)) {
      return <PrintMath tex={plainText(children)} display={false} />;
    }
    return (
      <code className={className} dir="ltr">
        {children}
      </code>
    );
  },
  pre: function DocumentPre({ node: _node, children }) {
    const { tracker } = useDocumentPage();
    const block = codeBlockOf(children);
    if (block === null) return <pre className="scient-document-code-body">{children}</pre>;
    if (block.language === "math") return <PrintMath tex={block.code} display />;
    const richKind = resolveScientRichFenceKind(block.language);
    if (richKind === "mermaid") return <PrintMermaid source={block.code} />;
    if (richKind !== null) {
      tracker.warn(
        "unsupported-diagram-language",
        `An interactive ${richKind === "plotly" ? "Plotly" : "Vega-Lite"} chart is printed as its source.`,
      );
    }
    return <PrintCodeBlock language={block.language} code={block.code} />;
  },
  img: function DocumentImage({ node: _node, src, alt, title }) {
    return <PrintImage src={typeof src === "string" ? src : ""} alt={alt ?? ""} title={title} />;
  },
  a: function DocumentLink({ node: _node, href, children }) {
    return <PrintLink href={href ?? ""}>{children}</PrintLink>;
  },
  details: function DocumentDetails({ node: _node, children }) {
    // Paper cannot collapse; details print expanded.
    return <details open>{children}</details>;
  },
  ol: function DocumentOrderedList({ node, style, ...props }) {
    const { markerFont } = useDocumentPage();
    const itemValues = (node?.children ?? []).flatMap((child) =>
      child.type === "element" && child.tagName === "li"
        ? [child.properties.value == null ? null : Number(child.properties.value)]
        : [],
    );
    const gutter = orderedListGutter(Number(props.start ?? 1), itemValues, "decimal", markerFont);
    const listStyle =
      gutter === null ? style : ({ ...style, "--list-gutter": gutter } as CSSProperties);
    return <ol {...props} style={listStyle} />;
  },
  table: function DocumentTable({ node: _node, children, dir }) {
    return (
      <div className="scient-document-table">
        <table dir={dir}>{children}</table>
      </div>
    );
  },
} satisfies Components;

export interface ScientDocumentPageProps {
  readonly input: ScientDocumentPageInput;
  readonly inputUrl: URL;
  readonly katex: KatexRuntime;
  readonly tracker: DocumentPageTracker;
  /** Limitations found while rendering; printed with the bundle's own warnings. */
  readonly renderWarnings: ReadonlyArray<string>;
}

export function ScientDocumentPage(props: ScientDocumentPageProps) {
  const { input, tracker } = props;
  const markdown = scientMathMarkdownText(input.markdown);
  const remarkPlugins = scientMathRemarkPluginsForMessage(
    [remarkDocumentFrontMatter, ...SCIENT_DOCUMENT_REMARK_PLUGINS],
    input.markdown,
  );
  const direction = resolveMarkdownDirection(input.markdown, input.direction);
  const documentFont = documentFontOfMarkdown(input.markdown);
  const documentFontCss = documentFontFamilyCss(documentFont.fontFamily);
  const context = {
    assets: new Map(input.assets.map((asset) => [asset.id, asset])),
    assetBaseUrl: props.inputUrl,
    katex: props.katex,
    markerFont: documentMarkerFont(documentFont.fontFamily),
    tracker,
  };
  const rehypePlugins: NonNullable<ReactMarkdownOptions["rehypePlugins"]> = [
    rehypeRaw,
    [rehypeReportUnsupportedHtml, { tracker }],
    rehypeMarkFontSpans,
    [rehypeSanitize, DOCUMENT_SANITIZE_SCHEMA],
    rehypeApplyFontSpans,
    [rehypeEnsureTitle, { title: input.title }],
    [rehypeScientBidi, { direction, requestedDirection: input.direction }],
  ];
  const notes = [...input.warnings.map((warning) => warning.message), ...props.renderWarnings];

  return (
    <DocumentPageContextValue value={context}>
      <article
        className={
          input.profile === "chat"
            ? "scient-document scient-document--conversation"
            : "scient-document"
        }
        dir={direction}
        lang={input.language ?? undefined}
        data-scient-document={input.documentKind}
        data-scient-font-size={documentFont.fontSize ?? undefined}
        data-scient-font-family={documentFont.fontFamily ?? undefined}
        style={
          documentFontCss === null
            ? undefined
            : ({ "--scient-document-font-family": documentFontCss } as CSSProperties)
        }
      >
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          skipHtml={false}
          components={COMPONENTS}
          urlTransform={urlTransform}
        >
          {markdown}
        </ReactMarkdown>
        {notes.length > 0 ? (
          <section className="scient-document-notes" aria-label="Export notes">
            <h2>Export notes</h2>
            <ul>
              {[...new Set(notes)].map((note) => {
                // Multi-line notes, such as a Mermaid parse error with its caret, keep their layout.
                const lineBreak = note.indexOf("\n");
                return lineBreak < 0 ? (
                  <li key={note}>{note}</li>
                ) : (
                  <li key={note}>
                    {note.slice(0, lineBreak)}
                    <pre className="scient-document-note-detail">{note.slice(lineBreak + 1)}</pre>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </article>
    </DocumentPageContextValue>
  );
}
